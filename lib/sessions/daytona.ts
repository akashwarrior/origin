import { setTimeout as delay } from "node:timers/promises";
import { capMachineSize, type MachineSize } from "./machines.ts";
import { IDLE_SLEEP_MS, workspaceLinks } from "./machine-runtime.ts";

type Sandbox = {
  toolboxProxyUrl?: string;
  id: string;
  name: string;
  state: string;
  public: boolean;
  labels: Record<string, string>;
};
type Secret = { id: string; name: string };
const pathFor = (name: string) => "/sandbox/" + encodeURIComponent(name);

// Daytona v0 control plane. Never forward API error bodies (they may contain submitted credentials).
async function api<T>(
  path: string,
  method = "GET",
  body?: unknown,
  { missing, signal }: { missing?: boolean; signal?: AbortSignal } = {},
): Promise<T> {
  const key = process.env.DAYTONA_API_KEY?.trim();
  if (!key) throw new Error("DAYTONA_API_KEY is required for Daytona machines.");
  const response = await fetch("https://app.daytona.io/api" + path, {
    method,
    redirect: "error",
    cache: "no-store",
    signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(30_000)]) : AbortSignal.timeout(30_000),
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

export async function findSandbox(name: string, signal?: AbortSignal) {
  const sandbox = await api<Sandbox | null>(pathFor(name), "GET", undefined, { missing: true, signal });
  if (sandbox && (sandbox.public !== false || sandbox.name !== name || sandbox.labels?.origin !== name)) {
    throw new Error("Refusing to use a public or unrelated Daytona sandbox.");
  }
  return sandbox;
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

// Mount just the one-repository, read-only installation token. Git and gh use the proxy placeholder.
export async function setRepositorySecret(name: string, value: string, signal?: AbortSignal) {
  const id = await secretId(name, signal);
  const hosts = ["github.com", "api.github.com"];
  if (id) {
    await api("/secret/" + encodeURIComponent(id), "PATCH", { value, hosts }, { signal });
  } else {
    const created = await api<Secret>("/secret", "POST", { name, value, hosts }, { signal });
    vaultIds.set(name, created.id);
  }
}

export async function startDaytona(
  name: string,
  requested: MachineSize,
  dockerfile: string,
  github: boolean,
  existing: Sandbox | null,
  signal = AbortSignal.timeout(200_000),
) {
  signal.throwIfAborted();
  if (!existing) {
    const size = capMachineSize(requested);
    await api(
      "/sandbox",
      "POST",
      {
        name,
        public: false,
        labels: { origin: name },
        user: "root",
        buildInfo: { dockerfileContent: dockerfile },
        cpu: size.cpus,
        memory: size.memoryGb,
        disk: 20,
        autoStopInterval: Math.max(1, Math.ceil(IDLE_SLEEP_MS / 60_000)),
        autoDeleteInterval: -1,
        ...(github && { secrets: [{ GH_TOKEN: name }] }),
      },
      { signal },
    );
  } else if (["stopped", "archived", "paused"].includes(existing.state)) {
    await api(pathFor(name) + "/start", "POST", undefined, { signal });
  } else if (existing.state === "started") return;

  while (true) {
    await delay(2000, undefined, { signal });
    signal.throwIfAborted();
    const sandbox = await findSandbox(name, signal);
    if (sandbox?.state === "started") return;
    if (sandbox && ["error", "build_failed", "destroyed"].includes(sandbox.state)) {
      throw new Error("Daytona failed to start the machine. Check the sandbox build logs.");
    }
  }
}

export async function stopDaytona(name: string, remove: boolean) {
  const sandbox = await findSandbox(name);
  if (sandbox) {
    if (remove) await api(pathFor(name), "DELETE", undefined, { missing: true });
    else if (sandbox.state === "started") await api(pathFor(name) + "/stop", "POST");
  }
  if (remove) {
    const id = await secretId(name);
    if (id) await api("/secret/" + encodeURIComponent(id), "DELETE", undefined, { missing: true });
    vaultIds.delete(name);
  }
}

// Use the toolbox only to start the controller. All subsequent traffic is scoped to a single
// private port, with no organization key or sandbox-wide preview token on that connection.
export async function openDaytonaController(name: string, port: number, command: string) {
  const sandbox = await findSandbox(name);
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
    signal: AbortSignal.timeout(20000),
    headers: {
      Authorization: "Bearer " + process.env.DAYTONA_API_KEY!.trim(),
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ command, cwd: "/workspace", timeout: 15 }),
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

const previews = workspaceLinks<URL>();

export function daytonaPreview(name: string, port: number) {
  return previews.get(name + ":" + port, async () => {
    const sandbox = await findSandbox(name);
    if (sandbox?.state !== "started") throw new Error("The Daytona machine is not running.");
    return new URL(await signedPort(sandbox.id, port));
  });
}

export async function keepDaytonaActive(id: string) {
  await api(pathFor(id) + "/last-activity", "POST", {});
}
