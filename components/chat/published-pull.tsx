import { ChevronRightIcon, ArrowUpRightIcon } from "@/components/common/contour";
import { PullRequestChip } from "@/components/common/pull-request-chip";
import { CheckStatusIcon } from "@/components/review/pr-badges";
import { Button } from "@/components/ui/button";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { ScrollArea } from "@/components/ui/scroll-area";
import type { PublishedPullRequest } from "@/ai/message/data-part";
import type { SessionPullRequest } from "@/lib/sessions/session-types";
import { pullAttention, pullDescription } from "@/lib/sessions/session-outcome";
import { cn } from "@/lib/utils";

export function PublishedPull({
  pull,
  current,
}: {
  pull: PublishedPullRequest;
  current?: SessionPullRequest;
}) {
  if (!current) return <PullRequestChip pull={pull} />;
  const github = `https://github.com/${pull.owner}/${pull.repo}`;
  const attention = pullAttention(current);
  return (
    <div className="my-1 flex min-w-0 max-w-full flex-col items-start gap-1">
      <PullRequestChip pull={{ ...pull, title: current.title }} state={current.state} />
      <Collapsible className="group/checks w-full max-w-lg">
        <CollapsibleTrigger
          render={
            <Button
              variant="ghost"
              size="sm"
              className="h-auto max-w-full justify-start gap-1.5 px-1 py-1 text-left text-xs font-normal whitespace-normal text-muted-foreground"
            />
          }
        >
          {current.ci && <CheckStatusIcon conclusion={current.ci} />}
          <span className={cn(attention && "text-destructive")}>{pullDescription(current)}</span>
          {current.checkCount > 0 && (
            <span className="shrink-0">
              · {current.checkCount} {current.checkCount === 1 ? "check" : "checks"}
            </span>
          )}
          <ChevronRightIcon className="size-3.5 transition-transform group-data-open/checks:rotate-90" />
        </CollapsibleTrigger>
        <CollapsibleContent>
          <div className="mt-1 rounded-xl bg-muted/65 p-3 text-[13px]">
            <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-muted-foreground">
              <a
                className="inline-flex items-center gap-1 hover:text-foreground"
                href={`${github}/pull/${pull.number}`}
                target="_blank"
                rel="noopener noreferrer"
              >
                Open PR on GitHub <ArrowUpRightIcon className="size-3.5" />
              </a>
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
            {current.checks.length ? (
              <ScrollArea className="mt-2" viewportProps={{ className: "max-h-56" }}>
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
                      {(conclusion ?? status).toLowerCase().replaceAll("_", " ")}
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
                {current.syncedAt ? "No checks reported for this commit." : "Waiting for GitHub status."}
              </p>
            )}
          </div>
        </CollapsibleContent>
      </Collapsible>
    </div>
  );
}
