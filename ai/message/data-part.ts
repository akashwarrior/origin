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
  startup: string | null;
  activity: {
    runId: string;
    startedAt: number;
    finishedAt: number | null;
  };
  /** The steps of a saved run load when it is expanded. */
  steps: {
    runId: string;
    count: number;
    pullRequests?: PublishedPullRequest[];
  };
  'context-usage': {
    used: number;
    limit: number;
    /** The model's whole context window; `limit` is where this session compacts. */
    window: number;
    /** What fills the context, in tokens (estimated except the total). */
    composition: {
      system: number;
      tools: number;
      memory: number;
      guidance: number;
      session: number;
      conversation: number;
    };
  };
  'context-compaction': null;
};
