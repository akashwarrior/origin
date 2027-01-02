import { beforeEach, expect, it, vi } from 'vitest';

import type { PullPublication } from '@/generated/prisma/client';
import { HttpError } from '@/lib/http.server';
import type { SessionMachine } from './machine.server';
import { publishSessionPull } from './publication.server';

const sha = 'a'.repeat(40);
const url = 'https://github.com/acme/app/pull/8';
const request = {
  repository: 'acme/app',
  branch: 'agent/fix',
  repoPath: '/workspace/app',
  title: 'Fix',
  body: 'Fix it',
  draft: false,
  signal: new AbortController().signal,
};
const grant = { runId: 'run', messageId: 'message', intent: 'DRAFT' as const };
const publish = () =>
  publishSessionPull('session', {} as SessionMachine, grant, request);
const fake = vi.hoisted(() => ({
  remote: null as string | null,
  pull: null as {
    head: string;
    number: number;
    url: string;
    state: string;
    base: string;
    title: string;
    body: string;
  } | null,
  attempt: null as PullPublication | null,
  allowed: true,
  beforePush: vi.fn(),
  beforeSubmit: vi.fn(),
  push: vi.fn(),
  write: vi.fn(),
  afterPush: vi.fn(),
}));
vi.mock('server-only', () => ({}));
vi.mock('@/lib/auth', () => ({ auth: {} }));
vi.mock('@/lib/prisma', () => ({
  default: {
    project: {
      findUniqueOrThrow: () => ({
        repository: 'acme/app',
        branch: 'main',
        userId: 'owner',
      }),
    },
    chatRun: {
      findFirst: ({
        where,
      }: {
        where: {
          id: string;
          stopRequestedAt: null;
          publishIntent: string;
          status: string;
          leaseExpiresAt: { gt: Date };
        };
      }) =>
        fake.allowed &&
        where.id === grant.runId &&
        where.stopRequestedAt === null &&
        where.publishIntent === 'DRAFT' &&
        where.status === 'RUNNING' &&
        where.leaseExpiresAt.gt
          ? { id: grant.runId }
          : null,
    },
    pullPublication: {
      findUnique: ({ where }: { where: { messageId: string } }) =>
        fake.attempt?.messageId === where.messageId
          ? { ...fake.attempt }
          : null,
      findFirst: () => fake.attempt,
      create: ({ data }: { data: PullPublication }) => {
        fake.attempt = { ...data, progress: 'PREPARED' };
        return { ...fake.attempt };
      },
      updateMany: ({
        where,
        data,
      }: {
        where: Pick<PullPublication, 'progress'>;
        data: Partial<PullPublication>;
      }) => {
        if (!fake.attempt || where.progress !== fake.attempt.progress) {
          return { count: 0 };
        }
        Object.assign(fake.attempt, data);
        return { count: 1 };
      },
      update: ({ data }: { data: Partial<PullPublication> }) => {
        Object.assign(fake.attempt!, data);
      },
    },
  },
}));
vi.mock('./container', () => ({
  exec: async () => ({ stdout: sha, exitCode: 0 }),
}));
vi.mock('./git.server', () => ({
  repositoryUrl: vi.fn(),
  remoteBranchHead: async () => {
    return fake.remote;
  },
  publishBranch: async (...args: unknown[]) => {
    fake.beforePush();
    await (args.at(-1) as () => Promise<void>)();
    fake.push();
    fake.remote = sha;
    fake.afterPush();
  },
}));
vi.mock('@/lib/github/repositories.server', () => ({
  requirePushAccess: async () => ({ token: 'local', defaultBranch: 'main' }),
  existingSessionPull: async () => fake.pull,
  publishPullRequest: async (
    _repo: string,
    input: { title: string; body: string },
    guard: () => Promise<void>,
  ) => {
    fake.beforeSubmit();
    await guard();
    return fake.write(input);
  },
}));

function accept(input: { title: string; body: string }) {
  fake.pull = {
    ...input,
    head: sha,
    number: 8,
    url,
    state: 'DRAFT',
    base: 'main',
  };
  return fake.pull;
}

beforeEach(() => {
  vi.resetAllMocks();
  fake.allowed = true;
  fake.remote = null;
  fake.pull = null;
  fake.attempt = null;
  fake.write.mockImplementation(accept);
});

it('honors cancellation while preparing the Git bundle', async () => {
  fake.beforePush.mockImplementation(() => {
    fake.allowed = false;
  });
  await expect(publish()).rejects.toThrow(/revoked/);
  expect(fake.push).not.toHaveBeenCalled();
  expect(fake.write).not.toHaveBeenCalled();
});
it.each([false, true])(
  'reports the branch if permission is revoked before the PR write (update %s)',
  async update => {
    if (update) {
      fake.remote = 'b'.repeat(40);
      fake.pull = { ...accept(request), head: fake.remote };
    }
    fake.beforeSubmit.mockImplementation(() => {
      fake.allowed = false;
    });
    await expect(publish()).rejects.toThrow(
      /Branch agent\/fix pushed.*revoked/,
    );
    expect(fake.push).toHaveBeenCalledOnce();
    expect(fake.write).not.toHaveBeenCalled();
    expect(fake.attempt?.progress).toBe('PUSHED');
  },
);
it('retries only a rejected PR request and reconciles a duplicate delivery', async () => {
  fake.write.mockRejectedValueOnce(new HttpError(403, 'denied'));
  await expect(publish()).rejects.toThrow(/Branch agent\/fix pushed/);
  expect(fake.attempt).toMatchObject({
    projectId: 'session',
    messageId: 'message',
    repository: 'acme/app',
    branch: 'agent/fix',
    base: 'main',
    head: sha,
    progress: 'PUSHED',
  });
  await expect(publish()).resolves.toMatchObject({ url, state: 'DRAFT' });
  await expect(publish()).resolves.toMatchObject({ url, status: 'opened' });
  expect(fake.push).toHaveBeenCalledOnce();
  expect(fake.write).toHaveBeenCalledTimes(2);
  expect(fake.write.mock.calls[1][0]).toMatchObject({ draft: true });
});
it('finds a created PR after a lost response without creating or patching it again', async () => {
  fake.write.mockImplementationOnce(input => {
    accept(input);
    throw new Error('lost response');
  });
  await expect(publish()).resolves.toMatchObject({ url, status: 'opened' });
  await expect(publish()).resolves.toMatchObject({ url, status: 'opened' });
  expect(fake.push).toHaveBeenCalledOnce();
  expect(fake.write).toHaveBeenCalledOnce();
});
it('refuses a moved branch after a partial publish', async () => {
  fake.write.mockRejectedValueOnce(new HttpError(403, 'denied'));
  await expect(publish()).rejects.toThrow(/pushed/);
  fake.remote = 'b'.repeat(40);
  await expect(publish()).rejects.toThrow(/conflict/);
  expect(fake.push).toHaveBeenCalledOnce();
  expect(fake.write).toHaveBeenCalledOnce();
});
it('never repeats an uncertain write while the PR cannot be confirmed', async () => {
  fake.write.mockRejectedValueOnce(new Error('timeout'));
  await expect(publish()).rejects.toThrow(/outcome unknown/);
  await expect(publish()).rejects.toThrow(/outcome unknown/);
  expect(fake.write).toHaveBeenCalledOnce();
  accept(request);
  await expect(publish()).resolves.toMatchObject({ url, status: 'opened' });
  expect(fake.write).toHaveBeenCalledOnce();
});

it('reconciles a push that succeeded before Git lost the response', async () => {
  fake.afterPush.mockImplementationOnce(() => {
    throw new Error('disconnected');
  });
  await expect(publish()).rejects.toThrow(/Push outcome unknown/);
  expect(fake.attempt?.progress).toBe('PUSHING');
  await expect(publish()).resolves.toMatchObject({ url });
  await expect(publish()).resolves.toMatchObject({ url });
  expect(fake.push).toHaveBeenCalledOnce();
  expect(fake.write).toHaveBeenCalledOnce();
});

it('allows a fresh explicit request to finish only the confirmed branch', async () => {
  fake.beforeSubmit.mockImplementationOnce(() => {
    fake.allowed = false;
  });
  await expect(publish()).rejects.toThrow(/revoked/);
  fake.allowed = true;
  await expect(
    publishSessionPull(
      'session',
      {} as SessionMachine,
      { ...grant, messageId: 'next' },
      request,
    ),
  ).resolves.toMatchObject({ url, status: 'opened' });
  expect(fake.push).toHaveBeenCalledOnce();
  expect(fake.write).toHaveBeenCalledOnce();
});
