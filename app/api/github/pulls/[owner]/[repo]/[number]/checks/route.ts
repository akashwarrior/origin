import { userToken } from '@/lib/github/app.server';
import { checkNodes, parseCheck, type CheckContext } from '@/lib/github/checks';
import { githubGraphql } from '@/lib/github/client.server';
import { pullRoute } from '@/lib/github/pull-route.server';
import { graphPullState } from '@/lib/github/pull-state';
import { HttpError, privateJson } from '@/lib/http.server';

const query = `query PullChecks($owner: String!, $repo: String!, $number: Int!) {
  repository(owner: $owner, name: $repo) {
    pullRequest(number: $number) {
      title state isDraft headRefOid mergeable reviewDecision
      commits(last: 1) { nodes { commit {
        statusCheckRollup { state contexts(first: 100) { totalCount ${checkNodes} } }
      } } }
    }
  }
}`;

interface Pull {
  title: string;
  state: 'OPEN' | 'CLOSED' | 'MERGED';
  isDraft: boolean;
  headRefOid: string;
  mergeable: string;
  reviewDecision: string | null;
  commits: {
    nodes: {
      commit: {
        statusCheckRollup: {
          state: string;
          contexts: { totalCount: number; nodes: CheckContext[] };
        } | null;
      };
    }[];
  };
}

export const GET = pullRoute(async ({ userId, ref, request }) => {
  const result = await githubGraphql<{
    repository: { pullRequest: Pull | null } | null;
  }>(
    await userToken(userId),
    query,
    { owner: ref.owner, repo: ref.repo, number: ref.number },
    request.signal,
  );
  const pr = result.repository?.pullRequest;
  if (!pr) {
    throw new HttpError(404, 'Pull request unavailable');
  }
  const rollup = pr.commits.nodes[0]?.commit.statusCheckRollup;
  return privateJson({
    title: pr.title,
    state: graphPullState(pr),
    headSha: pr.headRefOid,
    conflict: pr.mergeable === 'CONFLICTING',
    review: pr.reviewDecision,
    ci: rollup?.state ?? null,
    checks: rollup?.contexts.nodes.map(parseCheck) ?? [],
    checkCount: rollup?.contexts.totalCount ?? 0,
  });
});
