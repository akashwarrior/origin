import { createHmac } from 'node:crypto';
import { NextRequest } from 'next/server';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { POST as deliver } from '@/app/api/webhooks/github/route';
import { GET as checks } from '@/app/api/github/pulls/[owner]/[repo]/[number]/checks/route';
import { POST as read } from '@/app/api/projects/[id]/read/route';
import { splitReply, type ChatPart } from '@/lib/project-chat/activity';
import { withSessionLink } from '@/lib/sessions/pr-body';
import { existingSessionPull } from './repositories.server';

const mocks = vi.hoisted(() => ({
  open: vi.fn(),
  latest: vi.fn(),
  update: vi.fn(),
  read: vi.fn(),
  github: vi.fn(),
  graphql: vi.fn(),
}));
vi.mock('server-only', () => ({}));
vi.mock('@/lib/auth', () => ({
  auth: { api: { getSession: async () => ({ user: { id: 'user' } }) } },
}));
vi.mock('./app.server', () => ({
  appSlug: async () => 'origin',
  userToken: async () => 'user-token',
}));
vi.mock('./client.server', () => ({
  github: mocks.github,
  githubGraphql: mocks.graphql,
}));
vi.mock('@/lib/prisma', () => {
  const db = {
    project: {
      findFirst: async ({ where }: { where: { id: string } }) =>
        where.id === 'mine' ? { id: 'mine' } : null,
      update: mocks.update,
      updateMany: mocks.read,
    },
    chatRun: { findFirst: mocks.latest },
    $queryRaw: mocks.open,
    $transaction: (fn: (tx: unknown) => unknown) => fn(db),
  };
  return { default: db };
});

const link = withSessionLink('Fix', 'mine', 'https://origin.test');
const marker = (runId: string) => ({ type: 'data-activity', data: { runId } });
const publish = (number: number) => ({
  type: 'tool-openPullRequest',
  state: 'output-available',
  input: { title: 'Fix' },
  output: {
    status: 'updated',
    state: 'OPEN',
    number,
    url: `https://github.com/acme/web/pull/${number}`,
  },
});
beforeEach(() => {
  vi.stubEnv('BETTER_AUTH_URL', 'https://origin.test');
  vi.stubEnv('GITHUB_WEBHOOK_SECRET', 'secret');
  const parts = [
    marker('old'),
    publish(1),
    marker('latest'),
    publish(2),
    publish(3),
  ];
  mocks.open.mockResolvedValue([{ id: 'mine' }]);
  mocks.latest.mockResolvedValue({
    id: 'latest',
    responseMessage: { parts: splitReply(parts as ChatPart[]).summary },
  });
});
afterEach(() => {
  vi.resetAllMocks();
  vi.unstubAllEnvs();
});

function send(
  number: number,
  options: {
    secret?: string;
    body?: string;
    repo?: string;
    merged?: boolean;
    event?: string;
  } = {},
) {
  const body = JSON.stringify({
    action: 'closed',
    repository: { full_name: options.repo ?? 'acme/web' },
    pull_request: {
      body: options.body ?? link,
      number,
      merged: options.merged ?? true,
    },
  });
  const signature = createHmac('sha256', options.secret ?? 'secret')
    .update(body)
    .digest('hex');
  return deliver(
    new NextRequest('https://origin.test/api/webhooks/github', {
      method: 'POST',
      body,
      headers: {
        'x-hub-signature-256': 'sha256=' + signature,
        'x-github-event': options.event ?? 'pull_request',
      },
    }),
    {},
  );
}

it('applies signed merges only to the latest publication of the last main turn', async () => {
  expect((await send(3, { secret: 'wrong' })).status).toBe(401);
  await send(3, { event: 'push' });
  await send(3, { body: link.replace('origin.test', 'other.test') });
  await send(3, { merged: false });
  expect(mocks.open).not.toHaveBeenCalled();
  mocks.open.mockResolvedValueOnce([]);
  await send(3);
  expect(mocks.latest).not.toHaveBeenCalled();
  await send(1);
  await send(2);
  await send(3, { repo: 'other/web' });
  expect(mocks.update).not.toHaveBeenCalled();
  expect((await send(3)).status).toBe(204);
  expect(mocks.update).toHaveBeenCalledExactlyOnceWith({
    where: { id: 'mine' },
    data: { status: 'PR_MERGED' },
  });
});

it("checks exact head branches and refuses to overwrite another session's PR", async () => {
  const pr = {
    user: { login: 'origin[bot]' },
    head: { ref: 'agent/a+b', sha: 'abc', repo: { full_name: 'acme/web' } },
    base: { ref: 'release' },
    number: 9,
    body: link,
  };
  mocks.github
    .mockResolvedValueOnce({ data: [pr] })
    .mockResolvedValueOnce({ data: [pr] })
    .mockResolvedValueOnce({ data: [{ ...pr, user: { login: 'other' } }] })
    .mockResolvedValueOnce({ data: [] });
  const lookup = (id: string) =>
    existingSessionPull('token', 'acme/web', 'agent/a+b', id);
  await expect(lookup('mine')).resolves.toMatchObject({
    number: 9,
    base: 'release',
    head: 'abc',
  });
  expect(mocks.github.mock.calls[0][1]).toContain('head=acme%3Aagent%2Fa%2Bb');
  await expect(lookup('other')).rejects.toThrow('cannot be matched');
  await expect(lookup('mine')).rejects.toThrow('cannot be matched');
  await expect(lookup('other')).resolves.toBeNull();
});

it('loads checks on demand, including commit statuses without unsafe links', async () => {
  const contexts = {
    totalCount: 2,
    nodes: [
      {
        __typename: 'CheckRun',
        name: 'build',
        status: 'COMPLETED',
        conclusion: 'FAILURE',
        detailsUrl: 'https://ci.example/build',
      },
      {
        __typename: 'StatusContext',
        context: 'lint',
        state: 'PENDING',
        targetUrl: 'javascript:invalid',
      },
    ],
  };
  mocks.graphql.mockResolvedValue({
    repository: {
      pullRequest: {
        title: 'Fix',
        state: 'OPEN',
        isDraft: true,
        mergeable: 'CONFLICTING',
        headRefOid: 'abc',
        commits: {
          nodes: [
            { commit: { statusCheckRollup: { state: 'FAILURE', contexts } } },
          ],
        },
      },
    },
  });
  const response = await checks(
    new NextRequest('https://example.test/checks'),
    {
      params: Promise.resolve({ owner: 'acme', repo: 'web', number: '3' }),
    },
  );
  expect(await response.json()).toMatchObject({
    state: 'DRAFT',
    conflict: true,
    ci: 'FAILURE',
    checkCount: 2,
    checks: [
      { name: 'build', url: 'https://ci.example/build' },
      { name: 'lint', status: 'IN_PROGRESS', url: null },
    ],
  });
});

it('scopes read receipts to the owning session and exact finished run', async () => {
  const mark = (id: string) =>
    read(
      new NextRequest('https://example.test/read', {
        method: 'POST',
        body: JSON.stringify({ runId: 'r' }),
      }),
      { params: Promise.resolve({ id }) },
    );
  expect((await mark('other')).status).toBe(404);
  expect(mocks.read).not.toHaveBeenCalled();
  expect((await mark('mine')).status).toBe(204);
  expect(mocks.read).toHaveBeenCalledExactlyOnceWith({
    where: { id: 'mine', unreadRunId: 'r' },
    data: { unreadRunId: null },
  });
});
