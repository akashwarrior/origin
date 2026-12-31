import type { PullRequestResult } from '../environment';

export type PublishedPullRequest = Pick<
  PullRequestResult,
  'number' | 'status' | 'state'
> & {
  owner: string;
  repo: string;
  title: string;
};

export type DataPart = {
  run: { id: string; requestId: string };
  /** A run's place in its reply; `steps` is how many steps it saved (set when it ends). */
  activity: {
    runId: string;
    startedAt: number;
    finishedAt: number | null;
    steps: number;
  };
  /** Stands in for a group of a saved run's steps (they load when it is opened): which, and how many. */
  steps: {
    runId: string;
    group: number;
    count: number;
    pullRequests?: PublishedPullRequest[];
  };
  'context-usage': {
    used: number;
    limit: number;
    model?: string;
    breakdown?: {
      input: number;
      cached: number;
      output: number;
      reasoning: number;
    };
    /** The model's whole context window; `limit` is where this session compacts. */
    window?: number;
    /** What fills the context, in tokens (estimated except the total). */
    composition?: {
      system: number;
      tools: number;
      memory: number;
      guidance: number;
      session: number;
      conversation: number;
    };
  };
  'context-compaction': {
    sourceTokenCount: number;
    compactedTokenCount: number;
  };
};
