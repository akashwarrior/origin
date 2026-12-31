import type { Metadata } from 'next';
import { notFound } from 'next/navigation';

import { ReviewWorkspace } from '@/components/review/review-workspace';
import { parsePullRequestRef } from '@/lib/github/pull-request-review';

type Props = PageProps<'/review/[owner]/[repo]/pull/[number]'>;

async function getPullRequest(params: Props['params']) {
  const ref = parsePullRequestRef(await params);
  if (!ref) {
    notFound();
  }
  return ref;
}

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { owner, repo, number } = await getPullRequest(params);
  return { title: `${owner}/${repo} #${number}` };
}

export default async function PullRequestReviewPage({ params }: Props) {
  return <ReviewWorkspace pullRef={await getPullRequest(params)} />;
}
