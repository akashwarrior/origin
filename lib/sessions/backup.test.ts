import { randomBytes } from "node:crypto";
import { execFileSync } from "node:child_process";
import {
  chmodSync,
  statSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";

const script = resolve("lib/sessions/workspace/backup.py");
let root: string;
let source: string;
let restored: string;
const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", ["-c", "user.name=Origin", "-c", "user.email=test@example.org", ...args], {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
const backup = (repo = "") => execFileSync("python3", ["-I", script, "save", repo, ""], { cwd: source });
function restore(input: Buffer, repo = "", remote = "") {
  execFileSync("python3", ["-I", script, "restore", repo, remote], {
    cwd: restored,
    input,
    stdio: ["pipe", "pipe", "pipe"],
  });
}
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "origin-backup-"));
  source = join(root, "source");
  restored = join(root, "restored");
  mkdirSync(source);
  mkdirSync(restored);
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

it("restores unpushed commits, staged and unstaged changes, deleted files and loose files over a newer remote", () => {
  const remote = join(root, "remote");
  const repo = join(source, "repo");
  const copy = join(restored, "repo");
  git(root, "init", "-b", "main", remote);
  writeFileSync(join(remote, "tracked"), "initial");
  writeFileSync(join(remote, "gone"), "remove");
  git(remote, "add", ".");
  git(remote, "commit", "-m", "initial");
  git(source, "clone", remote, "repo");
  git(repo, "checkout", "-b", "agent/task", "--track", "origin/main");
  writeFileSync(join(repo, "tracked"), "local");
  git(repo, "commit", "-am", "unpublished");
  writeFileSync(join(repo, "tracked"), "staged");
  git(repo, "add", "tracked");
  writeFileSync(join(repo, "tracked"), Buffer.from([0, 1, 2]));
  git(repo, "rm", "gone");
  writeFileSync(join(repo, "a b.ts"), "added");
  writeFileSync(join(source, "notes.txt"), "notes");
  const archive = backup("repo");
  writeFileSync(join(remote, "tracked"), "unrelated");
  git(remote, "commit", "-am", "advance");
  restore(archive, "repo", remote);
  git(repo, "fetch", "origin");
  for (const args of [
    ["rev-parse", "HEAD"],
    ["status", "--short", "--branch"],
    ["show", ":tracked"],
    ["diff", "--binary"],
    ["diff", "--cached"],
  ]) {
    expect(git(copy, ...args)).toEqual(git(repo, ...args));
  }
  expect(readFileSync(join(copy, "a b.ts"), "utf8")).toBe("added");
  expect(readFileSync(join(restored, "notes.txt"), "utf8")).toBe("notes");
});

it("excludes dependencies, secrets, ignored files and external symlinks in a workspace without a repo", () => {
  writeFileSync(join(source, ".gitignore"), "ignored\n");
  mkdirSync(join(source, "node_modules"));
  for (const name of ["ignored", ".env", ".env.local", "node_modules/library", ".npmrc", "key.pem", "app.py"])
    writeFileSync(join(source, name), "data");
  symlinkSync("/etc/passwd", join(source, "outside"));
  symlinkSync("app.py", join(source, "inside"));
  restore(backup());
  expect(readFileSync(join(restored, "inside"), "utf8")).toBe("data");
  for (const name of ["ignored", ".env", ".env.local", "node_modules", ".npmrc", "key.pem", "outside"])
    expect(existsSync(join(restored, name))).toBe(false);
});

it("refuses to restore over existing work and leaves a failed restore unpublished", () => {
  writeFileSync(join(source, "app.ts"), "source");
  const saved = backup();
  expect(() => restore(saved.subarray(0, 10))).toThrow();
  expect(existsSync(join(restored, "app.ts"))).toBe(false);
  writeFileSync(join(restored, "app.ts"), "newer");
  expect(() => restore(saved)).toThrow();
  expect(readFileSync(join(restored, "app.ts"), "utf8")).toBe("newer");
});

it("recovers a local repository without a GitHub remote, including a detached HEAD", () => {
  git(source, "init", "-b", "main");
  writeFileSync(join(source, "main.ts"), "local only");
  git(source, "add", ".");
  git(source, "commit", "-m", "first");
  git(source, "checkout", "--detach");
  writeFileSync(join(source, "main.ts"), "detached");
  git(source, "commit", "-am", "second");
  restore(backup());
  expect(git(restored, "rev-parse", "HEAD", "main")).toBe(git(source, "rev-parse", "HEAD", "main"));
  expect(readFileSync(join(restored, "main.ts"), "utf8")).toBe("detached");
});

it.each([false, true])("recovers a deleted remote branch with local commits = %s", (local) => {
  const remote = join(root, "remote");
  const repo = join(source, "build");
  const copy = join(restored, "build");
  git(root, "init", "-b", "main", remote);
  writeFileSync(join(remote, "old"), randomBytes(2 * 1024 * 1024));
  git(remote, "add", ".");
  git(remote, "commit", "-m", "old history");
  git(remote, "checkout", "-b", "topic");
  git(remote, "rm", "old");
  writeFileSync(join(remote, "tracked"), "only on topic");
  git(remote, "add", ".");
  git(remote, "commit", "-m", "topic");
  git(source, "clone", remote, "build");
  if (local) {
    writeFileSync(join(repo, "tracked"), "unpushed");
    git(repo, "commit", "-am", "work in progress");
    git(repo, "tag", "-a", "local", "-m", "unpublished");
  }
  writeFileSync(join(repo, "tracked"), "staged");
  git(repo, "add", "tracked");
  writeFileSync(join(repo, "tracked"), "unstaged");
  mkdirSync(join(repo, "src/build"), { recursive: true });
  writeFileSync(join(repo, "src/build/index.ts"), "source");
  const archive = backup("build");
  expect(archive.length).toBeLessThan(100_000);
  git(remote, "checkout", "main");
  git(remote, "branch", "-D", "topic");
  restore(archive, "build", remote);
  for (const args of [["rev-parse", "HEAD"], ["diff", "--cached"], ["diff"], ["branch", "--show-current"]])
    expect(git(copy, ...args)).toEqual(git(repo, ...args));
  if (local)
    expect(git(copy, "rev-parse", "HEAD^", "refs/tags/local")).toBe(
      git(repo, "rev-parse", "HEAD^", "refs/tags/local"),
    );
  expect(readFileSync(join(copy, "src/build/index.ts"), "utf8")).toBe("source");
  git(copy, "fsck", "--full");
});

it("can retry after publication without overwriting edits or accepting corrupted data", () => {
  mkdirSync(join(source, "target"));
  writeFileSync(join(source, "target/lib.rs"), "source");
  writeFileSync(join(source, "notes"), "notes");
  const snapshot = backup();
  const corrupt = Buffer.from(snapshot);
  corrupt[40] ^= 1;
  expect(() => restore(corrupt)).toThrow();
  expect(existsSync(join(restored, "notes"))).toBe(false);
  restore(snapshot);
  restore(snapshot);
  writeFileSync(join(restored, "notes"), "new");
  expect(() => restore(snapshot)).toThrow();
  expect(readFileSync(join(restored, "notes"), "utf8")).toBe("new");
});

it("preserves an unborn branch and a staged addition with further edits", () => {
  git(source, "init", "-b", "work");
  writeFileSync(join(source, "added"), "first");
  git(source, "add", ".");
  writeFileSync(join(source, "added"), "second");
  restore(backup());
  expect(git(restored, "status", "--short", "--branch")).toBe(git(source, "status", "--short", "--branch"));
  expect(git(restored, "show", ":added")).toBe("first");
  expect(readFileSync(join(restored, "added"), "utf8")).toBe("second");
});

it("restores permission-only changes that Git considers clean", () => {
  git(source, "init", "-b", "main");
  writeFileSync(join(source, "private"), "local");
  git(source, "add", ".");
  git(source, "commit", "-m", "first");
  chmodSync(join(source, "private"), 0o600);
  restore(backup());
  expect(statSync(join(restored, "private")).mode & 0o777).toBe(0o600);
});

it.each([false, true])("preserves a gitlink and its local work (initialized = %s)", (initialized) => {
  const remote = join(root, "module");
  const sub = join(source, "child");
  git(root, "init", "-b", "main", remote);
  writeFileSync(join(remote, "src"), "initial");
  git(remote, "add", ".");
  git(remote, "commit", "-m", "first");
  git(source, "init", "-b", "main");
  git(source, "-c", "protocol.file.allow=always", "submodule", "add", remote, "child");
  git(source, "commit", "-m", "add dependency");
  if (initialized) {
    writeFileSync(join(sub, "src"), "local");
    git(sub, "commit", "-am", "unpublished");
    writeFileSync(join(sub, "src"), "further edits");
  } else {
    git(source, "submodule", "deinit", "-f", "child");
  }
  restore(backup());
  expect(git(restored, "ls-files", "--stage")).toEqual(git(source, "ls-files", "--stage"));
  const copy = join(restored, "child");
  if (initialized) {
    expect(git(copy, "rev-parse", "HEAD")).toBe(git(sub, "rev-parse", "HEAD"));
    expect(readFileSync(join(copy, "src"), "utf8")).toBe("further edits");
  } else {
    expect(existsSync(join(copy, "src"))).toBe(false);
  }
});
