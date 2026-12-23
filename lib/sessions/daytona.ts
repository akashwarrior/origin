import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { capMachineSize, type MachineSize } from "./machines.ts";

export function usesDaytona() {
  const provider =
    process.env.MACHINE_PROVIDER ?? (process.env.NODE_ENV === "production" ? "daytona" : "docker");
  if (provider !== "docker" && provider !== "daytona") throw new Error("Unknown MACHINE_PROVIDER");
  return provider === "daytona";
}

type Sandbox = { id: string; name: string; state: string; public: boolean; labels: Record<string, string> };
type Secret = { id: string; name: string };
const pathFor = (name: string) => "/sandbox/" + encodeURIComponent(name);

// Daytona v0 control plane. Never forward API error bodies (they may contain submitted credentials).
async function api<T>(path: string, method = "GET", body?: unknown, missing = false): Promise<T> {
  const key = process.env.DAYTONA_API_KEY?.trim();
  if (!key) throw new Error("DAYTONA_API_KEY is required for Daytona machines.");
  const response = await fetch("https://app.daytona.io/api" + path, {
    method,
    redirect: "error",
    cache: "no-store",
    signal: AbortSignal.timeout(30_000),
    headers: { Authorization: "Bearer " + key, "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (missing && response.status === 404) return null as T;
  if (!response.ok) throw new Error(`Daytona ${method} ${path.split("?")[0]} failed (${response.status}).`);
  const text = await response.text();
  if (!text) return undefined as T;
  if (!response.headers.get("content-type")?.includes("json"))
    throw new Error("Unexpected Daytona response.");
  return JSON.parse(text) as T;
}

export async function findSandbox(name: string) {
  const sandbox = await api<Sandbox | null>(pathFor(name), "GET", undefined, true);
  if (sandbox && (sandbox.public !== false || sandbox.name !== name || sandbox.labels?.origin !== name)) {
    throw new Error("Refusing to use a public or unrelated Daytona sandbox.");
  }
  return sandbox;
}

const vaultIds = new Map<string, string>();
async function secretId(name: string) {
  const cached = vaultIds.get(name);
  if (cached) return cached;
  let cursor: string | undefined;
  do {
    const page: { items: Secret[]; cursor?: string; nextCursor?: string } = await api(
      "/secret/paginated" + (cursor ? "?cursor=" + encodeURIComponent(cursor) : ""),
    );
    const found = page.items.find((item) => item.name === name);
    if (found) {
      vaultIds.set(name, found.id);
      return found.id;
    }
    cursor = page.nextCursor ?? page.cursor;
  } while (cursor);
}

// Mount just the one-repository, read-only installation token. Git and gh use the proxy placeholder.
export async function setRepositorySecret(name: string, value: string) {
  const id = await secretId(name);
  const hosts = ["github.com", "api.github.com"];
  if (id) {
    await api("/secret/" + encodeURIComponent(id), "PATCH", { value, hosts });
  } else {
    const created = await api<Secret>("/secret", "POST", { name, value, hosts });
    vaultIds.set(name, created.id);
  }
}

export async function startDaytona(
  name: string,
  requested: MachineSize,
  dockerfile: string,
  github: boolean,
  existing: Sandbox | null,
) {
  if (!existing) {
    const size = capMachineSize(requested);
    await api("/sandbox", "POST", {
      name,
      public: false,
      labels: { origin: name },
      user: "root",
      buildInfo: { dockerfileContent: dockerfile },
      cpu: size.cpus,
      memory: size.memoryGb,
      disk: 20,
      autoStopInterval: Math.max(1, Math.ceil(Number(process.env.MACHINE_IDLE_SLEEP_MS ?? 600000) / 60000)),
      autoDeleteInterval: -1,
      ...(github && { secrets: [{ GH_TOKEN: name }] }),
    });
  } else if (["stopped", "archived", "paused"].includes(existing.state)) {
    await api(pathFor(name) + "/start", "POST");
  } else if (existing.state === "started") return;

  const deadline = Date.now() + 10 * 60_000;
  while (Date.now() < deadline) {
    await delay(2000);
    const sandbox = await findSandbox(name);
    if (sandbox?.state === "started") return;
    if (sandbox && ["error", "build_failed", "destroyed"].includes(sandbox.state)) {
      throw new Error("Daytona failed to start the machine. Check the sandbox build logs.");
    }
  }
  throw new Error("Timed out starting the Daytona machine.");
}

export async function stopDaytona(name: string, remove: boolean) {
  await forgetSsh(name);
  const sandbox = await findSandbox(name);
  if (sandbox) {
    if (remove) await api(pathFor(name), "DELETE", undefined, true);
    else if (sandbox.state === "started") await api(pathFor(name) + "/stop", "POST");
  }
  if (remove) {
    const id = await secretId(name);
    if (id) await api("/secret/" + encodeURIComponent(id), "DELETE", undefined, true);
    vaultIds.delete(name);
  }
}

// OpenSSH carries command stdin/stdout, terminal traffic, previews and the CDP connection.
// Keep the temporary SSH login out of process arguments and out of the remote environment.
type Login = { dir: string; expires: number };
const logins = new Map<string, Promise<Login>>();
async function forgetSsh(name: string) {
  const pending = logins.get(name);
  logins.delete(name);
  const login = await pending?.catch(() => undefined);
  if (login) await rm(login.dir, { recursive: true, force: true });
}

async function createLogin(name: string) {
  const sandbox = await findSandbox(name);
  if (sandbox?.state !== "started") throw new Error("The Daytona sandbox is not running.");
  const { token } = await api<{ token: string }>(
    pathFor(sandbox.id) + "/ssh-access?expiresInMinutes=10",
    "POST",
  );
  if (!token || !/^[A-Za-z0-9._=-]+$/.test(token)) throw new Error("Invalid Daytona SSH response.");
  const dir = await mkdtemp(join(tmpdir(), "origin-ssh-"));
  await writeFile(join(dir, "config"), "User " + token + "\n", { mode: 0o600 });
  setTimeout(() => {
    void rm(dir, { recursive: true, force: true }).catch(() => undefined);
    const pending = logins.get(name);
    void pending
      ?.then((login) => {
        if (login.dir === dir && logins.get(name) === pending) logins.delete(name);
      })
      .catch(() => undefined);
  }, 600_000).unref();
  return { dir, expires: Date.now() + 540_000 };
}

export async function sshArgs(name: string, command: string) {
  let pending = logins.get(name);
  if (pending && (await pending).expires <= Date.now() && logins.get(name) === pending) logins.delete(name);
  pending = logins.get(name);
  if (!pending) {
    pending = createLogin(name);
    logins.set(name, pending);
    void pending.catch(() => {
      if (logins.get(name) === pending) logins.delete(name);
    });
  }
  const { dir } = await pending;
  return [
    // Local SSH diagnostics can include the temporary username. Only forward remote stderr.
    "-q",
    "-T",
    "-F",
    join(dir, "config"),
    "-o",
    "BatchMode=yes",
    "-o",
    "StrictHostKeyChecking=yes",
    "-o",
    "ConnectTimeout=15",
    "-o",
    "IdentityAgent=none",
    "-o",
    "PubkeyAuthentication=no",
    "-o",
    "ControlMaster=auto",
    "-o",
    "ControlPersist=60",
    "-o",
    "ControlPath=" + join(dir, "socket"),
    "ssh.app.daytona.io",
    command,
  ];
}
