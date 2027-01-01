import { describe, expect, it } from 'vitest';

import {
  failedRunActivity,
  lastPublishedPull,
  splitReply,
  type ChatPart,
} from '@/lib/project-chat/activity';

const activity = (runId: string, finishedAt: number | null = null) =>
  ({
    type: 'data-activity',
    id: runId,
    data: { runId, startedAt: 0, finishedAt },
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
  const { summary, activityByRun } = splitReply(parts);
  expect(activityByRun.get('r1')).toEqual(first);
  expect(activityByRun.get('r2')).toEqual([second]);
  expect(splitReply(summary).summary).toEqual(summary);
});

describe('saved replies', () => {
  it('keeps the reply, one step inline, and a placeholder for longer runs', () => {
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
    const { summary: saved } = splitReply(parts);
    expect(
      saved.filter(part => part.type !== 'step-start').map(part => part.type),
    ).toEqual(['data-activity', 'data-steps', 'text', 'data-context-usage']);
    expect(saved.find(part => part.type === 'data-steps')).toMatchObject({
      data: { runId: 'r1', count: 4 },
    });
    expect(
      splitReply([activity('r2', 1), step, shell('a'), step, text('Done.')])
        .summary.filter(part => part.type !== 'step-start')
        .map(part => part.type),
    ).toEqual(['data-activity', 'tool-shell', 'text']);
    expect(saved).toContainEqual(text('Fixed.'));
  });

  it('preserves interleaved files and steps in a failed run, excluding earlier runs', () => {
    const file: ChatPart = {
      type: 'file',
      url: '/result',
      mediaType: 'text/plain',
    };
    const parts = [
      activity('r1'),
      shell('old'),
      activity('r2'),
      step,
      shell('a'),
      file,
      usage,
      step,
      text('Halfway.'),
      step,
      shell('b'),
      activity('r3'),
      shell('next'),
    ];
    expect(failedRunActivity(parts, 'r2')).toEqual([
      shell('a'),
      file,
      text('Halfway.'),
      shell('b'),
    ]);
  });
});

describe('published pull requests', () => {
  const publish = (status: 'opened' | 'updated'): ChatPart => ({
    type: 'tool-openPullRequest',
    state: 'output-available',
    toolCallId: 'publish',
    input: { title: 'Fix exports' },
    output: {
      url: 'https://github.com/acme/web/pull/7',
      number: 7,
      status,
      state: 'OPEN',
    },
  });

  it('finds the latest publication without changing the saved reply order', () => {
    const parts = [
      activity('run'),
      publish('opened'),
      publish('updated'),
      text('Done'),
    ];
    const original = [...parts];
    expect(lastPublishedPull(parts, 'run')?.status).toBe('updated');
    expect(parts).toEqual(original);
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
      const { summary: saved, activityByRun } = splitReply(parts);
      expect(activityByRun.get('run')).toHaveLength(2);
      expect(lastPublishedPull(saved, 'run')).toEqual(
        lastPublishedPull(parts, 'run'),
      );
      expect(saved.some(part => part.type === 'tool-openPullRequest')).toBe(
        false,
      );
      expect(saved.find(part => part.type === 'data-steps')).toEqual({
        type: 'data-steps',
        data: {
          runId: 'run',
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
    const { summary, activityByRun } = splitReply(parts);
    expect(activityByRun.get('failed')).toHaveLength(4);
    const saved = summary.find(part => part.type === 'data-steps');
    expect(saved?.data).toEqual({ runId: 'failed', count: 4 });
  });
});
