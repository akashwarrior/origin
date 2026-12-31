import type { PullRequestCheck } from './pull-request-review';

export const checkNodes = `nodes {
  __typename
  ... on CheckRun { name status conclusion detailsUrl }
  ... on StatusContext { context state targetUrl }
}`;

export type CheckContext =
  | {
      __typename: 'CheckRun';
      name: string;
      status: string;
      conclusion: string | null;
      detailsUrl: string | null;
    }
  | {
      __typename: 'StatusContext';
      context: string;
      state: string;
      targetUrl: string | null;
    };

export function parseCheck(ctx: CheckContext): PullRequestCheck {
  const url = ctx.__typename === 'CheckRun' ? ctx.detailsUrl : ctx.targetUrl;
  const href = url && /^https:\/\//i.test(url) ? url : null;
  return ctx.__typename === 'CheckRun'
    ? {
        name: ctx.name,
        status: ctx.status,
        conclusion: ctx.conclusion,
        url: href,
      }
    : {
        name: ctx.context,
        status: ctx.state === 'PENDING' ? 'IN_PROGRESS' : 'COMPLETED',
        conclusion: ctx.state,
        url: href,
      };
}
