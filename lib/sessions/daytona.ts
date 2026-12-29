import { setTimeout as delay } from "node:timers/promises";
import { z } from "zod";
import { daytonaSnapshot, type MachineSize } from "./machines.ts";
import { IDLE_SLEEP_MS, workspaceCache } from "./machine-runtime.ts";

export type Sandbox = {
  autoArchiveInterval?: number;
  toolboxProxyUrl?: string;
  id: string;
  cpu: number;
  memory: number;
  organizationId: string;
  name: string;
  state: string;
  public: boolean;
  labels: Record<string, string>;
};
type Secret = { id: string; name: string };
const pathFor = (name: string) => "/sandbox/" + encodeURIComponent(name);

export class SandboxCreationError extends Error {}

// Daytona v0 control plane. Never forward API error bodies (they may contain submitted credentials).
async function api<T>(
  path: string,
  method = "GET",
  body?: unknown,
  { missing, signal, analytics }: { missing?: boolean; signal?: AbortSignal; analytics?: boolean } = {},
): Promise<T> {
  const key = process.env.DAYTONA_API_KEY?.trim();
  if (!key) throw new Error("DAYTONA_API_KEY is required for Daytona machines.");
  const base = analytics ? "https://analytics.app.daytona.io" : "https://app.daytona.io/api";
  const response = await fetch(base + path, {
    method,
    redirect: "error",
    cache: "no-store",
    signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(30_000)]) : AbortSignal.timeout(30_000),
    headers: { Authorization: "Bearer " + key, "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (missing && response.status === 404) return null as T;
  if (!response.ok && method === "POST" && path === "/sandbox")
    throw new SandboxCreationError(
      `Daytona rejected the workspace request (HTTP ${response.status}). Check the Daytona audit log for the reason.`,
    );
  if (!response.ok) throw new Error(`Daytona ${method} ${path.split("?")[0]} failed (${response.status}).`);
  const text = await response.text();
  if (!text) return undefined as T;
  if (!response.headers.get("content-type")?.includes("json"))
    throw new Error("Unexpected Daytona response.");
  return JSON.parse(text) as T;
}

const charges = z.array(z.object({ sandboxId: z.string().min(1), totalPrice: z.number().nonnegative() }));
const prices = workspaceCache<Map<string, number>>(60_000);

// The analytics endpoint returns cumulative charges for the entire organization.
export function daytonaPrices(organizationId: string, since: Date) {
  const from = since.toISOString();
  return prices.get(organizationId + ":" + from, async () => {
    const params = new URLSearchParams({ from, to: new Date().toISOString() });
    const rows = await api<unknown>(
      `/organization/${encodeURIComponent(organizationId)}/usage/sandbox?${params}`,
      "GET",
      undefined,
      { analytics: true, signal: AbortSignal.timeout(10_000) },
    );
    return new Map(charges.parse(rows).map(({ sandboxId, totalPrice }) => [sandboxId, totalPrice]));
  });
}

export async function findSandbox(name: string, signal?: AbortSignal) {
  const sandbox = await api<Sandbox | null>(pathFor(name), "GET", undefined, { missing: true, signal });
  return sandbox === null ? null : verifySandbox(name, sandbox);
}

function verifySandbox(name: string, sandbox: Sandbox) {
  if (!sandbox?.id || !sandbox.organizationId || !sandbox.state)
    throw new Error("Incomplete Daytona sandbox response.");
  if (sandbox.public !== false || sandbox.name !== name || sandbox.labels?.origin !== name) {
    throw new Error("Refusing to use a public or unrelated Daytona sandbox.");
  }
  return sandbox;
}

const ARCHIVE_MINUTES = 60;

export async function configureArchive(sandbox: Sandbox) {
  if (sandbox.autoArchiveInterval !== ARCHIVE_MINUTES)
    await api(pathFor(sandbox.id) + "/autoarchive/" + ARCHIVE_MINUTES, "POST");
}

export function sandboxState(state: string | undefined) {
  switch (state) {
    case undefined:
    case "destroyed":
      return "MISSING";
    case "started":
      return "RUNNING";
    case "stopped":
    case "paused":
      return "SLEEPING";
    case "archived":
      return "ARCHIVED";
    case "archiving":
      return "ARCHIVING";
    case "stopping":
    case "pausing":
    case "destroying":
      return "STOPPING";
    case "error":
    case "build_failed":
      return "FAILED";
    case "starting":
    case "creating":
    case "restoring":
    case "resuming":
    case "pending_build":
    case "building_snapshot":
    case "pulling_snapshot":
      return "BOOTING";
    default:
      return null;
  }
}

const vaultIds = new Map<string, string>();
async function secretId(name: string, signal?: AbortSignal) {
  const cached = vaultIds.get(name);
  if (cached) return cached;
  let cursor: string | undefined;
  do {
    const page: { items: Secret[]; cursor?: string; nextCursor?: string } = await api(
      "/secret/paginated" + (cursor ? "?cursor=" + encodeURIComponent(cursor) : ""),
      "GET",
      undefined,
      { signal },
    );
    const found = page.items.find((item) => item.name === name);
    if (found) {
      vaultIds.set(name, found.id);
      return found.id;
    }
    cursor = page.nextCursor ?? page.cursor;
  } while (cursor);
}

// The proxy substitutes this repository's read-only token for Git over HTTPS.
export async function setRepositorySecret(name: string, reader: Promise<string>, signal?: AbortSignal) {
  const [id, value] = await Promise.all([secretId(name, signal), reader]);
  const hosts = ["github.com"];
  if (id) {
    await api("/secret/" + encodeURIComponent(id), "PATCH", { value, hosts }, { signal });
  } else {
    const created = await api<Secret>("/secret", "POST", { name, value, hosts }, { signal });
    vaultIds.set(name, created.id);
  }
}

export async function createDaytona(
  name: string,
  requested: MachineSize,
  github: boolean,
  signal = AbortSignal.timeout(200_000),
  replaces?: string,
) {
  signal.throwIfAborted();
  const sandbox = await api<Sandbox>(
    "/sandbox",
    "POST",
    {
      name,
      public: false,
      labels: { origin: name, ...(replaces && { replaces }) },
      snapshot: daytonaSnapshot(requested),
      autoStopInterval: Math.max(1, Math.ceil(IDLE_SLEEP_MS / 60_000)),
      autoArchiveInterval: ARCHIVE_MINUTES,
      autoDeleteInterval: -1,
      ...(github && { secrets: [{ GH_TOKEN: name }] }),
    },
    { signal },
  );
  return verifySandbox(name, sandbox);
}

export async function startDaytona(current: Sandbox, signal = AbortSignal.timeout(200_000)) {
  const { id, name, state } = current;
  signal.throwIfAborted();
  if (["stopped", "archived", "paused"].includes(state)) {
    await api(pathFor(name) + "/start", "POST", undefined, { signal });
  } else if (state === "started") return current;

  // Back off while an archived workspace is being restored.
  for (let waitMs = 500; ; waitMs = Math.min(waitMs * 2, 2_000)) {
    await delay(waitMs, undefined, { signal });
    signal.throwIfAborted();
    const sandbox = await findSandbox(name, signal);
    if (sandbox && sandbox.id !== id) throw new Error("Daytona sandbox changed during startup.");
    if (sandbox?.state === "started") return sandbox;
    if (sandbox && ["error", "build_failed", "destroyed"].includes(sandbox.state)) {
      throw new Error("Daytona failed to start the machine. Check the sandbox logs.");
    }
  }
}

export async function stopDaytona(name: string, remove: boolean, current?: Sandbox) {
  const sandbox = current ?? (await findSandbox(name));
  if (sandbox) {
    if (remove) await api(pathFor(name), "DELETE", undefined, { missing: true });
    else if (sandbox.state === "started") await api(pathFor(sandbox.id) + "/stop", "POST");
  }
  if (remove) {
    const id = await secretId(name);
    if (id) await api("/secret/" + encodeURIComponent(id), "DELETE", undefined, { missing: true });
    vaultIds.delete(name);
  }
}

// Use the toolbox only to start the controller. All subsequent traffic is scoped to a single
// private port, with no organization key or sandbox-wide preview token on that connection.
export async function openDaytonaController(name: string, port: number, command: string, ready?: Sandbox) {
  const sandbox = ready ? verifySandbox(name, ready) : await findSandbox(name);
  if (sandbox?.state !== "started") throw new Error("The Daytona machine is not running.");
  const path = pathFor(sandbox.id);
  const proxy = sandbox.toolboxProxyUrl || (await api<{ url: string }>(path + "/toolbox-proxy-url")).url;
  const endpoint = new URL(
    proxy.replace(/\/+$/, "") + "/" + encodeURIComponent(sandbox.id) + "/process/execute",
  );
  if (
    endpoint.protocol !== "https:" ||
    !endpoint.hostname.endsWith(".daytona.io") ||
    endpoint.username ||
    endpoint.password
  )
    throw new Error("Invalid Daytona toolbox URL.");
  const response = await fetch(endpoint, {
    method: "POST",
    redirect: "error",
    cache: "no-store",
    signal: AbortSignal.timeout(65_000),
    headers: {
      Authorization: "Bearer " + process.env.DAYTONA_API_KEY!.trim(),
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ command, cwd: "/", timeout: 60 }),
  });
  if (!response.ok) throw new Error(`Daytona toolbox failed (${response.status}).`);
  const result = await response.json();
  if ((result.exitCode ?? result.code) !== 0) throw new Error("Could not start the workspace controller.");
  return signedPort(sandbox.id, port);
}

async function signedPort(id: string, port: number) {
  const link = await api<{ url: string; port: number; sandboxId: string }>(
    pathFor(id) + "/ports/" + port + "/signed-preview-url?expiresInSeconds=300",
  );
  const url = new URL(link.url);
  if (
    link.port !== port ||
    link.sandboxId !== id ||
    url.protocol !== "https:" ||
    url.href !== url.origin + "/"
  )
    throw new Error("Invalid Daytona preview URL.");
  return url.origin;
}

const previews = workspaceCache<URL>(240_000);

export function daytonaPreview(name: string, port: number, sandboxId: string) {
  return previews.get(sandboxId + ":" + port, async () => {
    const sandbox = await findSandbox(name);
    if (sandbox?.state !== "started" || sandbox.id !== sandboxId)
      throw new Error("The Daytona machine is not running.");
    return new URL(await signedPort(sandbox.id, port));
  });
}

export async function keepDaytonaActive(id: string) {
  await api(pathFor(id) + "/last-activity", "POST", {});
}
