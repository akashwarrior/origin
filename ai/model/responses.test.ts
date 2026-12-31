import { expect, it, vi } from 'vitest';

import { budgetFor, CONTEXT_BUDGET } from '@/ai/context/budget';
import { estimateTokens } from '@/ai/context/estimate';
import type { ModelMessage } from '@/ai/model/messages';
import { responsesInput } from '@/ai/model/responses';

it('accounts for large text files and bounds the entire request, including stored attachments', async () => {
  const large = Buffer.from('x'.repeat(5 * 1024 * 1024) + 'unseen tail');
  const readAsset = vi.fn(async () => large);
  const messages: ModelMessage[] = ['old', 'new'].map(assetId => ({
    role: 'user',
    content: [
      { type: 'file', mediaType: 'text/plain', assetId, size: large.length },
    ],
  }));
  const cache = new Map<string, string>();
  for (const { textAttachmentBytes } of [CONTEXT_BUDGET, budgetFor(50_000)]) {
    const estimate = estimateTokens(messages, textAttachmentBytes);
    expect(estimate).toBeGreaterThanOrEqual(textAttachmentBytes);
    expect(estimate).toBeLessThan(textAttachmentBytes + 200);
    const input = await responsesInput('', messages, {
      readAsset,
      cache,
      textAttachmentBytes,
    });
    const sent = JSON.stringify(input);
    expect(sent.match(/Attachment truncated/g)).toHaveLength(2);
    expect(sent).not.toContain('unseen tail');
    expect(sent.match(/x{1000,}/g)?.map(match => match.length)).toEqual([
      textAttachmentBytes / 2,
      textAttachmentBytes / 2,
    ]);
  }
  expect(readAsset).toHaveBeenCalledTimes(2);
});

it('shares the byte allowance, preserving short files and whole UTF-8 characters', async () => {
  const messages: ModelMessage[] = [
    {
      role: 'user',
      content: [
        { type: 'file', mediaType: 'text/plain', assetId: 'tiny', size: 3 },
        { type: 'file', mediaType: 'text/plain', assetId: 'unknown' },
      ],
    },
  ];
  const input = await responsesInput('', messages, {
    textAttachmentBytes: 10,
    readAsset: async id => Buffer.from(id === 'tiny' ? 'abc' : 'first😀tail'),
  });
  const sent = JSON.stringify(input);
  expect(sent).toContain('abc');
  expect(sent).toContain('first');
  expect(sent).not.toMatch(/�|tail/);
  expect(sent.match(/Attachment truncated/g)).toHaveLength(1);
});

it('bounds the actual decoded content even when the stored size understates it', async () => {
  const messages: ModelMessage[] = [
    {
      role: 'user',
      content: [
        {
          type: 'file',
          mediaType: 'text/plain',
          assetId: 'understated',
          size: 5,
        },
      ],
    },
  ];
  const input = await responsesInput('', messages, {
    readAsset: async () => Buffer.from('first' + 'x'.repeat(1_000_000)),
  });
  const sent = JSON.stringify(input);
  expect(sent).toContain('first');
  expect(sent).toContain('Attachment truncated');
  expect(sent.length).toBeLessThan(500);
});
