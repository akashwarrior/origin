import { execFileSync, spawnSync } from "node:child_process";
import { closeSync, mkdtempSync, openSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { FileConflict, readFile, writeFile } from "./container";
import { docker } from "./docker";
import { DEFAULT_MACHINE, MACHINE_PRESETS, machineConfigSchema } from "./machines";
import {
  runOnMachine,
  describeMachine,
  ensureMachine,
  machineDiff,
  machineFileDiff,
  removeMachine,
} from "./machine.server";

vi.mock("./limits.server", () => ({ reserveMachine: vi.fn() }));
vi.mock("server-only", () => ({}));
vi.mock("@/lib/github/app.server", () => ({ userToken: vi.fn(), repositoryReader: vi.fn() }));
vi.mock("@/lib/prisma", () => ({
  default: {
    project: {
      update: async () => undefined,
      findUniqueOrThrow: async () => ({ cpus: 8, memoryGb: 16 }),
    },
  },
}));
vi.mock("./docker", async (original) => ({
  ...(await original<typeof import("./docker")>()),
  docker: vi.fn(),
}));

let workspace: string;
const project = "test-only";
const git = (...args: string[]) =>
  execFileSync("git", args, { cwd: workspace, stdio: ["ignore", "pipe", "pipe"], timeout: 5000 });
const success = { stdout: "", stderr: "", exitCode: 0, truncated: false, timedOut: false };

// Run the actual file and diff scripts against a throwaway checkout. No Docker daemon or network.
beforeEach(() => {
  workspace = mkdtempSync(join(tmpdir(), "origin-test-"));
  vi.mocked(docker).mockImplementation(async (args, options) => {
    if (args[0] === "inspect") return { ...success, stdout: "true false" };
    if (args[0] !== "exec") throw new Error("Unexpected Docker invocation");
    const input = join(workspace, ".stdin");
    if (options?.stdin !== undefined) writeFileSync(input, options.stdin);
    const fd = options?.stdin !== undefined ? openSync(input, "r") : undefined;
    const result = spawnSync("bash", ["-c", args.at(-1)!.replaceAll("/workspace/", workspace + "/")], {
      cwd: workspace,
      timeout: 5_000,
      stdio: [fd ?? "ignore", "pipe", "pipe"],
      encoding: "utf8",
      env: { ...process.env, ...options?.env },
    });
    if (fd !== undefined) closeSync(fd);
    if (result.error) throw result.error;
    return { ...success, stdout: result.stdout, stderr: result.stderr, exitCode: result.status ?? 1 };
  });
});

afterEach(async () => {
  vi.mocked(docker).mockResolvedValue(success);
  await removeMachine(project);
  rmSync(workspace, { recursive: true, force: true });
  vi.resetAllMocks();
  vi.unstubAllEnvs();
});

it("offers valid presets up to 4 vCPUs and 4 GB and defaults to 2 vCPUs and 2 GB", () => {
  expect(DEFAULT_MACHINE).toMatchObject({ cpus: 2, memoryGb: 2 });
  expect(MACHINE_PRESETS).toMatchObject([
    { cpus: 1, memoryGb: 2 },
    DEFAULT_MACHINE,
    { cpus: 2, memoryGb: 4 },
    { cpus: 4, memoryGb: 4 },
  ]);
  for (const preset of MACHINE_PRESETS) expect(machineConfigSchema.parse(preset)).toEqual(preset);
});

it.each([undefined, "0", "1"])("creates the correct machine for MACHINE_ENABLE_DOCKER=%s", async (flag) => {
  vi.stubEnv("MACHINE_ENABLE_DOCKER", flag);
  vi.mocked(docker).mockImplementation(async ([command]) => {
    if (command === "inspect") return { ...success, exitCode: 1, stderr: "No such container" };
    if (command === "info") return { ...success, stdout: "16 34359738368" };
    return success;
  });
  await ensureMachine(project);
  const enabled = flag === "1";
  const args = vi.mocked(docker).mock.calls.find(([args]) => args[0] === "run")![0];
  expect(args[args.indexOf("--cpus") + 1]).toBe("4");
  expect(args[args.indexOf("--memory") + 1]).toBe("4g");
  expect(args.includes("--privileged")).toBe(enabled);
  expect(args.includes("MACHINE_ENABLE_DOCKER=1")).toBe(enabled);
  expect(args.some((arg) => arg.endsWith("target=/var/lib/docker"))).toBe(enabled);
  expect(args.join(" ")).not.toContain("docker.sock");
  expect(args.join(" ")).not.toContain("GH_TOKEN");
});

it.each(["", "1"])("describes the actual container's Docker setting (%s)", async (flag) => {
  vi.stubEnv("MACHINE_ENABLE_DOCKER", "1");
  vi.mocked(docker)
    .mockResolvedValueOnce({ ...success, stdout: "true false" })
    .mockResolvedValueOnce({ ...success, stdout: `${flag}\n- /workspace/app\n` });
  expect(await describeMachine(project)).toEqual({
    nestedDocker: flag === "1",
    workspace: "- /workspace/app",
  });
});

it("refuses to boot a privileged container on a host with Docker disabled", async () => {
  vi.stubEnv("MACHINE_ENABLE_DOCKER", "0");
  vi.mocked(docker).mockResolvedValueOnce({ ...success, stdout: "false true" });
  await expect(ensureMachine(project)).rejects.toThrow("Start a new session");
  expect(vi.mocked(docker).mock.calls.map(([args]) => args[0])).toEqual(["inspect"]);
});

it("preserves the machine version on a stale save and keeps permissions on success", async () => {
  const machine = { name: "ignored", workspace };
  const path = join(workspace, "file with spaces");
  writeFileSync(path, "original", { mode: 0o755 });
  const initial = await readFile(machine, path);
  const saved = await writeFile(machine, path, "new", undefined, initial.revision);
  expect(statSync(path).mode & 0o777).toBe(0o755);
  expect((await readFile(machine, path)).revision).toBe(saved.revision);
  await expect(writeFile(machine, path, "stale", undefined, initial.revision)).rejects.toBeInstanceOf(
    FileConflict,
  );
  expect(readFileSync(path, "utf8")).toBe("new");
});

it("lists changed paths independently from a multi-megabyte patch and bounds each preview", async () => {
  git("init", "-q");
  const name = "large [1].txt";
  writeFileSync(join(workspace, name), "old\n");
  git("add", ".");
  git("-c", "user.name=Test", "-c", "user.email=test@example.test", "commit", "-qm", "initial");
  writeFileSync(join(workspace, name), "changed line\n".repeat(400_000));
  writeFileSync(join(workspace, "new file"), "another\n");
  const index = await machineDiff(project);
  expect(index.truncated).toBe(false);
  expect(index.repos[0].files).toMatchObject([
    { path: name, added: 400_000, removed: 1 },
    { path: "new file", untracked: true },
  ]);
  const preview = await machineFileDiff(project, ".", name);
  expect(preview.truncated).toBe(true);
  expect(preview.chunk).toMatch(/^diff --git /);
  expect((await machineFileDiff(project, ".", "new file")).chunk).toContain("+another");
});

it("reports Docker failures and tolerates missing resources on a retry", async () => {
  vi.mocked(docker).mockResolvedValueOnce({ ...success, exitCode: 1, stderr: "daemon busy" });
  await expect(removeMachine(project)).rejects.toThrow("daemon busy");
  vi.mocked(docker)
    .mockResolvedValueOnce({ ...success, exitCode: 1, stderr: "No such container" })
    .mockResolvedValue(success);
  await expect(removeMachine(project)).resolves.toBeUndefined();
});

it("does not inject user credentials into agent commands", async () => {
  vi.mocked(docker).mockResolvedValue({ ...success, stdout: "true false" });
  await runOnMachine(project, "git status", { timeoutMs: 5000 });
  const command = vi.mocked(docker).mock.calls.find(([, opts]) => opts?.env?.AGENT_CMD);
  expect(command?.[1]?.env).toEqual({ GIT_TERMINAL_PROMPT: "0", AGENT_CMD: "git status" });
});
