import { afterEach, expect, it, vi } from 'vitest';

import { fakeEnv } from '@/ai/test/fakes';
import { openPullRequest } from '@/ai/tools/session';
import { webSearch } from '@/ai/tools/web';

const options = { toolCallId: 'call_1' } as never;
const signal = new AbortController().signal;

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

it('tells the agent which uncommitted changes a pull request left out', async () => {
  const env = fakeEnv({
    inspect: script =>
      script.startsWith('git remote')
        ? 'https://github.com/acme/app.git\nagent/fix'
        : script === 'git status --porcelain'
          ? ' M src/a.ts\n?? notes.md\n'
          : '',
  });
  env.openPullRequest = async () => ({
    number: 7,
    url: 'https://github.com/acme/app/pull/7',
    status: 'opened' as const,
    state: 'OPEN',
  });
  const result = (await openPullRequest(env, signal).execute!(
    {
      repoPath: '/workspace/app',
      title: 'Fix',
      body: 'Fixes it.',
      draft: false,
    },
    options,
  )) as { number: number; warning?: string };
  expect(result.number).toBe(7);
  expect(result.warning).toContain('2 uncommitted change(s)');
  expect(result.warning).toContain('src/a.ts');
});

it('keeps a rejected origin URL out of the tool result', async () => {
  const env = fakeEnv({
    inspect: () => 'https://user:private@example.org/acme/app\nagent/fix',
  });
  env.openPullRequest = vi.fn();
  const result = await openPullRequest(env, signal).execute!(
    {
      repoPath: '/workspace/app',
      title: 'Fix',
      body: 'Fixes it.',
      draft: false,
    },
    options,
  );
  expect(result).toMatchObject({ error: { code: 'NOT_GITHUB' } });
  expect(JSON.stringify(result)).not.toContain('private');
  expect(env.openPullRequest).not.toHaveBeenCalled();
});

it("returns each web result's title, link and a bounded part of its text", async () => {
  vi.stubEnv('EXA_API_KEY', 'key');
  const fetchMock = vi.fn(async () =>
    Response.json({
      results: [
        {
          title: 'Docs',
          url: 'https://example.com',
          publishedDate: '2026-12-01T00:00:00Z',
          text: 'x'.repeat(10_000),
          score: 0.9,
        },
      ],
    }),
  );
  vi.stubGlobal('fetch', fetchMock);
  const result = (await webSearch.execute!({ query: 'docs' }, options)) as {
    results: Array<Record<string, string>>;
  };
  const body = JSON.parse(
    (fetchMock.mock.calls[0] as unknown as [string, RequestInit])[1]
      .body as string,
  );
  expect(body.contents.text.maxCharacters).toBe(2_000);
  expect(result.results[0]).toEqual({
    title: 'Docs',
    url: 'https://example.com',
    published: '2026-12-01',
    text: 'x'.repeat(2_000),
  });
});
