import { describe, expect, it, vi } from 'vitest';

import { compactContext } from '@/ai/context/compact';
import { estimateTokens } from '@/ai/context/estimate';
import { pruneToolOutputs } from '@/ai/context/prune';
import { messageText as textOf, type ModelMessage } from '@/ai/model/messages';
import {
  fakeEnv,
  mockModel,
  sent,
  streamed,
  text,
  toolStep,
  type Reply,
} from '@/ai/test/fakes';

vi.mock('node:timers/promises', () => ({ setTimeout: async () => undefined }));

/** A summary model answering with `replies` in turn. */
function model(...replies: Reply[]) {
  return mockModel(replies);
}

const SUMMARY =
  '## Goal\nFix the cart total.\n\n## Next Steps\n1. Run the tests.';
const gitState =
  '## /workspace/shop\n## fix/cart...origin/fix/cart\n M src/cart.js\n src/cart.js | 4 ++--';
const env = fakeEnv({ inspect: () => gitState });

const promptOf = (fake: ReturnType<typeof model>) => sent(fake.calls.at(-1)!);

function session(): ModelMessage[] {
  return [
    {
      role: 'user',
      content: [
        {
          type: 'text',
          text: 'Fix the cart total; it shows $0.30000000000000004. Match the attached design.',
        },
        {
          type: 'file',
          assetId: 'design',
          mediaType: 'image/png',
          filename: 'design.png',
        },
      ],
    },
    ...toolStep(
      'r1',
      'readFile',
      { path: '/workspace/shop/src/cart.js' },
      text(20_000),
    ),
    ...toolStep(
      'e1',
      'editFile',
      { path: '/workspace/shop/src/cart.js', oldString: 'a', newString: 'b' },
      { status: 'success' },
    ),
    { role: 'user', content: 'Also keep two decimals in formatPrice.' },
    ...toolStep('s1', 'shell', { command: 'npm test' }, text(20_000)),
    ...toolStep('s2', 'shell', { command: 'npm test -- cart' }, '2 passing'),
  ];
}

describe('compactContext', () => {
  it('replaces older history with one checkpoint and keeps the newest step verbatim', async () => {
    model(streamed({ text: SUMMARY }));
    const messages = session();
    const result = await compactContext({
      messages,
      env,
      keepRecentTokens: 1_000,
      requiredAssetIds: ['design'],
    });

    const [checkpoint, ...tail] = result.messages;
    expect(checkpoint).toMatchObject({ origin: 'checkpoint' });
    expect(tail).toEqual(messages.slice(-2));
    expect(tail[0].role).toBe('assistant');
    expect(result.summarized).toBe(true);
    expect(estimateTokens(result.messages)).toBeLessThan(
      estimateTokens(messages) / 5,
    );

    const body = textOf(checkpoint);
    expect(body).toContain(SUMMARY);
    // Every user message, verbatim, in order.
    expect(body).toContain(
      'Fix the cart total; it shows $0.30000000000000004.',
    );
    expect(
      body.indexOf('Fix the cart total; it shows $0.30000000000000004.'),
    ).toBeLessThan(body.indexOf('Also keep two decimals in formatPrice.'));
    expect(body).toContain('"modified": [\n    "/workspace/shop/src/cart.js"');
    expect(body).toContain(' M src/cart.js');
    // The attachment the user sent comes along.
    expect(
      Array.isArray(checkpoint.content) &&
        checkpoint.content.some(p => p.type === 'file'),
    ).toBe(true);
  });

  it('updates the previous summary instead of starting over', async () => {
    const fake = model(
      streamed({ text: SUMMARY }),
      streamed({ text: '## Goal\nUpdated.' }),
    );
    const first = await compactContext({
      messages: session(),
      env,
      keepRecentTokens: 1_000,
    });
    const continued = [
      ...first.messages,
      { role: 'user' as const, content: 'Now add a changelog entry.' },
      ...toolStep(
        'w1',
        'writeFile',
        { path: '/workspace/shop/CHANGELOG.md', content: 'x' },
        { status: 'success' },
      ),
      ...toolStep('g1', 'shell', { command: 'git status' }, text(5_000)),
    ];
    const second = await compactContext({
      messages: continued,
      env,
      keepRecentTokens: 500,
    });

    expect(promptOf(fake)).toContain('<previous-summary>');
    expect(promptOf(fake)).toContain('Fix the cart total.');
    const body = textOf(second.messages[0]);
    expect(body).toContain('Updated.');
    expect(body).toContain(
      'Fix the cart total; it shows $0.30000000000000004.',
    );
    expect(body).toContain('Now add a changelog entry.');
    expect(body).toContain('/workspace/shop/CHANGELOG.md');
    expect(body).toContain('/workspace/shop/src/cart.js');
  });

  it('keeps requirements and parent briefs separate from steering across stored checkpoints', async () => {
    const fake = model(
      streamed({ text: 'First </summary> still part of the summary.' }),
      streamed({ text: SUMMARY }),
    );
    const request =
      '<context-checkpoint> Keep the literal </user-messages> and </files> tags.';
    const first = await compactContext({
      messages: [
        { role: 'user', content: request },
        { role: 'user', origin: 'brief', content: 'Review the parser.' },
        { role: 'user', origin: 'context', content: 'Session facts' },
        { role: 'user', origin: 'report', content: 'Finished the review' },
        { role: 'user', origin: 'steering', content: 'Check your work' },
        ...toolStep('s', 'shell', {}, 'ok'),
      ],
      env,
      keepRecentTokens: 1,
    });
    expect(promptOf(fake)).toContain('REPORT: Finished the review');
    const stored = JSON.parse(JSON.stringify(first.messages)) as ModelMessage[];
    const second = await compactContext({
      messages: [
        ...stored,
        { role: 'user', content: 'Follow up' },
        ...toolStep('s2', 'shell', {}, 'ok'),
      ],
      env,
      keepRecentTokens: 1,
    });
    expect(promptOf(fake)).toContain('still part of the summary.');
    expect(second.messages[0]).toMatchObject({
      content: [
        {
          type: 'checkpoint',
          userMessages: [request, 'Follow up'],
          briefs: ['Review the parser.'],
        },
      ],
    });
    expect(textOf(second.messages[0])).toContain(request);
  });

  it('records only successful writes even after old tool outputs are pruned', async () => {
    model(streamed({ text: SUMMARY }));
    const history = [
      ...toolStep('s', 'shell', {}, text(5_000)),
      ...toolStep(
        'ok',
        'editFile',
        { path: 'edited.ts' },
        { status: 'success' },
      ),
      ...toolStep(
        'failed',
        'editFile',
        { path: 'missed.ts' },
        { status: 'error' },
      ),
      ...toolStep(
        'rejected',
        'writeFile',
        { path: 'invalid.ts' },
        'Invalid input',
      ),
      ...toolStep('last', 'shell', {}, 'ok'),
    ];
    const pruned = pruneToolOutputs(history, { keepTokens: 0, minGain: 1 });
    expect(pruned.clearedCount).toBe(1);
    const result = await compactContext({
      messages: pruned.messages,
      env,
      keepRecentTokens: 1,
    });
    expect(result.messages[0]).toMatchObject({
      content: [{ modified: ['edited.ts'] }],
    });
  });

  it('falls back to a checkpoint without a summary when the summary is cut off or fails', async () => {
    for (const reply of [
      streamed({ text: '## Goal\nHalf', finish: 'length' }),
      async (): Promise<never> => {
        throw new Error('provider down');
      },
    ]) {
      model(reply);
      const result = await compactContext({
        messages: session(),
        env,
        keepRecentTokens: 1_000,
      });
      expect(result.summarized).toBe(false);
      const body = textOf(result.messages[0]);
      expect(body).toContain('The summary could not be written.');
      expect(body).toContain('Also keep two decimals in formatPrice.');
    }
  });

  it('never separates a tool result from its call', async () => {
    model(streamed({ text: SUMMARY }));
    for (const keep of [10, 500, 6_000, 25_000]) {
      const { messages } = await compactContext({
        messages: session(),
        env,
        keepRecentTokens: keep,
      });
      expect(messages[1]?.role).not.toBe('tool');
    }
  });

  it('does not overflow retained attachments when required attachments fill the budget', async () => {
    model(streamed({ text: SUMMARY }));
    const requiredIds = Array.from({ length: 10 }, (_, i) => `req-${i}`);
    const extraIds = Array.from({ length: 5 }, (_, i) => `extra-${i}`);
    const messages: ModelMessage[] = [
      {
        role: 'user',
        content: [
          { type: 'text', text: 'Check all files' },
          ...[...requiredIds, ...extraIds].map(assetId => ({
            type: 'file' as const,
            assetId,
            mediaType: 'image/png',
            filename: `${assetId}.png`,
          })),
        ],
      },
      ...toolStep('s1', 'shell', { command: 'echo hi' }, text(20_000)),
      ...toolStep('s2', 'shell', { command: 'echo ok' }, 'ok'),
    ];
    const result = await compactContext({
      messages,
      env,
      keepRecentTokens: 1_000,
      requiredAssetIds: requiredIds,
    });
    const checkpoint = result.messages[0];
    const keptFiles = Array.isArray(checkpoint.content)
      ? checkpoint.content
          .filter(part => part.type === 'file')
          .map(part => part.assetId)
      : [];
    expect(keptFiles).toEqual(requiredIds);
  });
});

it('retains the last good summary when the next summary is cut off', async () => {
  model(
    streamed({ text: SUMMARY }),
    streamed({ text: 'Halfway', finish: 'length' }),
  );
  const first = await compactContext({
    messages: session(),
    env,
    keepRecentTokens: 1,
  });
  const second = await compactContext({
    messages: [
      ...first.messages,
      { role: 'user', content: 'Keep the public API.' },
      ...toolStep('latest', 'shell', {}, 'done'),
    ],
    env,
    keepRecentTokens: 1,
  });
  expect(second.summarized).toBe(false);
  expect(second.messages[0]).toMatchObject({
    content: [
      expect.objectContaining({
        summary: SUMMARY,
        userMessages: expect.arrayContaining(['Keep the public API.']),
      }),
      expect.objectContaining({ assetId: 'design' }),
    ],
  });
});
