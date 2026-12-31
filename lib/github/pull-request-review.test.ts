import { describe, expect, it } from 'vitest';

import { parsePullRequestInput } from '@/lib/github/pull-request-review';
import { graphPullState, isOpenPull, restPullState } from './pull-state';

it('uses the same lifecycle for GitHub search, session sync and REST review details', () => {
  for (const state of ['OPEN', 'DRAFT', 'CLOSED', 'MERGED'] as const) {
    const active = state === 'OPEN' || state === 'DRAFT';
    const draft = state !== 'OPEN';
    expect(isOpenPull(state)).toBe(active);
    expect(
      graphPullState({
        state: state === 'DRAFT' ? 'OPEN' : state,
        isDraft: draft,
      }),
    ).toBe(state);
    expect(
      restPullState({
        state: active ? 'open' : 'closed',
        draft,
        merged_at: state === 'MERGED' ? '2026-12-01T00:00:00Z' : null,
      }),
    ).toBe(state);
  }
});

describe('parsePullRequestInput', () => {
  it.each([
    'https://github.com/acme/web/pull/42',
    'github.com/acme/web/pull/42/files#diff-123',
    'acme/web#42',
    'acme/web/pull/42',
  ])('parses %s', input => {
    expect(parsePullRequestInput(input)).toEqual({
      owner: 'acme',
      repo: 'web',
      number: 42,
    });
  });

  it('rejects invalid inputs', () => {
    expect(parsePullRequestInput('')).toBeNull();
    expect(
      parsePullRequestInput('https://github.com/acme/web/issues/42'),
    ).toBeNull();
    expect(
      parsePullRequestInput('https://github.com/acme/web/pull/0'),
    ).toBeNull();
    expect(parsePullRequestInput('acme/..#42')).toBeNull();
    expect(parsePullRequestInput('acme/web#9007199254740993')).toBeNull();
    expect(parsePullRequestInput('not a pr')).toBeNull();
  });
});
