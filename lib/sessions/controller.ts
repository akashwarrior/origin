import { createHash, createHmac } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { exec, type Workspace, activeWorkspace } from './container';
import { forgetDaytona, signedPort } from './daytona';
import { CONTROL_PORT, execSandbox } from './docker-machine.server';
import { playwrightPackage } from './machine-image';
import { usesDaytona, workspaceCache } from './machine-runtime';
import type { status, browserTools } from './workspace/browser';

export interface WorkspaceInputs {
  ready: { version: string };
  status: Record<string, never>;
  open: { url: string };
  console: Record<string, never>;
  snapshot: Record<string, never>;
  screenshot: { url?: string; fullPage?: boolean };
  run: {
    script: string;
    options: { screenshot?: boolean; fullPage?: boolean };
  };
  close: Record<string, never>;
}

type WorkspaceMethods = typeof browserTools & {
  status: typeof status;
};

export type WorkspaceResult<K extends keyof WorkspaceMethods> = Awaited<
  ReturnType<WorkspaceMethods[K]>
>;

const MISSING_BROWSER_TOOLS = 78;

interface Controller {
  origin: string;
  headers: Record<string, string>;
}
const connections = workspaceCache<Controller>(240_000);

// Node runs these files inside the workspace. Only the source payload is shared across sessions.
function workspaceSource() {
  const files = ['server.ts', 'browser.ts', 'process.ts'];
  return [
    usesDaytona
      ? `export PATH="$HOME/.local/bin:$PATH"
   export NODE_PATH="$HOME/.local/lib/node_modules"
   test -f "$NODE_PATH/playwright-core/package.json" || exit ${MISSING_BROWSER_TOOLS}
   command -v chromium chromium-browser google-chrome >/dev/null || exit ${MISSING_BROWSER_TOOLS}
   node -e 'process.exit(process.features.typescript ? 0 : 1)' 2>/dev/null || exit ${MISSING_BROWSER_TOOLS}`
      : '',
    'dir=$(mktemp -d)',
    'cd "$dir"',
    ...files.map(name => {
      const data = gzipSync(
        readFileSync(join(process.cwd(), 'lib/sessions/workspace', name)),
      ).toString('base64');
      return `echo '${data}' | base64 -d | gzip -d > "$dir/${name}"`;
    }),
  ].join('\n   ');
}

let cachedSource: string | undefined;
function bootstrap(key: string) {
  const source = usesDaytona
    ? (cachedSource ??= workspaceSource())
    : workspaceSource();
  const version = createHash('sha256').update(source).digest('hex');
  return `set -eu
mkdir -p /tmp/agent
(
 flock -w ${usesDaytona ? 55 : 12} 9
 ready() {
   curl -fsS --max-time 1 -H 'x-origin-control: ${key}' -d '{"version":"${version}"}' http://127.0.0.1:${CONTROL_PORT}/ready >/dev/null 2>&1
 }
 if ! ready; then
   ${source}
   ln -s "$NODE_PATH" "$dir/node_modules"
   ORIGIN_CONTROL=${key} setsid node "$dir/server.ts" ${CONTROL_PORT} ${version} ${usesDaytona ? '' : '--docker'} 9>&- >/tmp/agent/controller.log 2>&1 </dev/null &
   for i in $(seq 1 80); do
     ready && exit 0
     sleep 0.1
   done
   exit 1
 fi
) 9>/tmp/agent/controller.lock`;
}

function controlKey(name: string) {
  const secret = process.env.BETTER_AUTH_SECRET;
  if (!secret) {
    throw new Error('BETTER_AUTH_SECRET is required.');
  }
  return createHmac('sha256', secret)
    .update('origin:workspace:' + name)
    .digest('hex');
}

async function connect({
  name,
  kind,
  sandbox,
}: Workspace): Promise<Controller> {
  const key = controlKey(name);
  const headers = {
    'x-origin-control': key,
    'x-daytona-skip-preview-warning': 'true',
  };
  const command = bootstrap(key);
  if (kind === 'daytona') {
    const [started, origin] = await Promise.all([
      sandbox.process.run(
        { argv: ['bash', '-c', command] },
        { executionTimeoutSeconds: 60, timeoutSeconds: 65 },
      ),
      signedPort(sandbox, CONTROL_PORT),
    ]);
    if (started.exitCode === MISSING_BROWSER_TOOLS) {
      throw new Error(
        `The browser needs Node.js 24+, Chromium and ${playwrightPackage}. Install missing tools only. For Playwright use npm install -g --prefix "$HOME/.local" ${playwrightPackage}, then retry.`,
      );
    }
    if (started.exitCode !== 0) {
      throw new Error('Could not start the workspace controller.');
    }
    return { origin, headers };
  }
  const [mapping, result] = await Promise.all([
    sandbox.port(CONTROL_PORT),
    execSandbox(sandbox, command, { timeoutMs: 20_000 }),
  ]);
  const port = mapping.bindings.find(
    binding => binding.hostIp === '127.0.0.1',
  )?.hostPort;
  if (!port) {
    throw new Error('The local workspace has no control port.');
  }
  if (result.exitCode) {
    throw new Error('Could not start the workspace controller.');
  }
  return { origin: 'http://127.0.0.1:' + port, headers };
}

export function forgetController(name: string) {
  connections.forget(name);
  forgetDaytona(name);
}

export function workspaceController(name: string) {
  return connections.get(name, async () =>
    connect(await activeWorkspace(name)),
  );
}

export async function workspaceJson<K extends keyof WorkspaceMethods>(
  machine: Workspace,
  path: K,
  body: WorkspaceInputs[K],
  signal?: AbortSignal,
): Promise<WorkspaceResult<K>> {
  const { name } = machine;
  // Reading browser state must not launch the controller.
  if (path === 'status') {
    const { exitCode, stdout } = await exec(
      machine,
      `curl -fsS --max-time 2 -H 'x-origin-control: ${controlKey(name)}' -d '{}' http://127.0.0.1:${CONTROL_PORT}/${path}`,
      { cwd: '/', timeoutMs: 3000, signal },
    );
    if (exitCode === 7) {
      return null as WorkspaceResult<K>;
    }
    if (exitCode !== 0) {
      throw new Error('Could not read workspace status.');
    }
    return JSON.parse(stdout);
  }
  const { origin, headers } = await connections.get(name, () =>
    connect(machine),
  );
  let response;
  try {
    response = await fetch(origin + '/' + path, {
      method: 'POST',
      headers: { ...headers, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      redirect: 'error',
      cache: 'no-store',
      signal,
    });
    if (!response.ok && response.status !== 404 && response.status !== 409) {
      throw new Error();
    }
  } catch {
    signal?.throwIfAborted();
    forgetController(name);
    throw new Error('Lost connection to the workspace.');
  }
  if (!response.ok) {
    throw new Error(
      response.status === 404
        ? 'Workspace resource not found'
        : (await response.text()).slice(0, 4000),
    );
  }
  return response.json();
}
