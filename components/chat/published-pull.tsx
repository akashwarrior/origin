import Link from "next/link";
import { ArrowUpRightIcon } from "@/components/common/contour";
import { GitHubMark } from "@/components/common/github-mark";
import { BrandMark } from "@/components/common/logo";
import { PullRequestChip } from "@/components/common/pull-request-chip";
import { CheckStatusIcon } from "@/components/review/pr-badges";
import { buttonVariants } from "@/components/ui/button";
import { Collapsible, CollapsibleContent } from "@/components/ui/collapsible";
import { ScrollArea } from "@/components/ui/scroll-area";
import { BRAND } from "@/lib/brand";
import { pullRequestPath } from "@/lib/github/pull-request-review";
import { cn } from "@/lib/utils";
import type { PublishedPullRequest } from "@/ai/message/data-part";
import type { SessionPullRequest } from "@/lib/sessions/session-types";

const pullAction = cn(
  buttonVariants({ variant: "outline", size: "sm" }),
  "gap-1.5 text-[13px] shadow-none transition-colors",
);

function checkLabel(value: string) {
  switch (value.toUpperCase()) {
    case "SUCCESS":
      return "Passed";
    case "FAILURE":
      return "Failed";
    case "IN_PROGRESS":
      return "Running";
    default:
      return value.charAt(0).toUpperCase() + value.slice(1).toLowerCase().replaceAll("_", " ");
  }
}

export function PublishedPull({
  pull,
  current,
}: {
  pull: PublishedPullRequest;
  current?: SessionPullRequest;
}) {
  const github = `https://github.com/${pull.owner}/${pull.repo}`;
  return (
    <Collapsible className="my-1 w-full max-w-90 rounded-lg bg-muted dark:bg-card">
      <PullRequestChip pull={pull} current={current} />
      <CollapsibleContent className="border-t p-3 text-[13px]">
        <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,8.75rem),1fr))] gap-2">
          <Link className={pullAction} href={pullRequestPath(pull)} prefetch={false}>
            <BrandMark className="size-3.5" /> Review in {BRAND.name}
          </Link>
          <a
            className={pullAction}
            href={`${github}/pull/${pull.number}`}
            target="_blank"
            rel="noopener noreferrer"
          >
            <GitHubMark className="size-3.5" /> Open on GitHub
          </a>
        </div>
        {current?.headSha || current?.checkCount ? (
          <div className="mt-3 mb-1 flex flex-wrap items-center justify-between gap-1 text-xs text-muted-foreground">
            <span className="font-medium">
              {current.checkCount} {current.checkCount === 1 ? "check" : "checks"}
            </span>
            {current.headSha && (
              <a
                className="inline-flex items-center gap-1 hover:text-foreground"
                href={`${github}/commit/${current.headSha}`}
                target="_blank"
                rel="noopener noreferrer"
              >
                Commit {current.headSha.slice(0, 7)} <ArrowUpRightIcon className="size-3.5" />
              </a>
            )}
          </div>
        ) : null}
        {current?.checks.length ? (
          <ScrollArea viewportProps={{ className: "max-h-56" }}>
            {current.checks.map(({ status, conclusion, url, name }, index) => (
              <div key={index} className="flex min-w-0 items-center gap-2 py-1 pr-2">
                <CheckStatusIcon status={status} conclusion={conclusion} />
                {url ? (
                  <a
                    className="min-w-0 truncate hover:underline"
                    title={name}
                    href={url}
                    target="_blank"
                    rel="noopener noreferrer"
                  >
                    {name}
                  </a>
                ) : (
                  <span className="min-w-0 truncate" title={name}>
                    {name}
                  </span>
                )}
                <span className="ml-auto shrink-0 text-xs text-muted-foreground">
                  {checkLabel(conclusion ?? status)}
                </span>
              </div>
            ))}
            {current.checkCount > current.checks.length && (
              <a
                href={`${github}/pull/${pull.number}/checks`}
                target="_blank"
                rel="noopener noreferrer"
                className="text-primary hover:underline"
              >
                View all {current.checkCount} checks
              </a>
            )}
          </ScrollArea>
        ) : (
          <p className="mt-2 text-muted-foreground">
            {current?.syncedAt ? "No checks reported for this commit." : "Waiting for GitHub status."}
          </p>
        )}
      </CollapsibleContent>
    </Collapsible>
  );
}
