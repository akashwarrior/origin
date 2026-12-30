import { notFound } from "next/navigation";

import { ReviewWorkspace } from "@/components/review/review-workspace";
import { parsePullRequestRef } from "@/lib/github/pull-request-review";

export default async function PullRequestReviewPage({
  params,
}: PageProps<"/review/[owner]/[repo]/pull/[number]">) {
  const ref = parsePullRequestRef(await params);
  if (!ref) {
    notFound();
  }
  return <ReviewWorkspace pullRef={ref} />;
}
