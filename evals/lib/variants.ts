import { DEFAULT_FEATURES, type HarnessFeatures } from '@/ai/agent';

/**
 * Harness configurations to compare. `full` is the harness as shipped; each other variant switches
 * one thing off, so a difference from `full` is that one thing's effect.
 */
export const VARIANTS: Record<
  string,
  {
    description: string;
    features: Partial<HarnessFeatures> & { subagents?: boolean };
  }
> = {
  full: { description: 'The harness as shipped', features: {} },
  'no-completion-check': {
    description: 'No review request after file changes',
    features: { completionCheck: false },
  },
  'no-subagents': {
    description: 'No subagents',
    features: { subagents: false },
  },
  'no-loop-warning': {
    description: 'No warning after repeated identical failures',
    features: { loopWarning: false },
  },
  'current-turn-reasoning': {
    description:
      'Drop reasoning from earlier turns (smaller history, but the previous turn is re-read uncached)',
    features: { replayEarlierReasoning: false },
  },
  'no-continuation': {
    description: 'Do not resume a reply cut off at the output limit',
    features: { continueCutOff: false },
  },
  'tight-budgets': {
    description:
      'Aggressive thresholds: clear old output from 40k, compact from 100k',
    features: {
      budget: {
        ...DEFAULT_FEATURES.budget,
        pruneAt: 40_000,
        keepToolOutputTokens: 15_000,
        minPruneGain: 10_000,
        compactAt: 100_000,
        keepRecentTokens: 15_000,
      },
    },
  },
};
