import { notFound } from "next/navigation";

import { ReviewWorkspace } from "@/components/review/review-workspace";
import { parsePullRefParams } from "@/lib/github/pull-request-review.server";

export default async function PullRequestReviewPage({
  params,
}: PageProps<"/review/[owner]/[repo]/pull/[number]">) {
  let ref;
  try {
    ref = parsePullRefParams(await params);
  } catch {
    notFound();
  }
  return <ReviewWorkspace pullRef={ref} />;
}
