import { expect, it, vi } from 'vitest';

import { requestsPullRequest } from '@/lib/project-chat/message';
import {
  answeredQuestions,
  checkpointMessages,
  rowModelMessages,
} from '@/lib/project-chat/model-messages';
import type { ProjectChatMessage } from '@/lib/project-chat/protocol';

import { compressMessages } from './compression';

const parts = (value: unknown) => value as ProjectChatMessage['parts'];

it.each([
  ['Update the PR button styling.', false],
  ['Open a PR. Actually, stop before publishing.', false],
  ['Fix the tests and open a PR without changing the public API.', true],
  ['Open a draft PR.', true],
  ['Open a PR. Wait.', false],
  ['Open a PR?', false],
  ["Open a PR for this but don't push until it's ready.", false],
  ['Open a PR for this, actually scratch that.', false],
  ['Fix the “Open a PR” button.', false],
  ['Open a PR for this or wait for review.', false],
  ['Open a PR, but do not push.', false],
  ['Open a PR only if you think it is safe.', false],
  ['Please change "open a PR" to "publish changes".', false],
  ['> Open a PR', false],
  ['Should we create a PR?', false],
  ['I might open a PR tomorrow.', false],
  ['Please update the pull request template.', false],
  ['Can you open a PR for this fix?', true],
  ['Fix the test. Then create a pull request.', true],
])('controls publication for %s', (text, allowed) => {
  expect(requestsPullRequest(text)).toBe(allowed);
});

it('keeps publishing out of edit, push, review and informational requests', () => {
  for (const text of [
    'Fix the layout and push your changes',
    'Review PR #123',
    "Don't open a PR",
    'How do I create a pull request?',
    'Explain how to open a PR',
    'Update the PR button styling without opening anything',
    'Remove the instruction `open a PR`',
  ]) {
    expect(requestsPullRequest(text), text).toBe(false);
  }
  expect(
    requestsPullRequest(
      'Fix the layout and open a draft PR explaining how it works.',
    ),
  ).toBe(true);
  expect(requestsPullRequest('Please update the existing pull request.')).toBe(
    true,
  );
});

it("puts a user message's stored turn context just before it, and keeps attachments as references", async () => {
  const messages = await rowModelMessages({
    role: 'USER',
    modelContext: '<turn-context>1</turn-context>',
    parts: parts([
      { type: 'text', text: 'Match this' },
      {
        type: 'file',
        url: '/api/assets/0b9f2a1e-3c4d-4e5f-8a6b-7c8d9e0f1a2b',
        mediaType: 'image/png',
        filename: 'a.png',
        size: 123,
      },
    ]),
  });
  expect(messages).toEqual([
    {
      role: 'user',
      origin: 'context',
      content: '<turn-context>1</turn-context>',
    },
    {
      role: 'user',
      content: [
        { type: 'text', text: 'Match this' },
        {
          type: 'file',
          assetId: '0b9f2a1e-3c4d-4e5f-8a6b-7c8d9e0f1a2b',
          mediaType: 'image/png',
          filename: 'a.png',
          size: 123,
        },
      ],
    },
  ]);
});

it('rejects assistant replies without model history', async () => {
  await expect(
    rowModelMessages({ role: 'ASSISTANT', modelParts: null }),
  ).rejects.toThrow('Assistant reply is missing its model history.');
});

it('tags user messages with their brief or report origin', async () => {
  const parts = [{ type: 'text' as const, text: 'Review this' }];
  for (const role of ['BRIEF', 'REPORT'] as const) {
    expect(await rowModelMessages({ role, parts, modelContext: null })).toEqual(
      [{ role: 'user', origin: role.toLowerCase(), content: parts }],
    );
  }
});

it("turns the person's answers into the tool results the model continues from", () => {
  const stored = [
    {
      role: 'assistant' as const,
      content: [
        {
          type: 'tool-call' as const,
          toolCallId: 'q1',
          toolName: 'requestUserInput',
          input: {},
        },
      ],
    },
  ];
  const answered = parts([
    {
      type: 'tool-requestUserInput',
      toolCallId: 'q1',
      state: 'output-available',
      input: {},
      output: { answers: [{ questionId: 'db', selectedOptionId: 'pg' }] },
    },
  ]);
  expect(answeredQuestions(stored, answered)).toEqual({
    role: 'tool',
    content: [
      {
        type: 'tool-result',
        toolCallId: 'q1',
        toolName: 'requestUserInput',
        output: {
          type: 'json',
          value: { answers: [{ questionId: 'db', selectedOptionId: 'pg' }] },
        },
      },
    ],
  });
  expect(
    answeredQuestions(
      [...stored, answeredQuestions(stored, answered)!],
      answered,
    ),
  ).toBeNull();
});

it("puts the quoted message before a reply's own text", async () => {
  expect(
    await rowModelMessages({
      role: 'USER',
      parts: parts([{ type: 'text', text: 'Why this one?' }]),
      metadata: {
        replyTo: {
          messageId: 'm1',
          role: 'assistant',
          text: 'Use the second queue.',
        },
      },
      modelContext: null,
    }),
  ).toEqual([
    {
      role: 'user',
      content: [
        {
          type: 'text',
          text: '<reply-to source="your earlier reply">\nUse the second queue.\n</reply-to>',
        },
        { type: 'text', text: 'Why this one?' },
      ],
    },
  ]);
});

it('checks only distinct stored attachments when resuming a checkpoint', async () => {
  const file = {
    type: 'file' as const,
    assetId: 'upload',
    mediaType: 'image/png',
  };
  const encoded = await compressMessages([
    { role: 'user', content: [file, file] },
    {
      role: 'tool',
      content: [
        {
          type: 'tool-result',
          toolName: 'shell',
          toolCallId: 'call',
          output: { type: 'json', value: { type: 'file', assetId: 'example' } },
        },
      ],
    },
  ]);
  const assets = {
    describe: vi.fn(async () => [
      { id: 'upload', filename: 'upload.png', mediaType: file.mediaType },
    ]),
  };
  await checkpointMessages(encoded, assets);
  expect(assets.describe).toHaveBeenCalledWith(['upload']);
  assets.describe.mockResolvedValueOnce([]);
  await expect(checkpointMessages(encoded, assets)).rejects.toThrow(
    'unavailable assets',
  );
});
