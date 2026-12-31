import { expect, it } from 'vitest';

import {
  budgetFor,
  CONTEXT_BUDGET,
  DEFAULT_COMPACT_AT,
  isValidCompactAt,
  MAX_COMPACT_AT,
  MODEL_CONTEXT_WINDOW,
} from '@/ai/context/budget';

it("keeps today's budget at the default threshold", () => {
  expect(budgetFor(DEFAULT_COMPACT_AT)).toEqual(CONTEXT_BUDGET);
});

it('scales the stages with the threshold', () => {
  const small = budgetFor(100_000);
  expect(small).toMatchObject({
    compactAt: 100_000,
    pruneAt: 40_000,
    keepToolOutputTokens: 12_000,
    keepRecentTokens: 10_000,
  });
  const late = budgetFor(MAX_COMPACT_AT);
  expect(late.compactAt).toBe(MAX_COMPACT_AT);
  expect(late.pruneAt).toBeGreaterThan(CONTEXT_BUDGET.pruneAt);
});

it('accepts whole numbers from the minimum up to the window less room for the reply', () => {
  expect(MAX_COMPACT_AT).toBeLessThan(MODEL_CONTEXT_WINDOW - 60_000);
  expect([50_000, 400_000, MAX_COMPACT_AT].every(isValidCompactAt)).toBe(true);
  expect(
    [
      49_999,
      MAX_COMPACT_AT + 1,
      MODEL_CONTEXT_WINDOW,
      250_000.5,
      '250000',
      null,
    ].some(isValidCompactAt),
  ).toBe(false);
});
