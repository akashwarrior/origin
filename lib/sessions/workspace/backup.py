"""Run only inside a sandbox. A backup is a Git delta plus loose source files."""

import json
import os
import shutil
import subprocess
import sys
import tempfile
import zipfile
from pathlib import Path

LIMIT = 64 * 1024 * 1024
SKIP = {
    ".git",
    "node_modules",
    ".venv",
    "venv",
    "__pycache__",
    ".next",
    ".turbo",
    ".cache",
    "target",
    "coverage",
    "dist",
    "build",
    ".ssh",
    ".aws",
    ".gnupg",
}
ROOT = Path.cwd()


def git(repo, *args, data=None, optional=False):
    result = subprocess.run(["git", *args], cwd=repo, input=data, stdout=subprocess.PIPE, check=False)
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


def save(archive, temp, primary):
    repos = []
    # A temporary empty index respects .gitignore even in a workspace without a repository.
    index = temp / "index"
    git(temp, "init", "-q", str(index))

    def walk(path):
        repo = ROOT / path
        if (repo / ".git").exists():
            if not (repo / ".git").is_dir():
                raise ValueError("Linked Git worktrees are unsupported")
            prefix = str(len(repos)) + "/"
            if git(repo, "ls-files", "-u"):
                raise ValueError("Resolve Git conflicts before backing up")
            head = git(repo, "rev-parse", "--verify", "--quiet", "HEAD", optional=True).strip().decode()
            branch = git(repo, "symbolic-ref", "-q", "HEAD", optional=True).strip().decode()
            refs = git(
                repo,
                "for-each-ref",
                "--format=%(objectname) %(refname) %(upstream)",
                "refs/heads",
                "refs/tags",
            )
            repos.append(
                {"path": str(path), "head": head, "branch": branch, "refs": refs.decode().splitlines()}
            )
            revisions = ["--branches", "--tags"]
            if head:
                revisions.append("HEAD")
            if str(path) == primary:
                revisions += ["--not", "--remotes=origin"]
            if git(repo, "rev-list", "--max-count=1", *revisions):
                bundle = temp / "changes.bundle"
                git(repo, "bundle", "create", str(bundle), *revisions)
                if bundle.stat().st_size > LIMIT:
                    raise ValueError("Local history too large")
                archive.write(bundle, prefix + "bundle", compress_type=zipfile.ZIP_STORED)
                bundle.unlink()
            flags = ["diff", "--binary", "--no-ext-diff", "--no-textconv", "--no-renames"]
            archive.writestr(prefix + "index", git(repo, *flags, "--cached"))
            archive.writestr(prefix + "work", git(repo, *flags))
            files = git(repo, "ls-files", "-z", "--others", "--exclude-standard")
        else:
            files = git(
                repo,
                "--git-dir=" + str(index / ".git"),
                "--work-tree=" + str(repo),
                "ls-files",
                "-z",
                "--others",
                "--exclude-standard",
            )
        for raw in files.split(b"\0"):
            if not raw:
                continue
            rel = path / os.fsdecode(raw)
            if excluded(rel):
                continue
            source = child(ROOT, rel)
            if source.is_symlink():
                link = os.readlink(source)
                if not os.path.isabs(link) and source.resolve().is_relative_to(ROOT):
                    archive.writestr("links/" + str(rel), link)
            elif source.is_dir():
                walk(rel)
            elif source.is_file():
                if source.stat().st_size > LIMIT:
                    raise ValueError("Untracked file too large")
                archive.write(source, "files/" + str(rel))
            if archive.fp.tell() > LIMIT:
                raise ValueError("Workspace changes too large")

    walk(Path("."))
    if primary and not any(repo["path"] == primary for repo in repos):
        raise ValueError("Original repository missing")
    archive.writestr("repositories.json", json.dumps(repos))


def restore(archive, primary, remote):
    # Only publish a complete restore into an empty replacement sandbox.
    if any(ROOT.iterdir()):
        raise ValueError("Workspace is not empty")
    with tempfile.TemporaryDirectory(dir=ROOT) as directory:
        stage = Path(directory)
        repos = json.loads(archive.read("repositories.json"))
        if primary and not any(repo["path"] == primary for repo in repos):
            raise ValueError("Missing primary repository")
        for i, saved in enumerate(repos):
            repo = stage if saved["path"] == "." else child(stage, saved["path"])
            repo.mkdir(parents=True, exist_ok=True)
            git(repo, "init", "-q")
            if saved["path"] == primary:
                git(repo, "remote", "add", "origin", remote)
                git(repo, "fetch", "--quiet", "origin")
            prefix = str(i) + "/"
            if prefix + "bundle" in archive.namelist():
                bundle = repo / ".git" / "changes.bundle"
                bundle.write_bytes(archive.read(prefix + "bundle"))
                git(repo, "bundle", "unbundle", str(bundle))
                bundle.unlink()
            updates = []
            for ref in saved["refs"]:
                oid, name, upstream = ref.split(" ")
                if not name.startswith(("refs/heads/", "refs/tags/")):
                    raise ValueError("Unexpected ref")
                updates.append(f"update {name} {oid}\n")
                if saved["path"] == primary and upstream.startswith("refs/remotes/origin/"):
                    key = "branch." + name.removeprefix("refs/heads/")
                    git(repo, "config", key + ".remote", "origin")
                    git(
                        repo,
                        "config",
                        key + ".merge",
                        "refs/heads/" + upstream.removeprefix("refs/remotes/origin/"),
                    )
            git(repo, "update-ref", "--stdin", data="".join(updates).encode())
            branch = saved["branch"]
            if branch:
                git(repo, "symbolic-ref", "HEAD", branch)
            if saved["head"]:
                if not branch:
                    git(repo, "update-ref", "--no-deref", "HEAD", saved["head"])
                git(repo, "reset", "--hard", saved["head"])
            for key, options in [("index", ["--index"]), ("work", [])]:
                patch = archive.read(prefix + key)
                if patch:
                    git(repo, "apply", "--binary", "--whitespace=nowarn", *options, "-", data=patch)
        for entry in archive.infolist():
            kind, _, relative = entry.filename.partition("/")
            if kind not in ("files", "links"):
                continue
            path = child(stage, relative)
            path.parent.mkdir(parents=True, exist_ok=True)
            if kind == "links":
                link = archive.read(entry).decode()
                if os.path.isabs(link) or not (path.parent / link).resolve().is_relative_to(stage):
                    raise ValueError("Unsafe link")
                path.symlink_to(link)
            else:
                with archive.open(entry) as source, path.open("xb") as dest:
                    shutil.copyfileobj(source, dest)
                path.chmod((entry.external_attr >> 16) & 0o777)
        for entry in stage.iterdir():
            entry.rename(ROOT / entry.name)


if __name__ == "__main__":
    action, primary, remote = sys.argv[1:]
    with tempfile.TemporaryDirectory() as directory:
        target = Path(directory) / "workspace.zip"
        if action == "save":
            with zipfile.ZipFile(target, "w", zipfile.ZIP_DEFLATED) as archive:
                save(archive, Path(directory), primary)
            if target.stat().st_size > LIMIT:
                raise ValueError("Backup too large")
            with target.open("rb") as source:
                shutil.copyfileobj(source, sys.stdout.buffer)
        elif action == "restore":
            with target.open("wb") as dest:
                shutil.copyfileobj(sys.stdin.buffer, dest)
            with zipfile.ZipFile(target) as archive:
                restore(archive, primary, remote)
