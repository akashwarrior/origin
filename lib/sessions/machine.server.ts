import "server-only";

import { setTimeout as delay } from "node:timers/promises";
import type { ShellOptions } from "@/ai/environment";
import type { MachineState } from "@/generated/prisma/enums";
import { BackupTooLarge, restoreBackup, saveBackup } from "./backup.server";
import { chatStreams } from "@/lib/project-chat/streams.server";
import { BRAND } from "@/lib/brand";
import { HttpError } from "@/lib/http.server";
import { localPreview, previewOrigin, previewablePort } from "@/lib/preview/target";
import { reserveMachine } from "./limits.server";
import { checkUsageLimit } from "./usage.server";
import { sessionBusy } from "@/lib/project-chat/runs.server";
import prisma from "@/lib/prisma";
import * as container from "./container";
import { docker, dockerFailure } from "./docker";
import { ensureImage, IMAGE, WORKSPACE } from "./machine-image";
import { IDLE_SLEEP_MS, machineName, readyKey, usesDaytona } from "./machine-runtime";
import { capMachineSize, DEFAULT_MACHINE, type MachineSize } from "./machines";
import { prepareRepositoryReader, userToken } from "@/lib/github/app.server";
import {
  SandboxCreationError,
  sandboxState,
  createDaytona,
  findSandbox,
  setRepositorySecret,
  startDaytona,
  stopDaytona,
} from "./daytona";
import { dockerCheckout, repositoryUrl } from "./git.server";
import { CONTROL_PORT, forgetController, workspaceController } from "./controller";
import type { ActivePort, RepoDiff } from "./session-types";

/** Lifecycle for private Daytona machines and local Docker workspaces. */
export { WORKSPACE };
const MACHINE_LABEL = "agent.session";
/** Prints each git repository under /workspace (at most 3 levels down), relative to it; "." for /workspace itself. */
const FIND_REPOS = `find . -maxdepth 3 -name node_modules -prune -o -type d -name .git -print0 2>/dev/null | sed -z 's#/\\.git$##; s#^\\./##' | head -z -n 20`;

/** Dedicated ext4/host volume for `/var/lib/docker` so nested overlay2 works natively and pulled images survive sleep. */
const dockerVolumeName = (projectId: string) => `agent-docker-${projectId}`;

export type WorkspaceStartup = {
  action: "create" | "wake" | "restore";
  lookupMs: number;
  checksMs: number;
  credentialMs: number;
  waitForDaytonaMs: number;
  controllerMs: number;
  checkoutOrRestoreMs: number;
};

type SessionMachine = container.Container & { startup?: WorkspaceStartup };

/** The session's container. It exists only once `ensureMachine` has booted it. */
const sessionContainer = (projectId: string): SessionMachine => ({
  name: machineName(projectId),
  workspace: WORKSPACE,
  remote: usesDaytona,
});

const local = globalThis as typeof globalThis & {
  machineBoots?: Map<string, Promise<SessionMachine>>;
  machineIdleTimers?: Map<string, ReturnType<typeof setTimeout>>;
  hostCapacity?: Promise<MachineSize>;
};
const boots = (local.machineBoots ??= new Map());
const idleTimers = (local.machineIdleTimers ??= new Map());

async function containerState(name: string): Promise<MachineState | null> {
  if (usesDaytona) return sandboxState((await findSandbox(name))?.state);
  // --type container: the machine's volume has the same name.
  const result = await docker(["inspect", "--type", "container", "--format", "{{.State.Running}}", name], {
    timeoutMs: 15_000,
  });
  if (result.exitCode !== 0) {
    if (!result.timedOut && /no such (object|container)/i.test(result.stderr)) return "MISSING";
    throw dockerFailure("Inspecting the session machine", result);
  }
  if (result.stdout.trim() === "true") return "RUNNING";
  if (result.stdout.trim() === "false") return "SLEEPING";
  throw new Error("Unexpected Docker machine state.");
}

async function inspectForQuota(projectId: string) {
  if (boots.has(projectId)) return null;
  return containerState(machineName(projectId));
}

async function setState(projectId: string, machineState: MachineState, machineError: string | null = null) {
  // Keep the boot timestamp for the lifetime of this reservation, including while running.
  await prisma.project
    .update({
      where: { id: projectId },
      data: { machineState, machineError, ...(machineState !== "RUNNING" && { bootStartedAt: null }) },
    })
    .catch(() => undefined);
}

type MachineStore = Awaited<ReturnType<typeof chatStreams>>["redis"];

// A terminal, browser and agent can all hit a cold workspace on different functions.
// Serialize provisioning and teardown, including the repository secret and initial clone.
async function withMachineLease<T>(
  name: string,
  work: (redis: MachineStore) => Promise<T>,
  signal?: AbortSignal,
) {
  const { redis } = await chatStreams();
  const key = "origin:machine:lock:" + name;
  const owner = crypto.randomUUID();
  while (!(await redis.set(key, owner, { NX: true, EX: 60 }))) await delay(500, undefined, { signal });
  const expire = (seconds: number) =>
    redis.eval(
      "if redis.call('GET',KEYS[1])==ARGV[1] then return redis.call('EXPIRE',KEYS[1],ARGV[2]) end return 0",
      { keys: [key], arguments: [owner, String(seconds)] },
    );
  const timer = setInterval(() => {
    void expire(60).catch(() => undefined);
  }, 15000);
  try {
    return await work(redis);
  } finally {
    clearInterval(timer);
    await expire(0).catch(() => undefined);
  }
}

const GIT_CREDENTIALS = `set -eu
test -n "$GH_TOKEN"
git config --global credential.https://github.com.helper '!f() { if [ "$1" = get ]; then echo username=x-access-token; echo "password=$GH_TOKEN"; fi; }; f'`;

async function prepareCheckout(
  machine: container.Container,
  project: {
    userId: string;
    repository: string | null;
    branch: string | null;
  },
  signal?: AbortSignal,
) {
  const { repository, branch, userId } = project;
  if (!repository || !branch) return;
  const url = repositoryUrl(repository);
  const path = sessionCheckout(repository);
  const check = `test -d ${container.shellQuote(path)}/.git`;
  if (!machine.remote) {
    const exists = await container.exec(machine, check, { signal, timeoutMs: 15_000 });
    if (exists.exitCode === 0) return;
    return dockerCheckout(machine, repository, branch, path, await userToken(userId));
  }
  const result = await container.exec(
    machine,
    `${check} && exit 0
${GIT_CREDENTIALS}
staging=$(mktemp -d .checkout-XXXXXXXX)
trap 'rm -rf -- "$staging"' EXIT
GIT_TERMINAL_PROMPT=0 git clone --branch ${container.shellQuote(branch)} -- ${container.shellQuote(url)} "$staging/repo"
mv -T -- "$staging/repo" ${container.shellQuote(path)}`,
    { timeoutMs: 180_000, signal },
  );
  if (result.exitCode)
    throw new Error(
      "Daytona could not check out the selected branch. Verify the GitHub installation and Secrets mount.",
    );
}

function machineProject(projectId: string) {
  return prisma.project.findUniqueOrThrow({
    where: { id: projectId },
    select: {
      cpus: true,
      memoryGb: true,
      repository: true,
      branch: true,
      userId: true,
      machineState: true,
      sandboxId: true,
      restorePending: true,
      backupAt: true,
    },
  });
}

async function reserveRemote(projectId: string, userId: string) {
  await checkUsageLimit(userId);
  await reserveMachine(projectId, inspectForQuota);
}

async function bootRemote(projectId: string, machine: SessionMachine, restore = false) {
  const bootStarted = Date.now();
  const signal = AbortSignal.timeout(200_000);
  const { name } = machine;
  const { redis } = await chatStreams();
  if (!restore && (await redis.get(readyKey(name)))) return machine;
  return withMachineLease(
    name,
    async (store) => {
      if (!restore && (await store.get(readyKey(name)))) return machine;
      const [project, existing] = await Promise.all([machineProject(projectId), findSandbox(name, signal)]);
      if (project.machineState === "STOPPING")
        throw new HttpError(409, "The workspace is stopping. Try again shortly.");
      // Creation can finish at Daytona before we record the replacement ID.
      const replacement = restore && project.sandboxId && existing?.labels.replaces === project.sandboxId;
      const missing =
        (!existing || replacement) &&
        (project.sandboxId || ["RUNNING", "ARCHIVED", "SLEEPING", "MISSING"].includes(project.machineState));
      if (existing && project.sandboxId && existing.id !== project.sandboxId && !replacement) {
        await setState(projectId, "MISSING", "The sandbox identity changed. Please contact support.");
        throw new HttpError(409, "The sandbox identity changed. Refusing to open a different workspace.");
      }
      if ((missing || project.restorePending) && !restore) {
        await setState(projectId, "MISSING");
        throw new HttpError(
          409,
          project.backupAt
            ? "Workspace missing. Restore the latest backup in the workspace panel."
            : "Workspace missing. No backup is available.",
        );
      }
      if (restore && (!project.backupAt || (!missing && !project.restorePending))) {
        throw new HttpError(409, "Restore requires a missing workspace with a saved backup.");
      }
      if (restore) {
        await store.del(readyKey(name));
        forgetController(name);
      }
      if (
        existing &&
        ["stopping", "destroying", "destroyed", "archiving", "pausing"].includes(existing.state)
      )
        throw new HttpError(409, "The workspace is changing state. Try again shortly.");
      const starting = existing?.state !== "started";
      const reader = "origin:machine:git-reader:" + name;
      const repository =
        project.repository && (starting || !(await store.get(reader))) ? project.repository : null;
      if (repository) repositoryUrl(repository);
      if (starting) forgetController(name);
      const checksStarted = Date.now();
      // A failed reservation leaves the machine untouched. If only GitHub fails, release the slot below.
      const [reservation, access] = await Promise.allSettled([
        starting ? reserveRemote(projectId, project.userId) : undefined,
        repository ? prepareRepositoryReader(project.userId, repository) : undefined,
      ]);
      if (reservation.status === "rejected") throw reservation.reason;
      const checked = Date.now();
      try {
        if (access.status === "rejected") throw access.reason;
        if (access.value) {
          await setRepositorySecret(name, access.value(), signal);
          await store.set(reader, "1", { EX: 45 * 60 });
        }
        const start = Date.now();
        const sandbox =
          existing ??
          (await createDaytona(
            name,
            project,
            !!project.repository,
            signal,
            restore ? (project.sandboxId ?? undefined) : undefined,
          ));
        if (starting || project.machineState !== "RUNNING" || !project.sandboxId || restore) {
          const owner = { id: sandbox.id, organizationId: sandbox.organizationId, userId: project.userId };
          await prisma.$transaction([
            prisma.daytonaSandbox.upsert({ where: owner, create: owner, update: {} }),
            prisma.project.update({
              where: { id: projectId },
              data: {
                sandboxId: sandbox.id,
                restorePending: restore,
                ...((!existing || replacement || !project.sandboxId) && {
                  machineSystem: DEFAULT_MACHINE.system,
                  cpus: sandbox.cpu,
                  memoryGb: sandbox.memory,
                }),
              },
            }),
          ]);
          const running = await startDaytona(sandbox, signal);
          const ready = Date.now();
          await workspaceController(name, running);
          const connected = Date.now();
          if (restore && project.backupAt) {
            if (project.repository) {
              const auth = await container.exec(machine, GIT_CREDENTIALS, { signal, timeoutMs: 15_000 });
              if (auth.exitCode) throw new Error("Could not set up repository access.");
            }
            await restoreBackup(projectId, project.backupAt, machine, project.repository, signal);
          } else {
            await prepareCheckout(machine, project, signal);
          }
          machine.startup = {
            action: restore ? "restore" : existing ? "wake" : "create",
            lookupMs: checksStarted - bootStarted,
            checksMs: checked - checksStarted,
            credentialMs: start - checked,
            waitForDaytonaMs: ready - start,
            controllerMs: connected - ready,
            checkoutOrRestoreMs: Date.now() - connected,
          };
          console.info("Workspace startup", { projectId, ...machine.startup });
          await prisma.project.update({
            where: { id: projectId, sandboxId: sandbox.id },
            data: {
              machineState: "RUNNING",
              machineError: null,
              restorePending: false,
              machineCheckedAt: new Date(),
            },
          });
        }
      } catch (error) {
        forgetController(name);
        const failure = signal.aborted
          ? new Error("Workspace startup took too long. Retry to reconnect to the sandbox.")
          : error;
        await setState(
          projectId,
          restore ? "MISSING" : "FAILED",
          failure instanceof Error ? failure.message.slice(0, 2000) : "Workspace startup failed.",
        );
        if (!signal.aborted)
          await stopDaytona(name, false).catch(() =>
            console.error("[machine] Could not stop failed Daytona machine", name),
          );
        if (failure instanceof SandboxCreationError) throw new HttpError(502, failure.message);
        throw failure;
      }
      await store.set(readyKey(name), "1", { EX: 15 });
      return machine;
    },
    signal,
  );
}

export async function restoreWorkspace(projectId: string) {
  if (!usesDaytona) throw new HttpError(409, "Workspace recovery is only available on Daytona.");
  await bootRemote(projectId, sessionContainer(projectId), true);
}

async function checkpointMachine(
  projectId: string,
  project: { sandboxId: string | null; backupAt: Date | null },
  leased: boolean,
) {
  const signal = AbortSignal.timeout(25_000);
  const machine = sessionContainer(projectId);
  const save = () => saveBackup(projectId, machine, signal);
  try {
    if (leased) await save();
    else await withMachineLease(machine.name, save, signal);
  } catch (error) {
    console.error("Workspace backup failed", projectId, error);
    await prisma.project.updateMany({
      where: {
        id: projectId,
        sandboxId: project.sandboxId,
        backupAt: project.backupAt,
        machineState: "RUNNING",
        restorePending: false,
      },
      data: {
        backupFailed: true,
        machineError:
          error instanceof BackupTooLarge
            ? "Source backup exceeds 64 MiB compressed. Ignore generated files or push your changes to GitHub."
            : "Latest source backup failed. Save again to retry.",
      },
    });
  }
}

export async function backupWorkspace(projectId: string) {
  if (!usesDaytona) return;
  try {
    const project = await prisma.project.findUnique({
      where: { id: projectId, machineState: "RUNNING", restorePending: false },
      select: { sandboxId: true, backupAt: true },
    });
    if (project) await checkpointMachine(projectId, project, false);
  } catch (error) {
    console.error("Could not checkpoint workspace", projectId, error);
  }
}

async function boot(projectId: string) {
  const machine = sessionContainer(projectId);
  if (machine.remote) return bootRemote(projectId, machine);
  const state = await containerState(machine.name);
  if (state === "RUNNING") {
    await setState(projectId, "RUNNING");
    return machine;
  }
  await reserveMachine(projectId, inspectForQuota);
  if (state === "SLEEPING") {
    const started = await docker(["start", machine.name], { timeoutMs: 60_000 });
    if (started.exitCode !== 0) throw dockerFailure("Waking the session machine", started);
    await setState(projectId, "RUNNING");
    return machine;
  }

  const project = await machineProject(projectId);
  const size = await machineSize(project);
  await ensureImage();
  const created = await docker(
    [
      "run",
      "--detach",
      "--init",
      "--privileged",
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
      `type=volume,source=${machine.name},target=${WORKSPACE}`,
      "--mount",
      `type=volume,source=${dockerVolumeName(projectId)},target=/var/lib/docker`,
      "--publish",
      `127.0.0.1::${CONTROL_PORT}`,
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
  if (usesDaytona) return size;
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
export async function ensureMachine(projectId: string, signal?: AbortSignal): Promise<SessionMachine> {
  signal?.throwIfAborted();
  touchMachine(projectId);
  let pending = boots.get(projectId);
  if (!pending) {
    pending = boot(projectId)
      .catch(async (error) => {
        if (usesDaytona) throw error;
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
  if (usesDaytona) return; // Daytona owns the idle timeout across function instances.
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

async function prepareStop(projectId: string) {
  cancelIdleSleep(projectId);
  await boots.get(projectId)?.catch(() => undefined);
  forgetController(machineName(projectId));
  return machineName(projectId);
}

export async function sleepMachine(projectId: string, claimIdleStop?: () => Promise<boolean>) {
  const name = await prepareStop(projectId);
  if (usesDaytona) {
    return withMachineLease(name, async (redis) => {
      await redis.del(readyKey(name));
      const project = await machineProject(projectId);
      if (project.restorePending) throw new HttpError(409, "Restore the workspace before stopping it.");
      const sandbox = await findSandbox(name);
      if (!sandbox || (project.sandboxId && sandbox.id !== project.sandboxId)) {
        if (project.sandboxId) await setState(projectId, "MISSING");
        return;
      }
      const state = sandboxState(sandbox.state);
      if (state === "RUNNING") {
        await checkpointMachine(projectId, project, true);
        if (claimIdleStop) {
          if (!(await claimIdleStop())) return;
        } else {
          await prisma.project.update({
            where: { id: projectId, sandboxId: sandbox.id },
            data: { machineState: "STOPPING", machineCheckedAt: new Date() },
          });
        }
        forgetController(name);
        try {
          await stopDaytona(name, false, sandbox);
        } catch (error) {
          await prisma.project.updateMany({
            where: { id: projectId, sandboxId: sandbox.id, machineState: "STOPPING" },
            data: { machineState: project.machineState },
          });
          throw error;
        }
      } else if (state && state !== "BOOTING") await setState(projectId, state);
    });
  } else if ((await containerState(name)) === "RUNNING") {
    const stopped = await docker(["stop", "--time", "5", name], { timeoutMs: 60_000 });
    if (stopped.exitCode !== 0) throw dockerFailure("Putting the machine to sleep", stopped);
  }
  await setState(projectId, "SLEEPING");
}

export async function removeMachine(projectId: string) {
  const name = await prepareStop(projectId);
  if (usesDaytona)
    return withMachineLease(name, async (redis) => {
      await redis.del(readyKey(name));
      await stopDaytona(name, true);
    });
  const removed = await docker(["rm", "--force", name], { timeoutMs: 60_000 });
  if (removed.exitCode && !/no such container/i.test(removed.stderr)) {
    throw dockerFailure("Removing the session machine", removed);
  }
  for (const volume of [name, dockerVolumeName(projectId)]) {
    const result = await docker(["volume", "rm", "--force", volume], { timeoutMs: 60_000 });
    if (result.exitCode && !/no such volume/i.test(result.stderr)) {
      throw dockerFailure("Removing a session volume", result);
    }
  }
}

/** A bookmarkable address. The proxy authorizes the visitor before opening any connection. */
export function getPreviewUrl(projectId: string, port: number) {
  if (!previewablePort(port) || (!process.env.PREVIEW_ORIGIN && !localPreview())) return undefined;
  return previewOrigin({ projectId, port });
}

/** Candidate preview ports from TCP listeners in /proc, with process names when available. */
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

export async function runOnMachine(
  projectId: string,
  command: string,
  options: ShellOptions,
  deadline?: number,
) {
  const machine = await ensureMachine(projectId, options.signal);
  if (!deadline) return runCommand(projectId, machine, command, options);
  // Startup and the model call count against this invocation too. Reserve time to kill the process group.
  const remaining = deadline - Date.now() - 15_000;
  if (remaining < 1_000) throw new Error("Too little time left for a command. Retry on the next step.");
  return runCommand(projectId, machine, command, {
    ...options,
    timeoutMs: Math.min(options.timeoutMs, remaining),
  });
}

async function runCommand(
  projectId: string,
  machine: container.Container,
  command: string,
  options: ShellOptions,
) {
  const result = await container.runCommand(machine, command, {
    ...options,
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
  if ((await containerState(machine.name)) !== "RUNNING") return [];
  return container.listBackground(machine, signal);
}

/** Stops one of the agent's background processes; nothing to do while the machine sleeps. */
export async function stopBackgroundProcess(projectId: string, name: string) {
  const machine = sessionContainer(projectId);
  if ((await containerState(machine.name)) === "RUNNING") await container.stopBackground(machine, name);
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

/** Browsing can extend an active session but must never create or wake it. */
export async function runningMachine(projectId: string) {
  const machine = sessionContainer(projectId);
  if ((await containerState(machine.name)) !== "RUNNING") return null;
  touchMachine(projectId);
  return machine;
}

const PRUNED = [
  "node_modules",
  ".git",
  ".venv",
  "venv",
  "__pycache__",
  ".next",
  ".turbo",
  ".cache",
  ".pnpm-store",
];

/** Files under /workspace, skipping dependencies and caches. Paths are relative to /workspace. */
export async function listMachineFiles(machine: container.Container, signal?: AbortSignal) {
  const prune = PRUNED.map((name) => `-name ${container.shellQuote(name)}`).join(" -o ");
  const result = await container.exec(
    machine,
    `find . \\( ${prune} \\) -prune -o -type f -printf '%P\\0' 2>/dev/null | head -z -n 20000`,
    { signal, timeoutMs: 30_000, outputLimit: 4 * 1024 * 1024 },
  );
  if (result.exitCode !== 0) throw new Error(result.stderr.trim() || "Could not list files");
  return result.stdout
    .split("\0")
    .slice(result.truncated ? 1 : 0)
    .filter(Boolean)
    .sort();
}

/** Git status of every repository under /workspace: path (relative to /workspace) → "M" | "A" | "D" | "U". */
export async function machineGitStatus(machine: container.Container, signal?: AbortSignal) {
  const result = await container.exec(
    machine,
    `
${FIND_REPOS} | while IFS= read -r -d '' repo; do
  printf '%s\\0' "$repo"
  git -C "$repo" status --porcelain=v1 -z -uall 2>/dev/null
  printf '\\0'
done`,
    { signal, timeoutMs: 30_000, outputLimit: 4 * 1024 * 1024 },
  );
  const status: Record<string, string> = Object.create(null);
  if (result.truncated) return status;
  const entries = result.stdout.split("\0");
  let repo = "";
  for (let index = 0; index < entries.length; index++) {
    const entry = entries[index];
    if (!repo || !entry) {
      repo = entry;
      continue;
    }
    const code = entry.slice(0, 2);
    const file = entry.slice(3);
    // In porcelain -z, a rename or copy is followed by the old name.
    if (/[RC]/.test(code)) index++;
    const path = repo === "." ? file : `${repo}/${file}`;
    status[path] = code === "??" ? "U" : code.includes("D") ? "D" : code.includes("A") ? "A" : "M";
  }
  return status;
}

/** A file's bytes, base64-encoded on the machine so binary content survives the trip. */
export async function readMachineFileBytes(
  machine: container.Container,
  target: string,
  signal?: AbortSignal,
) {
  const file = container.resolvePath(machine, target);
  const result = await container.exec(
    machine,
    `f="$AGENT_PATH"; [ -f "$f" ] || exit 2; [ "$(stat -Lc %s "$f")" -le 15728640 ] || exit 3; base64 -w0 "$f"`,
    { env: { AGENT_PATH: file }, signal, timeoutMs: 30_000, outputLimit: 21 * 1024 * 1024 },
  );
  if (result.exitCode === 3 || result.truncated || result.stdout.length > 20 * 1024 * 1024)
    throw new Error("The file is larger than 15 MB.");
  if (result.exitCode !== 0) throw new Error(`Could not read ${file}`);
  return Buffer.from(result.stdout.trim(), "base64");
}

type SearchMatch = { path: string; line: number; text: string };

/** Lines matching a literal query in /workspace (ripgrep, .gitignore honored). */
export async function searchMachineFiles(
  machine: container.Container,
  query: string,
  signal?: AbortSignal,
): Promise<{ matches: SearchMatch[]; truncated: boolean }> {
  const result = await container.exec(
    machine,
    `rg --null --no-heading --line-number --color=never --max-columns=240 --max-columns-preview --fixed-strings --smart-case -g '!node_modules' -e "$AGENT_QUERY" . | head -z -n 502`,
    { env: { AGENT_QUERY: query }, signal, timeoutMs: 30_000, outputLimit: 2 * 1024 * 1024 },
  );
  // Each NUL ends a path. Reading through path 502 gives us up to 501 complete hits.
  const matches = Array.from(
    result.stdout.matchAll(/\.\/([^\0]+)\0(\d+):([^\n]*)\n/gy),
    ([, path, line, text]) => ({ path, line: Number(line), text }),
  );
  return { matches: matches.slice(0, 500), truncated: result.truncated || matches.length > 500 };
}

const DIFF_BASE = `def=$(git symbolic-ref --quiet --short refs/remotes/origin/HEAD 2>/dev/null || true)
base=$(git merge-base HEAD "$def" 2>/dev/null || git rev-parse --verify --quiet HEAD || git hash-object -t tree /dev/null)`;

/** Keep the file index independent of patch sizes. NUL-delimited paths can contain tabs and quotes. */
export async function machineDiff(
  machine: container.Container,
  signal?: AbortSignal,
): Promise<{ repos: RepoDiff[]; truncated: boolean }> {
  const result = await container.exec(
    machine,
    `set -e
${FIND_REPOS} | while IFS= read -r -d '' repo; do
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
export async function machineFileDiff(
  machine: container.Container,
  repo: string,
  path: string,
  signal?: AbortSignal,
) {
  const limit = 256 * 1024;
  const result = await container.exec(
    machine,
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
export async function describeWorkspace(projectId: string, signal?: AbortSignal) {
  const result = await inspectMachine(
    projectId,
    `
shopt -s nullglob dotglob
for d in *; do
  case "$d" in ${PRUNED.join("|")}) continue ;; esac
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
  return result.stdout.trim();
}
