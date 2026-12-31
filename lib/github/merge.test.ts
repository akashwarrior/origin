import { NextRequest } from 'next/server';
import { afterEach, expect, it, vi } from 'vitest';

import { POST } from '@/app/api/github/pulls/[owner]/[repo]/[number]/merge/route';

vi.mock('server-only', () => ({}));
vi.mock('@/lib/auth', () => ({
  auth: { api: { getSession: async () => ({ user: { id: 'user' } }) } },
}));
vi.mock('./app.server', () => ({ userToken: async () => 'test-token' }));
afterEach(() => vi.unstubAllGlobals());

const merge = (sha?: string) =>
  POST(
    new NextRequest('https://example.test/merge', {
      method: 'POST',
      body: JSON.stringify({ method: 'merge', sha }),
    }),
    { params: Promise.resolve({ owner: 'acme', repo: 'web', number: '42' }) },
  );

it("requires the reviewed commit and preserves GitHub's stale head conflict", async () => {
  const fetch = vi
    .fn()
    .mockResolvedValue(
      Response.json({ message: 'Head changed' }, { status: 409 }),
    );
  vi.stubGlobal('fetch', fetch);
  expect((await merge()).status).toBe(400);
  expect(fetch).not.toHaveBeenCalled();
  const sha = 'a'.repeat(40);
  const response = await merge(sha);
  expect(response.status).toBe(409);
  expect(await response.text()).toContain('Review the latest commit');
  expect(fetch).toHaveBeenCalledWith(
    'https://api.github.com/repos/acme/web/pulls/42/merge',
    expect.objectContaining({
      method: 'PUT',
      body: JSON.stringify({ merge_method: 'merge', sha }),
    }),
  );
});

it('includes subsequent pages of viewed files, threads and inline replies', async () => {
  const pageInfo = { hasNextPage: false, endCursor: 'done' };
  const more = (endCursor: string) => ({
    nodes: [],
    pageInfo: { hasNextPage: true, endCursor },
  });
  const empty = { nodes: [], pageInfo: { hasPreviousPage: false } };
  const pages = {
    checks: {
      nodes: [
        { __typename: 'StatusContext', state: 'FAILURE', context: 'lint' },
      ],
      pageInfo,
    },
    files: {
      nodes: [{ path: 'extra.ts', viewerViewedState: 'VIEWED' }],
      pageInfo,
    },
    threads: {
      nodes: [
        {
          id: 'thread',
          line: null,
          path: 'extra.ts',
          viewerCanReply: false,
          viewerCanUnresolve: true,
          comments: more('comments'),
        },
      ],
      pageInfo,
    },
    comments: {
      nodes: [{ fullDatabaseId: 'reply', body: 'Review this.' }],
      pageInfo,
    },
  };
  const fetch = vi.fn(async (_url: string, init: RequestInit) => {
    const { variables } = JSON.parse(String(init.body));
    const page = pages[variables.after as keyof typeof pages];
    return Response.json({
      data: page
        ? { node: { page } }
        : {
            repository: {
              pullRequest: {
                id: 'pr',
                latestReviews: empty,
                reviewRequests: empty,
                commits: empty,
                comments: empty,
                reviews: empty,
                pending: {
                  nodes: [
                    {
                      viewerDidAuthor: true,
                      id: 'review',
                      comments: { totalCount: 3 },
                    },
                  ],
                },
                head: {
                  nodes: [
                    {
                      commit: {
                        statusCheckRollup: {
                          id: 'ci',
                          contexts: more('checks'),
                        },
                      },
                    },
                  ],
                },
                files: more('files'),
                reviewThreads: more('threads'),
              },
            },
          },
    });
  });
  vi.stubGlobal('fetch', fetch);
  const { getPullRequestActivity } =
    await import('./pull-request-review.server');
  const activity = await getPullRequestActivity('user', {
    owner: 'acme',
    repo: 'web',
    number: 42,
  });
  expect(activity.viewedFiles).toEqual(['extra.ts']);
  expect(activity.threads[0].comments[0].body).toBe('Review this.');
  expect(activity.threads[0]).toMatchObject({
    line: null,
    viewerCanReply: false,
    viewerCanUnresolve: true,
  });
  expect(activity.checks[0]).toMatchObject({
    conclusion: 'FAILURE',
    name: 'lint',
  });
  expect(activity.pendingReview).toEqual({
    pendingId: 'review',
    commentCount: 3,
  });
  expect(fetch).toHaveBeenCalledTimes(5);
});

const ref = { owner: 'acme', repo: 'web', number: 42 };
const revision = { base: 'a'.repeat(40), head: 'b'.repeat(40) };

it('rejects mutable file pages after a base or head change and preserves special filenames', async () => {
  const { getPullRequestFiles } = await import('./pull-request-review.server');
  const filePage = [
    { filename: '__proto__', patch: '@@ -1 +1 @@\\n-old\\n+new' },
  ];
  const pull = { baseRefOid: revision.base, headRefOid: revision.head };
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string) =>
      url.endsWith('/graphql')
        ? Response.json({ data: { repository: { pullRequest: pull } } })
        : Response.json(filePage),
    ),
  );
  const page = await getPullRequestFiles('user', ref, revision);
  expect(JSON.parse(JSON.stringify(page.patches))['__proto__']).toBe(
    filePage[0].patch,
  );
  for (const key of ['base', 'head']) {
    await expect(
      getPullRequestFiles('user', ref, { ...revision, [key]: 'c'.repeat(40) }),
    ).rejects.toMatchObject({ status: 409 });
  }
});

it('blocks pending comments and submissions on mismatched commits before any write', async () => {
  const { submitPullRequestReview, createInlineComment } =
    await import('./pull-request-review.server');
  const commitSha = revision.head;
  for (const [headRefOid, oid] of [
    [revision.base, commitSha],
    [commitSha, revision.base],
  ]) {
    const pullRequest = {
      id: 'pr',
      headRefOid,
      reviews: {
        nodes: [{ id: 'review', viewerDidAuthor: true, commit: { oid } }],
      },
    };
    const fetch = vi.fn(async () =>
      Response.json({ data: { repository: { pullRequest } } }),
    );
    vi.stubGlobal('fetch', fetch);
    await expect(
      submitPullRequestReview('user', ref, {
        commitSha,
        event: 'APPROVE',
        body: null,
      }),
    ).rejects.toMatchObject({ status: 409 });
    await expect(
      createInlineComment('user', ref, {
        commitSha,
        body: 'Note',
        line: 3,
        side: 'additions',
        startLine: null,
        path: 'file',
        pending: true,
      }),
    ).rejects.toMatchObject({ status: 409 });
    expect(fetch).toHaveBeenCalledTimes(2);
  }
});

it('pins a new pending review to the displayed commit and verifies the returned head before publishing', async () => {
  const { submitPullRequestReview } =
    await import('./pull-request-review.server');
  const commitSha = revision.head;
  const pullRequest = {
    id: 'pr',
    headRefOid: commitSha,
    reviews: { nodes: [] },
  };
  const fetch = vi
    .fn()
    .mockResolvedValueOnce(
      Response.json({ data: { repository: { pullRequest } } }),
    )
    .mockResolvedValueOnce(
      Response.json({
        data: {
          addPullRequestReview: {
            pullRequestReview: {
              id: 'review',
              commit: { oid: commitSha },
              pullRequest: { headRefOid: revision.base },
            },
          },
        },
      }),
    );
  vi.stubGlobal('fetch', fetch);
  await expect(
    submitPullRequestReview('user', ref, {
      commitSha,
      event: 'APPROVE',
      body: null,
    }),
  ).rejects.toMatchObject({ status: 409 });
  expect(fetch).toHaveBeenCalledTimes(2);
  expect(JSON.parse(fetch.mock.calls[1][1].body)).toMatchObject({
    query: expect.stringContaining('commitOID: $commit'),
    variables: { commit: commitSha },
  });
});
