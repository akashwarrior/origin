import type { PullRequestResult } from '@/ai/environment';

export type PullState = PullRequestResult['state'];

export function graphPullState(pull: {
  state: 'OPEN' | 'CLOSED' | 'MERGED';
  isDraft: boolean;
}): PullState {
  return pull.state === 'OPEN' && pull.isDraft ? 'DRAFT' : pull.state;
}

export function restPullState(pull: {
  state: string;
  merged_at: string | null;
  draft?: boolean;
}): PullState {
  if (pull.merged_at) {
    return 'MERGED';
  }
  if (pull.state === 'closed') {
    return 'CLOSED';
  }
  return pull.draft ? 'DRAFT' : 'OPEN';
}

export function isOpenPull(state: PullState) {
  return state === 'OPEN' || state === 'DRAFT';
}
