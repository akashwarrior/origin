import { z } from "zod";

/**
 * Token and size budgets for what goes into a model call.
 * The model's window is about 1M tokens; compaction starts far before it. Every step resends the
 * whole context, so a smaller one is fewer tokens on every step (even cached ones), and models work
 * worse deep into long contexts. Tune these with the scorecard (`generation.scorecard` in the trace).
 */
export const CONTEXT_BUDGET: Readonly<{
  pruneAt: number;
  keepToolOutputTokens: number;
  minPruneGain: number;
  compactAt: number;
  keepRecentTokens: number;
  userMessageTokens: number;
  attachments: number;
  textAttachmentBytes: number;
  summaryOutputTokens: number;
  memoryCharacters: number;
  guidanceFileBytes: number;
  guidanceCharacters: number;
}> = {
  /** Stage 1: clear old tool output from here on. */
  pruneAt: 160_000,
  /** Stage 1 keeps this much of the newest tool output untouched. */
  keepToolOutputTokens: 30_000,
  /** Stage 1 only runs when it frees at least this much, so the cached prefix breaks rarely. */
  minPruneGain: 20_000,
  /** Stage 2: compact from here on. */
  compactAt: 400_000,
  /** Stage 2 keeps the newest part of the conversation verbatim. */
  keepRecentTokens: 25_000,
  /** Stage 2 keeps the user's own messages verbatim, newest first, up to this much. */
  userMessageTokens: 20_000,
  /** Stage 2 keeps at most this many of the user's attachments. */
  attachments: 10,
  /** Shared by all inline text uploads, including attachments retained across turns. */
  textAttachmentBytes: 128_000,
  /** The compaction call's output cap. Its reasoning counts against it too, so it leaves room for both. */
  summaryOutputTokens: 32_000,
  /** Memory notes injected at the start of a turn. */
  memoryCharacters: 16_000,
  /** One repository guidance file, and all of them together. */
  guidanceFileBytes: 16_000,
  guidanceCharacters: 32_000,
};

export type ContextBudget = typeof CONTEXT_BUDGET;

/** Muse Ember 1.1's context window, in tokens (https://dev.meta.ai/docs/muse-ember). */
export const MODEL_CONTEXT_WINDOW = 1_048_576;
/** Room kept free below the window for the model's reply when compacting late. */
const OUTPUT_RESERVE = 64_000;
/** The highest "Compact at": the window less room for the model's reply. */
export const MAX_COMPACT_AT = MODEL_CONTEXT_WINDOW - OUTPUT_RESERVE;

export const DEFAULT_COMPACT_AT = CONTEXT_BUDGET.compactAt;
/** The lowest "Compact at" a user can set: below it, compaction would run on nearly every step. */
export const MIN_COMPACT_AT = 50_000;

/** A "Compact at" a user can set: whole tokens, from MIN_COMPACT_AT to MAX_COMPACT_AT. */
export function isValidCompactAt(value: unknown): value is number {
  return (
    typeof value === "number" && Number.isInteger(value) && value >= MIN_COMPACT_AT && value <= MAX_COMPACT_AT
  );
}

/**
 * The context budget for a chosen compaction threshold. Old tool output is cleared from 40% of it,
 * and what each stage keeps scales down for small thresholds, so the defaults hold at 400k.
 */
export function budgetFor(compactAt: number): ContextBudget {
  return {
    ...CONTEXT_BUDGET,
    compactAt,
    textAttachmentBytes: Math.min(CONTEXT_BUDGET.textAttachmentBytes, Math.floor(compactAt / 3)),
    pruneAt: Math.round(compactAt * 0.4),
    keepToolOutputTokens: Math.min(CONTEXT_BUDGET.keepToolOutputTokens, Math.round(compactAt * 0.12)),
    minPruneGain: Math.min(CONTEXT_BUDGET.minPruneGain, Math.round(compactAt * 0.08)),
    keepRecentTokens: Math.min(CONTEXT_BUDGET.keepRecentTokens, Math.round(compactAt * 0.1)),
  };
}

/** A "Compact at" as the settings routes take it. */
export const compactAtSchema = z
  .number()
  .refine(
    isValidCompactAt,
    `Use a whole number of tokens from ${MIN_COMPACT_AT.toLocaleString("en-US")} to ${MAX_COMPACT_AT.toLocaleString("en-US")}`,
  );

/** Where a session compacts: its own setting, else its owner's default, else the built-in one. */
export function resolveCompactAt(session: number | null | undefined, user: number | null | undefined) {
  return session ?? user ?? DEFAULT_COMPACT_AT;
}
