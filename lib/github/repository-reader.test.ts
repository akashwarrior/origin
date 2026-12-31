import { symmetricEncrypt } from 'better-auth/crypto';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import {
  listInstallations,
  prepareRepositoryReader,
  publishingToken,
} from './app.server';

const request = vi.hoisted(() => vi.fn());
vi.mock('server-only', () => ({}));
const key = vi.hoisted(() => 'isolated-test-key-for-github-accounts');
vi.mock('@/lib/auth', () => ({
  auth: {
    $context: {
      secretConfig: key,
      options: { account: { encryptOAuthTokens: true } },
    },
  },
}));
vi.mock('@/lib/prisma', () => ({
  default: {
    account: {
      findFirst: async () => ({
        accessToken: await symmetricEncrypt({ key, data: 'server-user-token' }),
      }),
    },
  },
}));
vi.mock('./client.server', () => ({ github: request }));
vi.mock('node:crypto', async importOriginal => ({
  ...(await importOriginal<typeof import('node:crypto')>()),
  createSign: () => ({ update: () => ({ sign: () => 'test-signature' }) }),
}));

beforeEach(() => {
  vi.stubEnv('GITHUB_CLIENT_ID', 'test-app');
  vi.stubEnv('GITHUB_APP_PRIVATE_KEY', 'test-key');
});

afterEach(() => {
  request.mockReset();
  vi.unstubAllEnvs();
});

it("limits sandbox access to reading the selected repository's contents", async () => {
  request.mockImplementation(async (_token, path) => {
    if (path === '/repos/acme/app/installation') {
      return { data: { id: 7 } };
    }
    if (path === '/repos/acme/app') {
      return {
        data: { id: 42, full_name: 'Acme/app', permissions: { pull: true } },
      };
    }
    return { data: { token: 'scoped-reader' } };
  });
  const issueToken = await prepareRepositoryReader('owner', 'acme/app');
  expect(request).toHaveBeenCalledTimes(2);
  await expect(issueToken()).resolves.toBe('scoped-reader');
  expect(request).toHaveBeenCalledWith('server-user-token', '/repos/acme/app');
  const [jwt, endpoint, options] = request.mock.calls[2];
  expect(jwt).toMatch(/\.test-signature$/);
  expect(endpoint).toBe('/app/installations/7/access_tokens');
  expect(options.method).toBe('POST');
  expect(options.body).toEqual({
    repository_ids: [42],
    permissions: { contents: 'read' },
  });
});

it.each([
  { full_name: 'other/app', permissions: { pull: true } },
  { full_name: 'acme/app', permissions: { pull: false } },
  { full_name: 'acme/app' },
])(
  'stops before minting a token when access is not confirmed for %j',
  async data => {
    request.mockImplementation(async (_token, path) => ({
      data: path.endsWith('/installation') ? { id: 7 } : data,
    }));
    await expect(
      prepareRepositoryReader('owner', 'acme/app'),
    ).rejects.toMatchObject({ status: 403 });
    expect(
      request.mock.calls.some(([, , options]) => options?.method === 'POST'),
    ).toBe(false);
  },
);

it('includes installations on subsequent GitHub pages', async () => {
  request
    .mockResolvedValueOnce({
      data: { installations: [{ id: 1, account: { login: 'first' } }] },
      headers: new Headers({
        link: '<https://api.github.com/user/installations?page=2>; rel="next"',
      }),
    })
    .mockResolvedValueOnce({
      data: { installations: [{ id: 2, account: { login: 'second' } }] },
      headers: new Headers(),
    });
  const accounts = await listInstallations('owner');
  expect(accounts.map(account => account.accountLogin)).toEqual([
    'first',
    'second',
  ]);
  expect(request.mock.calls[1][1]).toContain('page=2');
});

it('shares a publishing token only within the requested repository', async () => {
  const expires_at = new Date(Date.now() + 3_600_000).toISOString();
  request.mockImplementation(async (_token, path, options) => {
    if (path.endsWith('/installation')) {
      return { data: { id: 7 } };
    }
    const { repositories, permissions } = options.body;
    expect(permissions).toEqual({ pull_requests: 'write' });
    return { data: { token: repositories.join(','), expires_at } };
  });
  const tokens = await Promise.all([
    publishingToken('acme/web'),
    publishingToken('Acme/web'),
    publishingToken('acme/api'),
  ]);
  expect(tokens).toEqual(['web', 'web', 'api']);
  expect(request).toHaveBeenCalledTimes(4);
});
