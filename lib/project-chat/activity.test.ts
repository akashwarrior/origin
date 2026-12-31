import { describe, expect, it } from 'vitest';

import {
  failedRunActivity,
  replyParts,
  stepCount,
  workGroups,
  type ChatPart,
} from '@/lib/project-chat/activity';

const activity = (runId: string, finishedAt: number | null = null) =>
  ({
    type: 'data-activity',
    id: runId,
    data: { runId, startedAt: 0, finishedAt, steps: 0 },
  }) as ChatPart;
const text = (value: string) => ({ type: 'text', text: value }) as ChatPart;
const shell = (id: string) =>
  ({
    type: 'tool-shell',
    toolCallId: id,
    state: 'output-available',
    input: { command: 'ls' },
    output: {},
  }) as ChatPart;
const step = { type: 'step-start' } as ChatPart;
const usage = {
  type: 'data-context-usage',
  id: 'context-usage',
  data: { used: 10, limit: 100 },
} as ChatPart;

it("isolates each run's activity when loading a saved thread", () => {
  const first = [shell('a'), text('Found it.'), shell('b')];
  const second = shell('c');
  const parts = [
    activity('r1'),
    step,
    first[0],
    usage,
    step,
    first[1],
    step,
    first[2],
    step,
    text('Fixed.'),
    activity('r2'),
    step,
    second,
    step,
    text('Done.'),
  ];
  expect(workGroups(parts, 'r1')).toEqual([first]);
  expect(workGroups(parts, 'r2')).toEqual([[second]]);
});

describe('saved replies', () => {
  it('keeps the reply, a one-step group as its step, and a placeholder for a larger group', () => {
    const parts = [
      activity('r1', 1),
      step,
      shell('a'),
      step,
      shell('b'),
      step,
      text('Found it.'),
      step,
      shell('c'),
      step,
      text('Fixed.'),
      usage,
    ];
    const saved = replyParts(parts);
    expect(
      saved.filter(part => part.type !== 'step-start').map(part => part.type),
    ).toEqual(['data-activity', 'data-steps', 'text', 'data-context-usage']);
    expect(saved.find(part => part.type === 'data-steps')).toMatchObject({
      data: { runId: 'r1', group: 0, count: 4 },
    });
    expect(
      replyParts([activity('r2', 1), step, shell('a'), step, text('Done.')])
        .filter(part => part.type !== 'step-start')
        .map(part => part.type),
    ).toEqual(['data-activity', 'tool-shell', 'text']);
    expect(saved).toContainEqual(text('Fixed.'));
  });

  it('keeps what a failed run said along with its steps', () => {
    expect(
      failedRunActivity(
        [
          activity('r1'),
          step,
          shell('a'),
          step,
          text('Halfway.'),
          step,
          shell('b'),
        ],
        'r1',
      ).map(part => part.type),
    ).toEqual(['tool-shell', 'text', 'tool-shell']);
  });
});

describe('published pull requests', () => {
  const publish = (status: 'opened' | 'updated'): ChatPart => ({
    type: 'tool-openPullRequest',
    state: 'output-available',
    toolCallId: 'publish',
    input: {
      repoPath: '/workspace/web',
      title: 'Fix exports',
      body: 'Full PR description',
      draft: false,
    },
    output: {
      repository: 'acme/web',
      url: 'https://github.com/acme/web/pull/7',
      number: 7,
      status,
      state: 'OPEN',
    },
  });

  it('saves PR metadata without sending the full tool history', () => {
    for (const status of ['opened', 'updated'] as const) {
      const parts = [
        activity('run'),
        step,
        shell('tests'),
        step,
        publish(status),
        step,
        text('Ready.'),
      ];
      const saved = replyParts(parts);
      expect(stepCount(parts, 'run')).toBe(2);
      expect(saved.some(part => part.type === 'tool-openPullRequest')).toBe(
        false,
      );
      expect(JSON.stringify(saved)).not.toContain('Full PR description');
      expect(saved.find(part => part.type === 'data-steps')).toEqual({
        type: 'data-steps',
        data: {
          runId: 'run',
          group: 0,
          count: 2,
          pullRequests: [
            {
              owner: 'acme',
              repo: 'web',
              title: 'Fix exports',
              number: 7,
              status,
              state: 'OPEN',
            },
          ],
        },
      });
    }
  });

  it('keeps in-progress, failed and invalid results in the activity log only', () => {
    const base = publish('opened');
    const parts = [
      activity('failed'),
      step,
      { ...base, state: 'input-available', output: undefined },
      {
        ...base,
        state: 'output-error',
        errorText: 'Denied',
        output: undefined,
      },
      { ...base, output: { status: 'error', error: { message: 'Denied' } } },
      {
        ...base,
        output: {
          status: 'opened',
          number: 7,
          url: 'https://other.example/acme/web/pull/7',
        },
      },
    ] as ChatPart[];
    expect(stepCount(parts, 'failed')).toBe(4);
    const saved = replyParts(parts).find(part => part.type === 'data-steps');
    expect(saved?.data).toEqual({ runId: 'failed', group: 0, count: 4 });
  });
});
