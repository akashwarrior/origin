import { createHash, createHmac } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { exec } from './container';
import { forgetToolbox, openDaytonaController } from './daytona';
import { docker } from './docker';
import { playwrightPackage } from './machine-image';
import { usesDaytona, workspaceCache } from './machine-runtime';

export const CONTROL_PORT = 39001;
type Controller = { origin: string; headers: Record<string, string> };
const connections = workspaceCache<Controller>(240_000);

// Node runs these files inside the workspace. Only the source payload is shared across sessions.
function workspaceSource() {
  const files = ['server.ts', 'browser.ts', 'process.ts'];
  if (!usesDaytona) {
    files.push('terminals.ts');
  }
  return [
    usesDaytona
      ? `export COREPACK_ENABLE_DOWNLOAD_PROMPT=0
   export PATH="$HOME/.local/bin:$PATH"
   export NODE_PATH="$HOME/.local/lib/node_modules"
   export ORIGIN_PLAYWRIGHT="${playwrightPackage}"`
      : '',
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
   dir=$(mktemp -d)
   cd "$dir"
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

async function connect(name: string): Promise<Controller> {
  const key = controlKey(name);
  const headers = {
    'x-origin-control': key,
    'x-daytona-skip-preview-warning': 'true',
  };
  const command = bootstrap(key);
  if (usesDaytona) {
    return {
      origin: await openDaytonaController(name, CONTROL_PORT, command),
      headers,
    };
  }
  const mapping = await docker(['port', name, CONTROL_PORT + '/tcp'], {
    timeoutMs: 5000,
  });
  const port = /^127\.0\.0\.1:(\d+)$/m.exec(mapping.stdout)?.[1];
  if (!port) {
    throw new Error('The local workspace has no control port.');
  }
  const result = await docker(['exec', name, 'bash', '-c', command], {
    timeoutMs: 20000,
  });
  if (result.exitCode) {
    throw new Error('Could not start the workspace controller.');
  }
  return { origin: 'http://127.0.0.1:' + port, headers };
}

export function forgetController(name: string) {
  connections.forget(name);
  forgetToolbox(name);
}

export function workspaceController(name: string) {
  return connections.get(name, () => connect(name));
}

export async function workspaceRequest(
  name: string,
  path: string,
  body: unknown,
  signal?: AbortSignal,
) {
  const { origin, headers } = await workspaceController(name);
  try {
    const result = await fetch(origin + '/' + path, {
      method: 'POST',
      headers: { ...headers, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      redirect: 'error',
      cache: 'no-store',
      signal,
    });
    if (result.status === 404 || result.status === 409) {
      return result;
    }
    if (!result.ok) {
      throw new Error();
    }
    return result;
  } catch {
    signal?.throwIfAborted();
    forgetController(name);
    throw new Error('Lost connection to the workspace.');
  }
}

export async function workspaceJson<T>(
  name: string,
  path: string,
  body: unknown,
  signal?: AbortSignal,
): Promise<T> {
  // Listing shells or reading browser state must not launch the controller.
  if (path === 'status' || path === 'terminals') {
    const { exitCode, stdout } = await exec(
      { name, workspace: '/', remote: usesDaytona },
      `curl -fsS --max-time 2 -H 'x-origin-control: ${controlKey(name)}' -d '{}' http://127.0.0.1:${CONTROL_PORT}/${path}`,
      { timeoutMs: 3000, signal },
    );
    if (exitCode === 7) {
      return (path === 'status' ? null : []) as T;
    }
    if (exitCode !== 0) {
      throw new Error('Could not read workspace status.');
    }
    return JSON.parse(stdout);
  }
  const response = await workspaceRequest(name, path, body, signal);
  if (!response.ok) {
    throw new Error(
      response.status === 404
        ? 'Workspace resource not found'
        : (await response.text()).slice(0, 4000),
    );
  }
  return response.json();
}
