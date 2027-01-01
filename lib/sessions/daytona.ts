import { setTimeout as delay } from 'node:timers/promises';
import { Daytona } from '@daytona/sdk';
import {
  DaytonaError,
  NotFoundError,
  PayloadTooLargeError,
  type Sandbox,
} from '@daytona/sdk/v2';
import bs58 from 'bs58';
import { z } from 'zod';
import type { MachineSize } from './machines.ts';
import {
  IDLE_SLEEP_MS,
  waitWithSignal,
  workspaceCache,
} from './machine-runtime.ts';

export class SandboxCreationError extends Error {}

function apiKey() {
  const key = process.env.DAYTONA_API_KEY?.trim();
  if (!key) {
    throw new Error('DAYTONA_API_KEY is required for Daytona machines.');
  }
  return key;
}

let client: Daytona | undefined;
function daytona() {
  client ??= new Daytona({ apiKey: apiKey() });
  return client.v2;
}

const account = workspaceCache<{ organizationId: string; projectId: string }>(
  300_000,
);
export function daytonaAccount() {
  return account.get('account', async () => {
    const { context, projectId } = await daytona().currentApiKey();
    return { organizationId: context.orgId, projectId };
  });
}

// The SDK does not expose per-sandbox spending or signed process attachments.
async function request(url: string, body?: object) {
  const response = await fetch(url, {
    headers: {
      Authorization: 'Bearer ' + apiKey(),
      'Content-Type': 'application/json',
    },
    method: body ? 'POST' : 'GET',
    body: body && JSON.stringify(body),
    redirect: 'error',
    cache: 'no-store',
    signal: AbortSignal.timeout(10_000),
  });
  if (!response.ok) {
    throw new Error(`Daytona request failed (${response.status}).`);
  }
  return response.json() as Promise<unknown>;
}

const billPage = z.object({
  items: z.array(
    z.object({
      sandbox_id: z.guid(),
      region: z.string().min(1),
      list_cents: z.object({ total: z.number().nonnegative() }),
    }),
  ),
  next_cursor: z.string().nullish(),
});
const charges = z.array(z.tuple([z.string(), z.number().nonnegative()]));
const prices = workspaceCache<Map<string, number>>(60_000);

export function daytonaPrices(
  organizationId: string,
  since: Date,
  redis: {
    get(key: string): Promise<string | null>;
    set(key: string, value: string, options: { EX: number }): Promise<unknown>;
  },
) {
  const from = since.toISOString();
  const key = `origin:daytona:v2:prices:${organizationId}:${from}:${Math.floor(Date.now() / 60_000)}`;
  return prices.get(key, async () => {
    const cached = await redis.get(key).catch(() => null);
    if (cached) {
      return new Map(charges.parse(JSON.parse(cached)));
    }
    const params = new URLSearchParams({
      from,
      to: new Date().toISOString(),
      limit: '100',
    });
    const bill = new Map<string, number>();
    for (;;) {
      const page = billPage.parse(
        await request(
          'https://analytics.api.daytona.com/usage/spending/sandboxes?' +
            params,
        ),
      );
      for (const row of page.items) {
        // Analytics splits the SDK's sbx_<base58 UUID>-<region> identifier into two fields.
        const uuid = Buffer.from(row.sandbox_id.replaceAll('-', ''), 'hex');
        bill.set(
          `sbx_${bs58.encode(uuid)}-${row.region}`,
          row.list_cents.total / 100,
        );
      }
      if (!page.next_cursor) {
        break;
      }
      params.set('cursor', page.next_cursor);
    }
    await redis
      .set(key, JSON.stringify([...bill]), { EX: 60 })
      .catch(() => undefined);
    return bill;
  });
}

function verifySandbox(name: string, sandbox: Sandbox) {
  if (
    sandbox.name !== name ||
    sandbox.labels?.origin !== name ||
    !sandbox.persistent
  ) {
    throw new Error(
      'Refusing to use an unrelated or temporary Daytona sandbox.',
    );
  }
  return sandbox;
}

export async function findSandbox(name: string, id?: string | null) {
  if (id) {
    try {
      const sandbox = await daytona().get(id);
      return sandbox.state === 'destroyed'
        ? null
        : verifySandbox(name, sandbox);
    } catch (error) {
      if (error instanceof NotFoundError) {
        return null;
      }
      throw error;
    }
  }
  const matches = await daytona().findByName(name);
  if (matches.length > 1) {
    throw new Error('Multiple Daytona workspaces match this session.');
  }
  return matches.length ? verifySandbox(name, matches[0]) : null;
}

export function sandboxState(state: Sandbox['state'] | undefined) {
  switch (state) {
    case undefined:
    case 'destroyed':
      return 'MISSING';
    case 'started':
      return 'RUNNING';
    case 'stopped':
    case 'paused':
      return 'SLEEPING';
    case 'stopping':
    case 'pausing':
    case 'destroying':
      return 'STOPPING';
    case 'error':
      return 'FAILED';
    case 'starting':
    case 'creating':
    case 'queued':
      return 'BOOTING';
    case 'unknown':
      return null;
  }
}

export async function setRepositorySecret(name: string, value: string) {
  try {
    await daytona().secrets.set(name, value, {
      allowedDomains: ['github.com'],
      description: 'Origin repository reader',
    });
  } catch {
    throw new Error('Could not configure read-only GitHub access in Daytona.');
  }
}

// Binding is asynchronous. Checkout must run in a new process after the revision applies.
export async function attachRepositorySecret(
  sandbox: Sandbox,
  name: string,
  signal: AbortSignal,
) {
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(20_000)]);
  let state = await waitWithSignal(sandbox.getSecrets(), deadline);
  if (state.secrets.length === 0) {
    state = await waitWithSignal(
      sandbox.replaceSecrets([{ name, env: 'GH_TOKEN' }], {
        ifMatch: state.etag,
      }),
      deadline,
    );
  }
  while (state.status === 'pending') {
    await delay(100, undefined, { signal: deadline });
    state = await waitWithSignal(sandbox.getSecrets(), deadline);
  }
  const [binding] = state.bindings;
  if (
    state.status !== 'applied' ||
    state.bindings.length !== 1 ||
    binding.name !== name ||
    binding.env !== 'GH_TOKEN'
  ) {
    throw new Error("Daytona did not apply the workspace's GitHub secret.");
  }
}

export async function createDaytona(
  name: string,
  { cpus, memoryGb }: MachineSize,
  signal: AbortSignal,
  replaces?: string,
) {
  signal.throwIfAborted();
  // Daytona sizes Linux in cores, each exposing two vCPUs.
  const cores = cpus / 2;
  const memoryMib = memoryGb * 1024;
  try {
    return await waitWithSignal(
      daytona().create({
        name,
        region: 'eu',
        persistent: true,
        labels: { origin: name, ...(replaces && { replaces }) },
        resources: {
          cpu: cores,
          cpuMax: cores,
          memoryMib,
          memoryMaxMib: memoryMib,
        },
        lifecyclePolicy: {
          // The default lifetime pauses even a busy machine after five minutes.
          timeoutSeconds: 86_400,
          onTimeout: 'stop',
          idleExpirySeconds: Math.max(60, Math.ceil(IDLE_SLEEP_MS / 1000)),
          onIdleTimeout: 'stop',
          wakeOnRequest: false,
        },
        // Let the create response report a fast boot and retry brief capacity refusals.
        waitSeconds: 3,
        createTimeoutSeconds: 180,
      }),
      signal,
    );
  } catch (error) {
    signal.throwIfAborted();
    const code = error instanceof DaytonaError ? ` (${error.code})` : '';
    throw new SandboxCreationError(
      `Daytona could not create the workspace${code}. Check the Daytona audit log.`,
    );
  }
}

export async function startDaytona(sandbox: Sandbox, signal: AbortSignal) {
  signal.throwIfAborted();
  const options = { timeoutSeconds: 180 };
  if (sandbox.state === 'stopped') {
    await waitWithSignal(sandbox.start(options), signal);
  } else if (sandbox.state === 'paused') {
    await waitWithSignal(sandbox.resume(options), signal);
  }
  // The label read can lag the started event and overwrite the handle's state.
  if (!sandbox.labels) {
    await waitWithSignal(sandbox.refreshData(), signal);
  }
  if (sandbox.state !== 'started') {
    await waitWithSignal(
      sandbox.wait({ ...options, until: 'started' }),
      signal,
    );
  }
}

export async function deleteDaytona(name: string) {
  const sandbox = await findSandbox(name);
  await sandbox?.delete();
  try {
    await daytona().secrets.delete(name);
  } catch (error) {
    if (!(error instanceof NotFoundError)) {
      throw error;
    }
  }
}

const toolboxes = workspaceCache<Toolbox>(240_000);
const desktops = workspaceCache<void>(240_000);

export function forgetToolbox(name: string) {
  toolboxes.forget(name);
  desktops.forget(name);
}

export async function ensureDesktop(name: string) {
  const { sandbox } = await daytonaToolbox(name);
  await desktops.get(name, async () => {
    await sandbox.computerUse.start();
  });
  return sandbox.id;
}

export async function daytonaToolbox(name: string, ready?: Sandbox) {
  if (ready) {
    verifySandbox(name, ready);
    toolboxes.forget(name);
  }
  return toolboxes.get(name, async () => {
    const sandbox = ready ?? (await findSandbox(name));
    if (sandbox?.state !== 'started') {
      throw new Error('The Daytona machine is not running.');
    }
    return new Toolbox(sandbox);
  });
}

class Toolbox {
  constructor(readonly sandbox: Sandbox) {}

  execute(
    command: string,
    seconds: number,
    signal?: AbortSignal,
    cwd = '/',
    env?: Record<string, string>,
  ) {
    return this.sandbox.process.run(
      { argv: ['bash', '-c', command] },
      {
        cwd,
        env,
        signal,
        executionTimeoutSeconds: seconds,
        timeoutSeconds: seconds + 5,
      },
    );
  }

  async withTempFile<T>(work: (path: string) => Promise<T>) {
    const file = '/tmp/origin-' + crypto.randomUUID();
    try {
      return await work(file);
    } finally {
      await this.sandbox.fs.remove(file).catch(() => undefined);
    }
  }

  async downloadStream(path: string, signal?: AbortSignal) {
    const url = await this.sandbox.fs.presignedDownloadUrl(path, {
      expiresInSeconds: 60,
    });
    const response = await fetch(url, {
      signal,
      redirect: 'error',
      cache: 'no-store',
    });
    if (!response.ok || !response.body) {
      throw new Error('Daytona returned no file.');
    }
    return response.body;
  }

  async download(path: string, limit: number, signal?: AbortSignal) {
    signal?.throwIfAborted();
    try {
      const data = await waitWithSignal(
        this.sandbox.fs.readBytes(path, { maxResponseBytes: limit }),
        signal,
      );
      return Buffer.from(data);
    } catch (error) {
      if (error instanceof PayloadTooLargeError) {
        return null;
      }
      throw error;
    }
  }

  upload(path: string, bytes: Uint8Array, signal?: AbortSignal) {
    signal?.throwIfAborted();
    return waitWithSignal(this.sandbox.fs.writeBytes(path, bytes), signal);
  }
}

export async function signedPort(sandbox: Sandbox, port: number) {
  const link = await sandbox.ports.signedPreviewLink(port, {
    expiresInSeconds: 300,
  });
  const url = new URL(link.url);
  if (url.protocol !== 'https:' || url.href !== url.origin + '/') {
    throw new Error('Invalid Daytona preview URL.');
  }
  return url.origin;
}

const previews = workspaceCache<URL>(240_000);

export function daytonaPreview(sandboxId: string, port: number) {
  return previews.get(
    sandboxId + ':' + port,
    async () => new URL(await signedPort(await daytona().get(sandboxId), port)),
  );
}

const ticket = z.object({
  signature: z.string().min(1),
  expires: z.number().int(),
});
const proxy = z.object({ toolbox_proxy_url: z.url() });

export async function signedAccessUrl(
  sandboxId: string,
  target:
    | { operation: 'desktop' }
    | { operation: 'process_attach'; processId: string },
) {
  const base =
    'https://api.daytona.com/sandboxes/' + encodeURIComponent(sandboxId);
  const [sandbox, access] = await Promise.all([
    request(base).then(proxy.parse),
    request(base + '/access/sign', { operation: target.operation }).then(
      ticket.parse,
    ),
  ]);
  const url = new URL(sandbox.toolbox_proxy_url);
  if (url.protocol !== 'https:' || url.username || url.password) {
    throw new Error('Invalid Daytona toolbox URL.');
  }
  url.protocol = 'wss:';
  const id = encodeURIComponent(sandboxId);
  url.pathname =
    target.operation === 'desktop'
      ? '/vnc/' + id
      : url.pathname +
        '/' +
        id +
        '/processes/' +
        encodeURIComponent(target.processId) +
        '/attach';
  url.search = new URLSearchParams({
    signature: access.signature,
    expires: String(access.expires),
    ...(target.operation === 'process_attach' && { cursor: '' }),
  }).toString();
  return url.href;
}
