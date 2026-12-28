import { createHash, createHmac } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { openDaytonaController } from "./daytona";
import { docker } from "./docker";
import { gitSetup, playwrightPackage, WORKSPACE } from "./machine-image";
import { usesDaytona, workspaceCache } from "./machine-runtime";

export const CONTROL_PORT = 39001;
type Controller = { origin: string; headers: Record<string, string> };
const connections = workspaceCache<Controller>(240_000);

// Stock snapshots run as the Daytona user. Only creating /workspace needs root.
function daytonaSetup() {
  const install = `${gitSetup("global").join("\n     ")}
     mkdir -p "$HOME/.local/bin"
     corepack enable --install-directory "$HOME/.local/bin"
     npm install -g --prefix "$HOME/.local" --no-audit --no-fund --ignore-scripts --fetch-retries=1 ${playwrightPackage}`;
  const version = createHash("sha256").update(install).digest("hex");
  return `if [ ! -d ${WORKSPACE} ]; then
     sudo -n install -d -o "$(id -u)" -g "$(id -g)" ${WORKSPACE}
   fi
   export COREPACK_ENABLE_DOWNLOAD_PROMPT=0
   export PATH="$HOME/.local/bin:$PATH"
   export NODE_PATH="$HOME/.local/lib/node_modules"
   marker="$HOME/.local/.origin-setup"
   if [ "$(cat "$marker" 2>/dev/null || true)" != "${version}" ]; then
     ${install}
     echo "${version}" > "$marker"
   fi`;
}

// Node runs these files inside the workspace. Only the source payload is shared across sessions.
let workspaceSource: string | undefined;
function bootstrap(key: string) {
  workspaceSource ??= [
    usesDaytona ? daytonaSetup() : "",
    ...["server.ts", "browser.ts", "terminals.ts", "process.ts"].map((name) => {
      const data = gzipSync(readFileSync(join(process.cwd(), "lib/sessions/workspace", name))).toString(
        "base64",
      );
      return `echo '${data}' | base64 -d | gzip -d > "$dir/${name}"`;
    }),
  ].join("\n   ");
  return `set -eu
mkdir -p /tmp/agent
(
 flock -w ${usesDaytona ? 55 : 12} 9
 ready() {
   curl -fsS --max-time 1 -H 'x-origin-control: ${key}' -d '{}' http://127.0.0.1:${CONTROL_PORT}/status >/dev/null 2>&1
 }
 if ! ready; then
   dir=$(mktemp -d)
   cd "$dir"
   ${workspaceSource}
   ln -s "$NODE_PATH" "$dir/node_modules"
   ORIGIN_CONTROL=${key} setsid node "$dir/server.ts" ${CONTROL_PORT} 9>&- >/tmp/agent/controller.log 2>&1 </dev/null &
   for i in $(seq 1 80); do
     ready && exit 0
     sleep 0.1
   done
   exit 1
 fi
) 9>/tmp/agent/controller.lock`;
}

async function connect(name: string): Promise<Controller> {
  const secret = process.env.BETTER_AUTH_SECRET;
  if (!secret) throw new Error("BETTER_AUTH_SECRET is required.");
  const key = createHmac("sha256", secret)
    .update("origin:workspace:" + name)
    .digest("hex");
  const headers = { "x-origin-control": key, "x-daytona-skip-preview-warning": "true" };
  const command = bootstrap(key);
  if (usesDaytona) return { origin: await openDaytonaController(name, CONTROL_PORT, command), headers };
  const mapping = await docker(["port", name, CONTROL_PORT + "/tcp"], { timeoutMs: 5000 });
  const port = /^127\.0\.0\.1:(\d+)$/m.exec(mapping.stdout)?.[1];
  if (!port) throw new Error("The local workspace has no control port.");
  const result = await docker(["exec", name, "bash", "-c", command], { timeoutMs: 20000 });
  if (result.exitCode) throw new Error("Could not start the workspace controller.");
  return { origin: "http://127.0.0.1:" + port, headers };
}

export const forgetController = connections.forget;

export function workspaceController(name: string) {
  return connections.get(name, () => connect(name));
}

export async function workspaceRequest(name: string, path: string, body: unknown, signal?: AbortSignal) {
  const { origin, headers } = await workspaceController(name);
  try {
    const result = await fetch(origin + "/" + path, {
      method: "POST",
      headers: { ...headers, "Content-Type": "application/json" },
      body: JSON.stringify(body),
      redirect: "error",
      cache: "no-store",
      signal,
    });
    if (result.status === 404 || result.status === 409) return result;
    if (!result.ok) throw new Error();
    return result;
  } catch {
    signal?.throwIfAborted();
    forgetController(name);
    throw new Error("Lost connection to the workspace.");
  }
}

export async function workspaceJson<T>(
  name: string,
  path: string,
  body: unknown,
  signal?: AbortSignal,
): Promise<T> {
  const response = await workspaceRequest(name, path, body, signal);
  if (!response.ok)
    throw new Error(
      response.status === 404 ? "Workspace resource not found" : (await response.text()).slice(0, 4000),
    );
  return response.json();
}
