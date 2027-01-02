import { randomUUID } from 'node:crypto';
import path from 'node:path';

import type { BrowserHost } from '@/ai/environment';
import { shellQuote } from '@/lib/sessions/container';
import type {
  WorkspaceInputs,
  WorkspaceResult,
} from '@/lib/sessions/controller';
import type { EvalMachine } from './machine';

// The offline container has no published ports. Run the app's browser controller over loopback.
export async function startBrowser(machine: EvalMachine): Promise<BrowserHost> {
  const key = randomUUID();
  await machine.copyIn(path.resolve('lib/sessions/workspace'), '/tmp/browser');
  const curl = `curl -fsS --max-time 50 -H 'x-origin-control: ${key}' http://127.0.0.1:39001`;
  const started = await machine.sh(`
    cd /tmp/browser && ln -s "$NODE_PATH" node_modules
    ORIGIN_CONTROL=${key} setsid node server.ts 39001 eval --docker </dev/null >/tmp/browser.log 2>&1 &
    ${curl}/status -d '{}' --retry 4 --retry-connrefused`);
  if (started.exitCode) {
    throw new Error('Could not start the evaluation browser controller.');
  }

  async function call<K extends Exclude<keyof WorkspaceInputs, 'ready'>>(
    method: K,
    body: WorkspaceInputs[K],
  ): Promise<WorkspaceResult<K>> {
    const response = await machine.sh(
      `${curl}/${method} -d ${shellQuote(JSON.stringify(body))}`,
    );
    if (response.exitCode) {
      throw new Error(response.output);
    }
    return JSON.parse(response.output);
  }
  const url = 'http://127.0.0.1:4173';
  return {
    open: url => call('open', { url }),
    snapshot: () => call('snapshot', {}),
    console: () => call('console', {}),
    close: () => call('close', {}),
    screenshot: ({ url, fullPage } = {}) =>
      call('screenshot', { url, fullPage }),
    run: (script, { screenshot, fullPage } = {}) =>
      call('run', { script, options: { screenshot, fullPage } }),
    async ports() {
      const page = await call('status', {});
      return {
        ports: [{ port: 4173, url }],
        currentUrl: page?.url ?? '',
        title: page?.title ?? '',
      };
    },
    preview: ({ url: target }) => call('open', { url: target ?? url }),
  };
}
