"""Create and verify a portable source snapshot inside the sandbox."""

import hashlib
import json
import os
import shutil
import subprocess
import sys
import tempfile
import zipfile
from pathlib import Path

LIMIT = 64 * 1024 * 1024
TOO_LARGE = 42
SKIP = {
    ".git",
    "node_modules",
    ".pnpm-store",
    ".venv",
    "venv",
    "__pycache__",
    ".next",
    ".turbo",
    ".cache",
    ".ssh",
    ".aws",
    ".gnupg",
}
ROOT = Path.cwd()


def git(repo, *args, data=None, optional=False, **options):
    result = subprocess.run(["git", *args], cwd=repo, input=data, check=False, capture_output=True, **options)
    if not (optional and result.returncode == 1):
        result.check_returncode()
    return result.stdout


def child(root, relative):
    path = root / relative
    if Path(relative).is_absolute() or ".." in Path(relative).parts or ".git" in Path(relative).parts:
        raise ValueError("Invalid workspace path")
    if not path.parent.resolve().is_relative_to(root.resolve()):
        raise ValueError("Path leaves workspace")
    return path


def excluded(path):
    name = path.name.lower()
    return (
        SKIP.intersection(path.parts)
        or name in {".env", ".npmrc", ".netrc", ".pypirc", "id_rsa", "id_ed25519"}
        or (name.startswith(".env.") and name != ".env.example")
        or name.endswith((".pem", ".p12", ".key"))
    )


def lines(items):
    return "".join(item + "\n" for item in items).encode()


def pack_repo(repo, connected, temp, archive, prefix, submodule):
    dot_git = repo / ".git"
    if dot_git.is_symlink() or (not dot_git.is_dir() and not submodule):
        raise ValueError("Linked Git worktrees are unsupported")
    git_dir = Path(os.fsdecode(git(repo, "rev-parse", "--absolute-git-dir").rstrip(b"\n")))
    if not git_dir.resolve().is_relative_to(ROOT):
        raise ValueError("Git directory outside workspace")
    if git(repo, "ls-files", "-u"):
        raise ValueError("Resolve Git conflicts before backing up")
    head = git(repo, "rev-parse", "--verify", "--quiet", "HEAD", optional=True).strip().decode()
    branch = git(repo, "symbolic-ref", "-q", "HEAD", optional=True).strip().decode()
    raw = git(
        repo,
        "for-each-ref",
        "--format=%(objectname) %(refname) %(upstream) %(*objectname)",
        "refs/heads",
        "refs/tags",
    )
    refs = [ref.split(" ") for ref in raw.decode().splitlines()]
    index = git(repo, "write-tree").strip().decode()
    shallow = git_dir / "shallow"
    boundary = set(shallow.read_text().splitlines()) if shallow.exists() else set()
    if connected:
        # Include the actual base trees, even when HEAD is already on origin.
        # Older published history and its release tags can be fetched again.
        revisions = ["--branches", "--tags", *(["HEAD"] if head else [])]
        history = git(repo, "rev-list", "--boundary", *revisions, "--not", "--remotes=origin")
        local = set(history.decode().splitlines())
        tips = {oid for oid, name, _, _ in refs if name.startswith("refs/heads/")}
        if head:
            tips.add(head)
        boundary.update(tips - local)
        boundary.update(oid[1:] for oid in local if oid.startswith("-"))
        retained = boundary | local
        refs = [ref for ref in refs if (ref[3] or ref[0]) in retained]
    refs = [ref[:3] for ref in refs]
    roots = {index, *(oid for oid, _, _ in refs)}
    if head:
        roots.add(head)
    cutoff = temp / "shallow"
    cutoff.write_bytes(lines(boundary))
    # Stop reading as soon as the compressed Git data exceeds the budget.
    with tempfile.TemporaryFile() as revisions:
        revisions.write(lines(roots))
        revisions.seek(0)
        with (
            subprocess.Popen(
                ["git", "pack-objects", "--stdout", "--revs", "--threads=1"],
                cwd=repo,
                env={**os.environ, "GIT_SHALLOW_FILE": str(cutoff)},
                stdin=revisions,
                stdout=subprocess.PIPE,
            ) as process,
            archive.open(zipfile.ZipInfo(prefix + "pack"), "w") as dest,
        ):
            while chunk := process.stdout.read(1024 * 1024):
                if archive.fp.tell() + len(chunk) > LIMIT:
                    process.kill()
                    sys.exit(TOO_LARGE)
                dest.write(chunk)
            if process.wait():
                raise ValueError("Could not pack Git objects")
    return {
        "path": str(repo.relative_to(ROOT)),
        "head": head,
        "branch": branch,
        "refs": refs,
        "index": index,
        "shallow": sorted(boundary),
    }


def paths(raw):
    return {os.fsdecode(item) for item in raw.split(b"\0") if item}


def fingerprint(root, files):
    digest = hashlib.sha256()
    for relative in sorted(files):
        path = root / relative
        digest.update(os.fsencode(relative) + b"\0")
        if path.is_symlink():
            digest.update(b"link" + os.fsencode(os.readlink(path)) + b"\0")
        else:
            digest.update((path.stat().st_mode & 0o777).to_bytes(2))
            with path.open("rb") as source:
                digest.update(hashlib.file_digest(source, "sha256").digest())
    return digest.hexdigest()


def save(archive, temp, primary):
    repos = []
    files = set()
    # An empty index lets Git apply .gitignore outside repositories too.
    index = temp / "index"
    git(temp, "init", "-q", str(index))

    def walk(path, submodule=False):
        repo = ROOT / path
        options = []
        modified = set()
        if (repo / ".git").exists():
            saved = pack_repo(repo, str(path) == primary, temp, archive, f"{len(repos)}/", submodule)
            repos.append(saved)
            modified = paths(git(repo, "ls-files", "-z", "--modified"))
            for entry in git(repo, "ls-files", "-z", "--stage").split(b"\0"):
                if not entry:
                    continue
                metadata, raw = entry.split(b"\t", 1)
                mode = metadata.split(b" ", 1)[0]
                name = os.fsdecode(raw)
                source = repo / name
                if mode == b"160000" and not source.is_symlink() and source.is_dir():
                    # The index recreates an empty gitlink. Save initialized modules
                    # separately, including their own local refs and working trees.
                    modified.discard(name)
                    if any(source.iterdir()):
                        walk(path / name, submodule=True)
                elif name not in modified:
                    files.add(path / name)
                    if mode != b"120000":
                        permissions = source.stat().st_mode & 0o777
                        if permissions != (0o755 if mode == b"100755" else 0o644):
                            archive.writestr("modes/" + str(path / name), permissions.to_bytes(2))
            saved["modified"] = sorted(modified)
        else:
            options = ["--git-dir=" + str(index / ".git"), "--work-tree=" + str(repo)]
        others = paths(git(repo, *options, "ls-files", "-z", "--others", "--exclude-standard"))
        for name in modified | others:
            rel = path / name
            if name not in modified and str(rel) != primary and excluded(Path(name)):
                continue
            source = child(ROOT, rel)
            if source.is_symlink():
                link = os.readlink(source)
                if name not in modified and (
                    os.path.isabs(link) or not source.resolve().is_relative_to(ROOT)
                ):
                    continue
                archive.writestr("links/" + str(rel), link)
            elif source.is_dir():
                if name not in modified:
                    walk(rel)
                continue
            elif source.is_file():
                archive.write(source, "files/" + str(rel))
            elif name in modified and not source.exists():
                continue
            else:
                raise ValueError("Unsupported workspace entry")
            files.add(rel)
            if archive.fp.tell() > LIMIT:
                sys.exit(TOO_LARGE)

    walk(Path("."))
    if primary and not any(repo["path"] == primary for repo in repos):
        raise ValueError("Original repository missing")
    archive.writestr("manifest.json", json.dumps({"repos": repos, "digest": fingerprint(ROOT, files)}))


def unpack(archive, stage, repos, primary, remote):
    for i, saved in enumerate(repos):
        repo = child(stage, saved["path"]) if saved["path"] != "." else stage
        repo.mkdir(parents=True, exist_ok=True)
        git(repo, "init", "-q")
        if saved["shallow"]:
            (repo / ".git/shallow").write_bytes(lines(saved["shallow"]))
        git(repo, "index-pack", "--stdin", data=archive.read(f"{i}/pack"))
        updates = []
        for oid, name, upstream in saved["refs"]:
            if not name.startswith(("refs/heads/", "refs/tags/")):
                raise ValueError("Unexpected ref")
            updates.append(f"update {name} {oid}")
            if saved["path"] == primary and upstream.startswith("refs/remotes/origin/"):
                key = "branch." + name.removeprefix("refs/heads/")
                git(repo, "config", key + ".remote", "origin")
                git(
                    repo,
                    "config",
                    key + ".merge",
                    "refs/heads/" + upstream.removeprefix("refs/remotes/origin/"),
                )
        git(repo, "update-ref", "--stdin", data=lines(updates))
        if saved["branch"]:
            git(repo, "symbolic-ref", "HEAD", saved["branch"])
        elif saved["head"]:
            git(repo, "update-ref", "--no-deref", "HEAD", saved["head"])
        git(repo, "read-tree", "--reset", "-u", saved["index"])
        for name in saved["modified"]:
            path = child(repo, name)
            if not path.is_symlink() and path.is_dir():
                path.rmdir()
            else:
                path.unlink()
            while path.parent != repo and not any(path.parent.iterdir()):
                path = path.parent
                path.rmdir()
        if saved["path"] == primary and remote:
            git(repo, "remote", "add", "origin", remote)
            try:
                deepen = ["--unshallow"] if saved["shallow"] else []
                git(
                    repo,
                    "fetch",
                    "--quiet",
                    *deepen,
                    "origin",
                    timeout=30,
                    env={**os.environ, "GIT_TERMINAL_PROMPT": "0"},
                )
                git(repo, "remote", "set-head", "origin", "--auto", timeout=10)
            except (subprocess.CalledProcessError, subprocess.TimeoutExpired):
                # A deleted remote branch cannot prevent recovery of local work.
                pass
    for entry in archive.infolist():
        kind, _, relative = entry.filename.partition("/")
        if kind not in ("files", "links", "modes"):
            continue
        path = child(stage, relative)
        path.parent.mkdir(parents=True, exist_ok=True)
        if kind == "modes":
            if path.is_symlink():
                raise ValueError("Unexpected symlink at tracked file")
            path.chmod(int.from_bytes(archive.read(entry)) & 0o777)
        elif kind == "links":
            path.symlink_to(os.fsdecode(archive.read(entry)))
        else:
            with archive.open(entry) as source, path.open("xb") as dest:
                shutil.copyfileobj(source, dest)
            path.chmod((entry.external_attr >> 16) & 0o777)


def verify(root, manifest):
    files = []
    for directory, dirs, names in os.walk(root):
        dirs[:] = [name for name in dirs if name != ".git"]
        for name in names + [d for d in dirs if (Path(directory) / d).is_symlink()]:
            files.append((Path(directory) / name).relative_to(root))
    if fingerprint(root, files) != manifest["digest"]:
        raise ValueError("Workspace files differ from the snapshot")
    for saved in manifest["repos"]:
        repo = root / saved["path"]
        if git(repo, "symbolic-ref", "-q", "HEAD", optional=True).strip().decode() != saved["branch"]:
            raise ValueError("Branch mismatch")
        if git(repo, "write-tree").strip().decode() != saved["index"]:
            raise ValueError("Index mismatch")
        head = git(repo, "rev-parse", "--verify", "--quiet", "HEAD", optional=True)
        if head.strip().decode() != saved["head"]:
            raise ValueError("HEAD mismatch")


def restore(archive, primary, remote, root):
    manifest = json.loads(archive.read("manifest.json"))
    if primary and not any(repo["path"] == primary for repo in manifest["repos"]):
        raise ValueError("Missing primary repository")
    if any(root.iterdir()):
        # Publication may have succeeded just before the controller or database disconnected.
        verify(root, manifest)
        return
    # On Daytona the sandbox user owns /workspace, but cannot create a sibling under /.
    parent = root.parent
    if root == Path("/workspace") and not os.access(parent, os.W_OK):
        # Keep staging on the same filesystem even when /tmp is a separate mount.
        parent = Path("/.origin-restore")
        subprocess.run(
            ["sudo", "-n", "/usr/bin/install", "-d", "-m", "700", "-o", str(os.getuid()), parent],
            check=True,
        )
    with tempfile.TemporaryDirectory(dir=parent) as directory:
        stage = Path(directory)
        unpack(archive, stage, manifest["repos"], primary, remote)
        verify(stage, manifest)
        stage.chmod(root.stat().st_mode & 0o777)
        if parent != root.parent:
            # Refuse a cross-device copy that could publish a partial workspace.
            subprocess.run(["sudo", "-n", "/usr/bin/mv", "--no-copy", "-T", stage, root], check=True)
        else:
            os.replace(stage, root)


if __name__ == "__main__":
    action, primary, remote = sys.argv[1:4]
    if action == "save":
        with tempfile.TemporaryDirectory() as directory:
            temp = Path(directory)
            target = temp / "workspace.zip"
            with zipfile.ZipFile(target, "w", zipfile.ZIP_DEFLATED) as archive:
                save(archive, temp, primary)
                # The ZIP comment holds the SHA-256 of everything preceding it.
                archive.comment = b"0" * 64
            if target.stat().st_size > LIMIT:
                sys.exit(TOO_LARGE)
            # Test a full offline restore before replacing a known-good checkpoint.
            check = temp / "check"
            check.mkdir()
            with zipfile.ZipFile(target) as archive:
                restore(archive, primary, "", check)
            with target.open("r+b") as source:
                digest = hashlib.sha256(source.read(target.stat().st_size - 64)).hexdigest()
                source.write(digest.encode())
                source.seek(0)
                shutil.copyfileobj(source, sys.stdout.buffer)
    elif action == "restore":
        with Path(sys.argv[4]).open("rb") as source:
            size = os.fstat(source.fileno()).st_size
            if not 86 <= size <= LIMIT:
                raise ValueError("Invalid backup size")
            digest = hashlib.sha256(source.read(size - 64)).hexdigest()
            if source.read() != digest.encode():
                raise ValueError("Corrupt workspace backup")
            with zipfile.ZipFile(source) as archive:
                restore(archive, primary, remote, ROOT)
