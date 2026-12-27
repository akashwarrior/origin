import { execFileSync } from "node:child_process";
import {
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
