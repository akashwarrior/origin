import { spawnSync } from 'node:child_process';
import { exec } from './container';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import {
  createDaytona,
  daytonaPrices,
  daytonaPreview,
  activeDaytona,
  ensureDesktop,
  forgetDaytona,
  findSandbox,
  setRepositorySecret,
  signedAccessUrl,
  startDaytona,
} from './daytona';
const provider = vi.hoisted(() => ({
  create: vi.fn(),
  findByName: vi.fn(),
  get: vi.fn(),
  secrets: { set: vi.fn() },
}));
vi.mock('@daytona/sdk', () => ({
  Daytona: class {
    v2 = provider;
  },
}));
const api = vi.fn<typeof fetch>();
const redis = {
  get: vi.fn(async (): Promise<string | null> => null),
  set: vi.fn(async () => 'OK'),
};
const name = 'agent-session-test';
const sandbox = {
  name,
  id: 'sandbox-id',
  persistent: true,
  state: 'started',
  labels: { origin: name },
};
const box = {
  sandbox_id: '123e4567-e89b-42d3-a456-426614174000',
  region: 'us-east-ash-1',
};
const boxId = 'sbx_3FfGK34vz4LH5KPfMqZLZM-us-east-ash-1';
const json = (value: unknown) => Response.json(value);
beforeEach(() => {
  vi.stubEnv('DAYTONA_API_KEY', 'test-key');
  vi.stubGlobal('fetch', api);
});
afterEach(() => {
  forgetDaytona(name);
  vi.resetAllMocks();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

it('shares a cumulative bill across callers and refreshes it on expiry and UTC month rollover', async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-12-31T23:58:50Z'));
  const december = new Date('2026-12-01T00:00:00Z');
  const bill = (totalPrice: number) =>
    json({ items: [{ ...box, list_cents: { total: totalPrice * 100 } }] });
  api
    .mockResolvedValueOnce(bill(1))
    .mockResolvedValueOnce(bill(2))
    .mockResolvedValueOnce(json({ items: [] }));
  const read = () => daytonaPrices('org', december, redis);
  const bills = await Promise.all([read(), read()]);
  expect(bills.map(prices => prices.get(boxId))).toEqual([1, 1]);
  expect(api).toHaveBeenCalledTimes(1);
  const url = new URL(String(api.mock.calls[0][0]));
  expect(url.origin + url.pathname).toBe(
    'https://analytics.api.daytona.com/usage/spending/sandboxes',
  );
  expect(url.searchParams.get('from')).toBe(december.toISOString());
  expect(url.searchParams.get('to')).toBe(new Date().toISOString());
  vi.setSystemTime(Date.now() + 61_000);
  expect((await read()).get(boxId)).toBe(2);
  vi.setSystemTime(Date.now() + 10_000);
  expect(
    (await daytonaPrices('org', new Date('2027-01-01T00:00:00Z'), redis)).size,
  ).toBe(0);
});

it('uses the shared bill on a cold worker without calling Daytona analytics', async () => {
  redis.get.mockResolvedValueOnce(JSON.stringify([[boxId, 8]]));
  const prices = await daytonaPrices(
    'shared',
    new Date('2026-12-01T00:00:00Z'),
    redis,
  );
  expect(prices.get(boxId)).toBe(8);
  expect(api).not.toHaveBeenCalled();
});

it('rejects an invalid bill and lets the next request retry immediately', async () => {
  const since = new Date('2026-12-01T00:00:00Z');
  api
    .mockResolvedValueOnce(json({ items: [{ ...box }] }))
    .mockResolvedValueOnce(json({ items: [] }));
  await expect(daytonaPrices('retry', since, redis)).rejects.toThrow();
  await expect(daytonaPrices('retry', since, redis)).resolves.toEqual(
    new Map(),
  );
});

it('counts every page of sandbox costs and converts fractional cents to dollars', async () => {
  api
    .mockResolvedValueOnce(
      json({
        items: [{ ...box, list_cents: { total: 100 } }],
        next_cursor: 'next',
      }),
    )
    .mockResolvedValueOnce(
      json({
        items: [
          {
            ...box,
            sandbox_id: '123e4567-e89b-42d3-a456-426614174001',
            list_cents: { total: 1.5 },
          },
        ],
      }),
    );
  expect(await daytonaPrices('paged', new Date(0), redis)).toEqual(
    new Map([
      [boxId, 1],
      ['sbx_3FfGK34vz4LH5KPfMqZLZN-us-east-ash-1', 0.015],
    ]),
  );
  expect(new URL(String(api.mock.calls[1][0])).searchParams.get('cursor')).toBe(
    'next',
  );
});

it('rejects temporary, unrelated and ambiguous machines', async () => {
  provider.findByName
    .mockResolvedValueOnce([{ ...sandbox, persistent: false }])
    .mockResolvedValueOnce([{ ...sandbox, labels: {} }])
    .mockResolvedValueOnce([sandbox, { ...sandbox, id: 'other' }]);
  await expect(findSandbox(name)).rejects.toThrow('temporary');
  await expect(findSandbox(name)).rejects.toThrow('unrelated');
  await expect(findSandbox(name)).rejects.toThrow('Multiple');
});

it('waits for startup when the label read lags the started event', async () => {
  provider.create.mockResolvedValueOnce({
    ...sandbox,
    labels: undefined as typeof sandbox.labels | undefined,
    async refreshData() {
      this.labels = sandbox.labels;
      this.state = 'creating';
    },
    async wait() {
      this.state = 'started';
      return this;
    },
  });
  const signal = AbortSignal.timeout(1000);
  const handle = await createDaytona(name, { cpus: 2, memoryGb: 4 }, signal);
  await startDaytona(handle, signal);
  expect(await activeDaytona(name, handle)).toBe(handle);
});

it('keeps credentials out of workspace errors', async () => {
  provider.secrets.set.mockRejectedValueOnce(new Error('reader-token'));
  await expect(setRepositorySecret(name, 'reader-token')).rejects.toThrow(
    /^Could not configure read-only GitHub access in Daytona\.$/,
  );
});

it('keeps binary Git output separate from bounded diagnostics', async () => {
  const run = vi
    .fn()
    .mockImplementationOnce(({ argv }, { cwd, env }) => {
      const proc = spawnSync(argv[0], argv.slice(1), {
        cwd,
        env: { ...process.env, ...env },
        encoding: 'utf8',
      });
      return {
        exitCode: proc.status,
        stdout: proc.stdout,
        stderr: proc.stderr,
      };
    })
    .mockResolvedValueOnce({
      reason: 'timed_out',
      stdout: 'partial',
      stderr: '',
    });
  provider.findByName.mockResolvedValueOnce([{ ...sandbox, process: { run } }]);
  const machine = {
    name,
    workspace: '/tmp',
    kind: 'daytona' as const,
    sandbox: await activeDaytona(name),
  };
  const result = await exec(
    machine,
    `printf '%s\\0' "$FILE"; printf 'warning' >&2; exit 42`,
    {
      env: { FILE: "a'b" },
      outputLimit: 4,
    },
  );
  expect(result).toEqual({
    stdout: "a'b\0",
    stderr: 'ning',
    exitCode: 42,
    truncated: true,
    timedOut: false,
  });
  expect(await exec(machine, 'sleep 5', { timeoutMs: 1000 })).toMatchObject({
    exitCode: 124,
    timedOut: true,
    stdout: 'partial',
  });
});

it('refreshes signed previews before expiry and separates ports', async () => {
  vi.useFakeTimers();
  const signedPreviewLink = vi.fn(async (port: number) => ({
    url: 'https://preview-' + port + '.example.test',
  }));
  provider.get.mockResolvedValue({ ...sandbox, ports: { signedPreviewLink } });
  const preview = () => daytonaPreview(sandbox.id, 3000);
  await Promise.all([preview(), preview(), daytonaPreview(sandbox.id, 4000)]);
  expect(signedPreviewLink).toHaveBeenCalledTimes(2);
  vi.advanceTimersByTime(241000);
  await preview();
  expect(signedPreviewLink).toHaveBeenCalledTimes(3);
});

it('gives the browser only a signed process attachment', async () => {
  api
    .mockResolvedValueOnce(
      json({ toolbox_proxy_url: 'https://proxy.daytona.app/toolbox' }),
    )
    .mockResolvedValueOnce(json({ signature: 'short-lived', expires: 100 }));
  const url = new URL(
    await signedAccessUrl('box', {
      operation: 'process_attach',
      processId: 'p_123',
    }),
  );
  expect(url.origin + url.pathname).toBe(
    'wss://proxy.daytona.app/toolbox/box/processes/p_123/attach',
  );
  expect(url.searchParams.get('signature')).toBe('short-lived');
  expect(url.href).not.toContain('test-key');
  expect(JSON.parse(String(api.mock.calls[1][1]?.body))).toEqual({
    operation: 'process_attach',
  });
});

it('signs desktop access on the VNC endpoint without process attachment parameters', async () => {
  api
    .mockResolvedValueOnce(
      json({ toolbox_proxy_url: 'https://proxy.daytona.app/toolbox' }),
    )
    .mockResolvedValueOnce(json({ signature: 'desktop-token', expires: 100 }));
  const url = await signedAccessUrl('box', { operation: 'desktop' });
  expect(url).toBe(
    'wss://proxy.daytona.app/vnc/box?signature=desktop-token&expires=100',
  );
  expect(JSON.parse(String(api.mock.calls[1][1]?.body))).toEqual({
    operation: 'desktop',
  });
});

it('keeps the desktop running across ordinary sandbox refreshes and restarts it after sleep', async () => {
  const start = vi.fn();
  const running = { ...sandbox, computerUse: { start } };
  provider.findByName.mockResolvedValue([running]);
  const current = await activeDaytona(name);
  await ensureDesktop(name, current);
  await activeDaytona(name, current);
  await ensureDesktop(name, current);
  expect(start).toHaveBeenCalledOnce();
  forgetDaytona(name);
  await ensureDesktop(name, current);
  expect(start).toHaveBeenCalledTimes(2);
});
