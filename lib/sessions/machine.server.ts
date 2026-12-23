import "server-only";

import { BRAND } from "@/lib/brand";
import { localPreview, previewOrigin, previewablePort } from "@/lib/preview/target";
import { reserveMachine } from "./limits.server";
import { sessionBusy } from "@/lib/project-chat/runs.server";
import prisma from "@/lib/prisma";
import * as container from "./container";
import { docker, dockerFailure } from "./docker";
import { DOCKERFILE, ensureImage, IMAGE, WORKSPACE } from "./machine-image";
import { capMachineSize, type MachineSize } from "./machines";
import { repositoryReader, userToken } from "@/lib/github/app.server";
import { findSandbox, setRepositorySecret, startDaytona, stopDaytona, usesDaytona } from "./daytona";
import { dockerCheckout, repositoryUrl } from "./git.server";
import { closeRemoteBrowserPort, remoteBrowserPort } from "./remote-browser.server";
import type { ActivePort, RepoDiff } from "./session-types";

/** Lifecycle for private Daytona machines and local Docker workspaces. */
export { WORKSPACE };
const MACHINE_LABEL = "agent.session";
/** Internal container port exposing Chromium's Chrome DevTools Protocol to the host over loopback. */
export const BROWSER_CDP_PORT = 9222;
/** Stop the container after this long without agent activity. */
const IDLE_SLEEP_MS = Number(process.env.MACHINE_IDLE_SLEEP_MS ?? 10 * 60_000);
/** Prints each git repository under /workspace (at most 3 levels down), relative to it; "." for /workspace itself. */
const FIND_REPOS = `find . -maxdepth 3 -name node_modules -prune -o -type d -name .git -print 2>/dev/null | sed 's#/\\.git$##; s#^\\./##' | head -n 20`;

const nestedDockerEnabled = () =>
  process.env.NODE_ENV !== "production" && process.env.MACHINE_ENABLE_DOCKER === "1";

/** The session's container and its /workspace volume share this name. */
const machineName = (projectId: string) => `agent-session-${projectId}`;
/** Dedicated ext4/host volume for `/var/lib/docker` so nested overlay2 works natively and pulled images survive sleep. */
const dockerVolumeName = (projectId: string) => `agent-docker-${projectId}`;

/** The session's container. It exists only once `ensureMachine` has booted it. */
const sessionContainer = (projectId: string): container.Container => ({
  name: machineName(projectId),
  workspace: WORKSPACE,
  remote: usesDaytona(),
});

const local = globalThis as typeof globalThis & {
  machineBoots?: Map<string, Promise<container.Container>>;
  machineIdleTimers?: Map<string, ReturnType<typeof setTimeout>>;
  hostCapacity?: Promise<MachineSize>;
};
const boots = (local.machineBoots ??= new Map());
const idleTimers = (local.machineIdleTimers ??= new Map());

async function containerState(name: string, forBoot = false) {
  // --type container: the machine's volume has the same name.
  if (usesDaytona()) {
    const remote = await findSandbox(name);
    return !remote ? "missing" : remote.state === "started" ? "running" : "stopped";
  }
  const result = await docker(
    ["inspect", "--type", "container", "--format", "{{.State.Running}} {{.HostConfig.Privileged}}", name],
    { timeoutMs: 15_000 },
  );
  if (result.exitCode !== 0) {
    if (/no such (object|container)/i.test(result.stderr)) return "missing" as const;
    throw dockerFailure("Inspecting the session machine", result);
  }
  const [running, privileged] = result.stdout.trim().split(" ");
  if (forBoot && privileged === "true" && !nestedDockerEnabled()) {
    throw new Error(
      "This session requires privileged Docker access, which is disabled. Start a new session.",
    );
  }
  return running === "true" ? ("running" as const) : ("stopped" as const);
}

async function setState(
  projectId: string,
  machineState: "BOOTING" | "RUNNING" | "SLEEPING" | "FAILED" | "NONE",
  machineError: string | null = null,
) {
  await prisma.project
    .update({ where: { id: projectId }, data: { machineState, machineError } })
    .catch(() => undefined);
}

const remoteReady = new Map<string, number>();
const readerRefresh = new Map<string, number>();

async function prepareCheckout(
  machine: container.Container,
  project: {
    userId: string;
    repository: string | null;
    branch: string | null;
  },
) {
  const { repository, branch, userId } = project;
  if (!repository || !branch) return;
  const url = repositoryUrl(repository);
  const path = sessionCheckout(repository);
  const exists = await container.exec(machine, `test -d ${container.shellQuote(path)}/.git`, {
    timeoutMs: 15_000,
  });
  if (exists.exitCode === 0) return;
  if (!machine.remote) return dockerCheckout(machine, repository, branch, path, await userToken(userId));
  const result = await container.exec(
    machine,
    `set -eu
test -n "$GH_TOKEN"
git config --global credential.https://github.com.helper '!f() { if [ "$1" = get ]; then echo username=x-access-token; echo "password=$GH_TOKEN"; fi; }; f'
GIT_TERMINAL_PROMPT=0 git clone --branch ${container.shellQuote(branch)} -- ${container.shellQuote(url)} ${container.shellQuote(path)}`,
    { timeoutMs: 600_000 },
  );
  if (result.exitCode)
    throw new Error(
      "Daytona could not check out the selected branch. Verify the GitHub installation and Secrets mount.",
    );
}

async function bootRemote(projectId: string, machine: container.Container) {
  if ((remoteReady.get(projectId) ?? 0) > Date.now()) return machine;
  const project = await prisma.project.findUniqueOrThrow({
    where: { id: projectId },
    select: { cpus: true, memoryGb: true, repository: true, branch: true, userId: true },
  });
  const existing = await findSandbox(machine.name);
  if (existing?.state !== "started") await reserveMachine(projectId);
  try {
    if (project.repository && (!existing || (readerRefresh.get(projectId) ?? 0) <= Date.now())) {
      repositoryUrl(project.repository);
      const token = await repositoryReader(project.userId, project.repository);
      await setRepositorySecret(machine.name, token);
      readerRefresh.set(projectId, Date.now() + 45 * 60_000);
    }
    await startDaytona(machine.name, project, DOCKERFILE, !!project.repository, existing);
    if (!remoteReady.has(projectId) || existing?.state !== "started") await prepareCheckout(machine, project);
    await setState(projectId, "RUNNING");
  } catch (error) {
    // A failed checkout or revoked repository must not leave a running machine outside the quota.
    notifyMachineStop(projectId);
    await stopDaytona(machine.name, false).catch(() => {
      console.error("[machine] Could not stop failed Daytona machine", machine.name);
    });
    throw error;
  }
  remoteReady.set(projectId, Date.now() + 15_000);
  return machine;
}

async function boot(projectId: string) {
  const machine = sessionContainer(projectId);
  if (machine.remote) return bootRemote(projectId, machine);
  const state = await containerState(machine.name, true);
  if (state === "running") {
    await setState(projectId, "RUNNING");
    return machine;
  }
  await reserveMachine(projectId);
  if (state === "stopped") {
    const started = await docker(["start", machine.name], { timeoutMs: 60_000 });
    if (started.exitCode !== 0) throw dockerFailure("Waking the session machine", started);
    await setState(projectId, "RUNNING");
    return machine;
  }

  const project = await prisma.project.findUniqueOrThrow({
    where: { id: projectId },
    select: { cpus: true, memoryGb: true, repository: true, branch: true, userId: true },
  });
  const size = await machineSize(project);
  await ensureImage();
  const nestedDocker = nestedDockerEnabled();
  const created = await docker(
    [
      "run",
      "--detach",
      "--init",
      ...(nestedDocker ? ["--privileged", "--env", "MACHINE_ENABLE_DOCKER=1"] : []),
      "--name",
      machine.name,
      "--hostname",
      BRAND.slug,
      "--label",
      `${MACHINE_LABEL}=${projectId}`,
      "--memory",
      `${size.memoryGb}g`,
      "--cpus",
      String(size.cpus),
      "--pids-limit",
      "4096",
      "--shm-size",
      "512m",
      "--mount",
      `type=volume,source=${machineName(projectId)},target=${WORKSPACE}`,
      ...(nestedDocker
        ? ["--mount", `type=volume,source=${dockerVolumeName(projectId)},target=/var/lib/docker`]
        : []),
      "--publish",
      `127.0.0.1::${BROWSER_CDP_PORT}`,
      IMAGE,
      "sleep",
      "infinity",
    ],
    { timeoutMs: 2 * 60_000 },
  );
  if (created.exitCode !== 0) throw dockerFailure("Creating the session machine", created);
  try {
    await prepareCheckout(machine, project);
  } catch (error) {
    // Preserve the volume and allow a clean retry after reconnecting GitHub.
    await docker(["rm", "--force", machine.name], { timeoutMs: 60_000 });
    throw error;
  }
  await setState(projectId, "RUNNING");
  return machine;
}

/** What the Docker host has: a machine never gets more vCPUs or memory than this. Read once. */
function hostCapacity() {
  local.hostCapacity ??= docker(["info", "--format", "{{.NCPU}} {{.MemTotal}}"], { timeoutMs: 15_000 })
    .then((result) => {
      const [cpus, bytes] = result.stdout.trim().split(" ").map(Number);
      if (result.exitCode !== 0 || !cpus || !bytes) {
        throw dockerFailure("Reading the machine host's capacity", result);
      }
      return { cpus, memoryGb: Math.floor(bytes / 1024 ** 3) };
    })
    .catch((error) => {
      local.hostCapacity = undefined;
      throw error;
    });
  return local.hostCapacity;
}

/** Docker also limits machines to the resources available on the host. */
export async function machineSize(requested: MachineSize) {
  const size = capMachineSize(requested);
  if (usesDaytona()) return size;
  const host = await hostCapacity();
  return {
    cpus: Math.min(size.cpus, host.cpus),
    memoryGb: Math.max(1, Math.min(size.memoryGb, host.memoryGb)),
  };
}

/** Where the session's repository ("owner/name") is cloned. */
export function sessionCheckout(repository: string) {
  return `${WORKSPACE}/${repository.split("/")[1]}`;
}

function waitWithSignal<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return promise;
  if (signal.aborted) return Promise.reject(signal.reason ?? new Error("Cancelled"));
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(signal.reason ?? new Error("Cancelled"));
    signal.addEventListener("abort", onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener("abort", onAbort);
        resolve(value);
      },
      (error) => {
        signal.removeEventListener("abort", onAbort);
        reject(error);
      },
    );
  });
}

/** Creates, wakes or returns the session's machine. Concurrent callers share one boot. */
export async function ensureMachine(projectId: string, signal?: AbortSignal): Promise<container.Container> {
  signal?.throwIfAborted();
  touchMachine(projectId);
  let pending = boots.get(projectId);
  if (!pending) {
    pending = boot(projectId)
      .catch(async (error) => {
        await setState(
          projectId,
          "FAILED",
          error instanceof Error ? error.message.slice(0, 2_000) : String(error),
        );
        throw error;
      })
      .finally(() => boots.delete(projectId));
    boots.set(projectId, pending);
  }
  return waitWithSignal(pending, signal);
}

function cancelIdleSleep(projectId: string) {
  clearTimeout(idleTimers.get(projectId));
  idleTimers.delete(projectId);
}

/** Restarts the idle countdown after which the machine is put to sleep. */
export function touchMachine(projectId: string) {
  cancelIdleSleep(projectId);
  idleTimers.set(
    projectId,
    setTimeout(() => {
      idleTimers.delete(projectId);
      // A run can go quiet for a long model step; its machine (and the servers it started) stays up.
      void sessionBusy(projectId)
        .then((busy) => (busy ? touchMachine(projectId) : sleepMachine(projectId)))
        .catch((error) => console.error("[machine] Failed to sleep machine", error));
    }, IDLE_SLEEP_MS),
  );
}

const stopListeners = new Set<(projectId: string) => void>();

/** Registers a cleanup hook called before a machine sleeps or is removed. */
export function onMachineStop(listener: (projectId: string) => void) {
  stopListeners.add(listener);
  return () => stopListeners.delete(listener);
}

function notifyMachineStop(projectId: string) {
  remoteReady.delete(projectId);
  readerRefresh.delete(projectId);
  closeRemoteBrowserPort(machineName(projectId));
  for (const listener of stopListeners) {
    try {
      listener(projectId);
    } catch {
      // Cleanup listeners must never block container teardown.
    }
  }
}

export async function sleepMachine(projectId: string) {
  cancelIdleSleep(projectId);
  await boots.get(projectId)?.catch(() => undefined);
  notifyMachineStop(projectId);
  const { name } = sessionContainer(projectId);
  if (usesDaytona()) {
    await stopDaytona(name, false);
    await setState(projectId, "SLEEPING");
    return;
  }
  if ((await containerState(name)) !== "running") {
    await setState(projectId, "SLEEPING");
    return;
  }
  const stopped = await docker(["stop", "--time", "5", name], { timeoutMs: 60_000 });
  if (stopped.exitCode !== 0) throw dockerFailure("Putting the machine to sleep", stopped);
  await setState(projectId, "SLEEPING");
}

export async function removeMachine(projectId: string) {
  cancelIdleSleep(projectId);
  await boots.get(projectId)?.catch(() => undefined);
  notifyMachineStop(projectId);
  if (usesDaytona()) return stopDaytona(machineName(projectId), true);
  const removed = await docker(["rm", "--force", machineName(projectId)], { timeoutMs: 60_000 });
  if (removed.exitCode && !/no such container/i.test(removed.stderr)) {
    throw dockerFailure("Removing the session machine", removed);
  }
  for (const name of [machineName(projectId), dockerVolumeName(projectId)]) {
    const result = await docker(["volume", "rm", "--force", name], { timeoutMs: 60_000 });
    if (result.exitCode && !/no such volume/i.test(result.stderr)) {
      throw dockerFailure("Removing a session volume", result);
    }
  }
}

async function allPublishedPorts(projectId: string) {
  const result = await docker(["port", sessionContainer(projectId).name], { timeoutMs: 10_000 });
  if (result.exitCode !== 0) return [];
  return result.stdout.split("\n").flatMap((line) => {
    const match = line.match(/^(\d+)\/tcp -> [\d.]+:(\d+)$/);
    return match ? [{ port: Number(match[1]), hostPort: Number(match[2]) }] : [];
  });
}

/** A bookmarkable address. The proxy authorizes the visitor before opening any connection. */
export function getPreviewUrl(projectId: string, port: number) {
  if (!previewablePort(port) || (!process.env.PREVIEW_ORIGIN && !localPreview())) return undefined;
  return previewOrigin({ projectId, port });
}

/**
 * Dynamically discovers every listening web-service port inside the session machine (not limited
 * to hardcoded ports) by inspecting Linux `/proc/net/tcp*` and matching socket inodes to process names.
 */
export async function listActivePorts(projectId: string, signal?: AbortSignal): Promise<ActivePort[]> {
  const proc = await container
    .exec(
      sessionContainer(projectId),
      `python3 -c '
import glob, json, os
inodes = {}
for path in ("/proc/net/tcp", "/proc/net/tcp6"):
    try:
        for line in open(path).read().splitlines()[1:]:
            cols = line.split()
            if len(cols) > 9 and cols[3] == "0A":
                port = int(cols[1].split(":")[1], 16)
                inodes[cols[9]] = port
    except OSError:
        pass
ports = {}
for port in inodes.values():
    ports.setdefault(port, "")
for fd in glob.glob("/proc/[0-9]*/fd/*"):
    try:
        target = os.readlink(fd)
    except OSError:
        continue
    if not target.startswith("socket:["):
        continue
    inode = target[8:-1]
    port = inodes.get(inode)
    if port is None or ports.get(port):
        continue
    pid = fd.split("/")[2]
    try:
        ports[port] = open(f"/proc/{pid}/comm").read().strip()
    except OSError:
        pass
print(json.dumps([{"port": p, "process": ports[p]} for p in sorted(ports)]))
'`,
      { timeoutMs: 4_000, signal },
    )
    .catch(() => null);
  if (!proc || proc.exitCode !== 0) return [];
  let parsed: Array<{ port: number; process?: string }> = [];
  try {
    parsed = JSON.parse(proc.stdout.trim() || "[]");
  } catch {
    return [];
  }
  return parsed
    .filter(({ port }) => previewablePort(port))
    .map(({ port, process }) => ({
      port,
      ...(process ? { process } : {}),
      url: `http://localhost:${port}`,
      previewUrl: getPreviewUrl(projectId, port),
    }));
}

/** The loopback port on the host mapped to this session container's internal CDP port, if published. */
export async function browserCdpHostPort(projectId: string) {
  if (usesDaytona()) return remoteBrowserPort(machineName(projectId));
  const ports = await allPublishedPorts(projectId);
  return ports.find(({ port }) => port === BROWSER_CDP_PORT)?.hostPort ?? null;
}

/** Runs a shell command for the agent on its machine, without GitHub credentials. */
export async function runOnMachine(
  projectId: string,
  command: string,
  options: {
    cwd?: string;
    timeoutMs: number;
    signal?: AbortSignal;
  },
) {
  return runCommand(projectId, await ensureMachine(projectId, options.signal), command, options);
}

async function runCommand(
  projectId: string,
  machine: container.Container,
  command: string,
  options: {
    cwd?: string;
    timeoutMs: number;
    signal?: AbortSignal;
  },
) {
  const result = await container.runCommand(machine, command, {
    cwd: options.cwd,
    timeoutMs: options.timeoutMs,
    signal: options.signal,
    env: { GIT_TERMINAL_PROMPT: "0" },
  });
  touchMachine(projectId);
  return result;
}

/** Starts a detached process for the agent (a server, a watcher) that logs to a file. */
export async function startBackground(
  projectId: string,
  name: string,
  command: string,
  options: { cwd?: string },
) {
  const machine = await ensureMachine(projectId);
  return container.startBackground(machine, name, command, {
    run: (script) => runCommand(projectId, machine, script, { cwd: options.cwd, timeoutMs: 30_000 }),
  });
}

export async function readMachineFile(projectId: string, target: string, signal?: AbortSignal) {
  return container.readFile(await ensureMachine(projectId, signal), target, signal);
}

export async function writeMachineFile(
  projectId: string,
  target: string,
  content: string,
  signal?: AbortSignal,
  expectedRevision?: string,
) {
  const written = await container.writeFile(
    await ensureMachine(projectId, signal),
    target,
    content,
    signal,
    expectedRevision,
  );
  touchMachine(projectId);
  return written;
}

/** The agent's background processes (servers, watchers), without waking a sleeping machine. */
export async function listBackgroundProcesses(projectId: string, signal?: AbortSignal) {
  const machine = sessionContainer(projectId);
  if ((await containerState(machine.name)) !== "running") return [];
  return container.listBackground(machine, signal);
}

/** Stops one of the agent's background processes; nothing to do while the machine sleeps. */
export async function stopBackgroundProcess(projectId: string, name: string) {
  const machine = sessionContainer(projectId);
  if ((await containerState(machine.name)) === "running") await container.stopBackground(machine, name);
}

/** A read-only helper command on the machine (search, git checks). */
export async function inspectMachine(
  projectId: string,
  script: string,
  options: {
    cwd?: string;
    timeoutMs?: number;
    signal?: AbortSignal;
    outputLimit?: number;
    env?: Record<string, string>;
  } = {},
) {
  const machine = await ensureMachine(projectId, options.signal);
  return container.exec(machine, script, { ...options, timeoutMs: options.timeoutMs ?? 30_000 });
}

const PRUNED = [
  "node_modules",
  ".git",
  ".venv",
  "venv",
  "__pycache__",
  ".next",
  ".turbo",
  "dist",
  "build",
  "target",
  ".cache",
  ".pnpm-store",
];

/** Files under /workspace, skipping dependency and build directories. Paths are relative to /workspace. */
export async function listMachineFiles(projectId: string, signal?: AbortSignal) {
  const prune = PRUNED.map((name) => `-name ${container.shellQuote(name)}`).join(" -o ");
  const result = await inspectMachine(
    projectId,
    `find . \\( ${prune} \\) -prune -o -type f -print 2>/dev/null | sed 's#^\\./##' | head -n 20000`,
    { signal, outputLimit: 4 * 1024 * 1024 },
  );
  if (result.exitCode !== 0) throw new Error(result.stderr.trim() || "Could not list files");
  return result.stdout.split("\n").filter(Boolean).sort();
}

/** Git status of every repository under /workspace: path (relative to /workspace) → "M" | "A" | "D" | "U". */
export async function machineGitStatus(projectId: string, signal?: AbortSignal) {
  const result = await inspectMachine(
    projectId,
    `
${FIND_REPOS} | while read -r repo; do
  [ -z "$repo" ] && repo=.
  git -C "$repo" status --porcelain=v1 -uall 2>/dev/null | head -n 2000 | sed "s#^#$repo\t#"
done
true`,
    { signal, outputLimit: 1024 * 1024 },
  );
  const status: Record<string, string> = {};
  for (const line of result.stdout.split("\n")) {
    const [repo, entry] = line.split("\t");
    if (!entry || entry.length < 4) continue;
    const code = entry.slice(0, 2);
    const file = entry.slice(3).split(" -> ").at(-1)!.replace(/^"|"$/g, "");
    const path = repo === "." ? file : `${repo}/${file}`;
    status[path] = code === "??" ? "U" : code.includes("D") ? "D" : code.includes("A") ? "A" : "M";
  }
  return status;
}

/** A file's bytes, base64-encoded on the machine so binary content survives the trip. */
export async function readMachineFileBytes(projectId: string, target: string, signal?: AbortSignal) {
  const file = container.resolvePath(sessionContainer(projectId), target);
  const result = await inspectMachine(
    projectId,
    `f="$AGENT_PATH"; [ -f "$f" ] || exit 2; [ "$(stat -c %s "$f")" -le 15728640 ] || exit 3; base64 -w0 "$f"`,
    { env: { AGENT_PATH: file }, signal, outputLimit: 21 * 1024 * 1024 },
  );
  if (result.exitCode !== 0)
    throw new Error(result.exitCode === 3 ? "The file is larger than 15 MB." : `Could not read ${file}`);
  return Buffer.from(result.stdout.trim(), "base64");
}

type SearchMatch = { path: string; line: number; text: string };

/** Lines matching a literal query in /workspace (ripgrep, .gitignore honored). */
export async function searchMachineFiles(
  projectId: string,
  query: string,
  signal?: AbortSignal,
): Promise<{ matches: SearchMatch[]; truncated: boolean }> {
  const result = await inspectMachine(
    projectId,
    `rg --no-heading --line-number --color=never --max-columns=240 --max-columns-preview --fixed-strings --smart-case -g '!node_modules' -e "$AGENT_QUERY" . | head -n 500`,
    { env: { AGENT_QUERY: query }, signal, outputLimit: 2 * 1024 * 1024 },
  );
  const matches = result.stdout.split("\n").flatMap((line): SearchMatch[] => {
    const match = line.match(/^\.\/(.+?):(\d+):(.*)$/);
    return match ? [{ path: match[1], line: Number(match[2]), text: match[3] }] : [];
  });
  return { matches, truncated: matches.length >= 500 };
}

const DIFF_BASE = `def=$(git symbolic-ref --quiet --short refs/remotes/origin/HEAD 2>/dev/null || true)
base=$(git merge-base HEAD "$def" 2>/dev/null || git rev-parse --verify --quiet HEAD || git hash-object -t tree /dev/null)`;

/** Keep the file index independent of patch sizes. NUL-delimited paths can contain tabs and quotes. */
export async function machineDiff(
  projectId: string,
  signal?: AbortSignal,
): Promise<{ repos: RepoDiff[]; truncated: boolean }> {
  const result = await inspectMachine(
    projectId,
    `set -e
${FIND_REPOS} | while IFS= read -r repo; do
  [ -z "$repo" ] && repo=.
  cd "${WORKSPACE}/$repo" || continue
  ${DIFF_BASE}
  printf 'R%s\\0%s\\0%s\\0' "$repo" "$(git branch --show-current)" "\${def:-HEAD}"
  git diff --numstat --no-renames --no-ext-diff -z "$base" | sed -z 's/^/F/'
  git ls-files --others --exclude-standard -z | sed -z 's/^/U/'
done`,
    { signal, outputLimit: 4 * 1024 * 1024, timeoutMs: 60_000 },
  );
  if (result.exitCode) throw new Error("Could not list repository changes.");
  const repos: RepoDiff[] = [];
  const fields = result.stdout.split("\0");
  let current: RepoDiff | undefined;
  // Docker keeps a tail on overflow. Skip the possibly partial record and flag the view as incomplete.
  for (let i = result.truncated ? 1 : 0; i < fields.length; i++) {
    const entry = fields[i];
    if (entry.startsWith("R")) {
      current = { repo: entry.slice(1), branch: fields[++i] || "HEAD", base: fields[++i], files: [] };
      repos.push(current);
    } else if (current && entry.startsWith("U")) {
      current.files.push({ path: entry.slice(1), untracked: true, added: 0, removed: 0 });
    } else if (current && entry.startsWith("F")) {
      const [, added, removed, path] = /^F(\d+|-)\t(\d+|-)\t([\s\S]+)$/.exec(entry) ?? [];
      if (path) current.files.push({ path, added: Number(added) || 0, removed: Number(removed) || 0 });
    }
  }
  return { repos: repos.filter(({ files }) => files.length), truncated: result.truncated };
}

/** A bounded preview of one literal changed path, fetched only when its row is expanded. */
export async function machineFileDiff(projectId: string, repo: string, path: string, signal?: AbortSignal) {
  const limit = 256 * 1024;
  const result = await inspectMachine(
    projectId,
    `set -eo pipefail
cd -- "$REPO"
[ -d .git ]
${DIFF_BASE}
if git --literal-pathspecs ls-files --others --exclude-standard -- "$FILE" | grep -q .; then
  git diff --no-ext-diff --no-color --no-index -- /dev/null "$FILE" | head -c ${limit + 1} || { code=$?; [ "$code" = 1 ] || [ "$code" = 141 ]; }
else
  git --literal-pathspecs diff --no-ext-diff --no-color --no-renames "$base" -- "$FILE" | head -c ${limit + 1} || [ "$?" = 141 ]
fi`,
    { signal, env: { REPO: repo, FILE: path }, outputLimit: limit + 1024, timeoutMs: 30_000 },
  );
  if (result.exitCode) throw new Error("Could not load the file diff.");
  const lines = result.stdout.split("\n", 2_001);
  return {
    chunk: lines.slice(0, 2_000).join("\n"),
    truncated: lines.length > 2_000 || Buffer.byteLength(result.stdout) > limit,
  };
}

/** What is on the machine now, for the agent's context at the start of a turn. */
export async function describeMachine(projectId: string, signal?: AbortSignal) {
  const result = await inspectMachine(
    projectId,
    `
echo "$MACHINE_ENABLE_DOCKER"
shopt -s nullglob
for d in */; do
  d=\${d%/}
  if [ -d "$d/.git" ]; then
    echo "- ${WORKSPACE}/$d (git: $(git -C "$d" rev-parse --abbrev-ref HEAD 2>/dev/null), $(git -C "$d" status --porcelain 2>/dev/null | wc -l) uncommitted changes)"
  else
    echo "- ${WORKSPACE}/$d"
  fi
done 2>/dev/null | head -n 30
for f in /tmp/agent/bg-*.pid; do
  n=$(basename "$f" .pid); p=$(cat "$f"); kill -0 -- -"$p" 2>/dev/null && echo "- background process '\${n#bg-}' is running (log /tmp/agent/$n.log)"
done
true`,
    { signal, timeoutMs: 20_000 },
  );
  if (result.exitCode !== 0) throw new Error(result.stderr.trim() || "Could not inspect the session machine");
  // Read the switch used by the machine's Docker wrapper without starting the daemon.
  const [dockerFlag, ...lines] = result.stdout.split("\n");
  return { nestedDocker: dockerFlag === "1", workspace: lines.join("\n").trim() };
}
