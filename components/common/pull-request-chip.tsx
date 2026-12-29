import type { PublishedPullRequest } from "@/ai/message/data-part";
import { ResultChip } from "@/components/common/result-chip";
import { PrStatusIcon } from "@/components/review/pr-badges";
import { ChevronDownIcon } from "@/components/common/contour";
import { CollapsibleTrigger } from "@/components/ui/collapsible";
import type { SessionPullRequest } from "@/lib/sessions/session-types";
import { pullAttention, pullDescription } from "@/lib/sessions/session-outcome";

type Props =
  | { pull: PublishedPullRequest; current?: SessionPullRequest }
  | { title: string; number: number; onClick: () => void };

/** The public demo opens a local patch. In a session the entire chip toggles the PR details. */
export function PullRequestChip(props: Props) {
  const pull = "pull" in props ? props.pull : null;
  const current = "pull" in props ? props.current : undefined;
  const { number, title } = "pull" in props ? props.pull : props;
  const heading = current?.title ?? title;
  const description = current
    ? pullDescription(current)
    : pull?.status === "updated"
      ? "Pull request updated"
      : "Pull request opened";
  const attention = current && pullAttention(current);
  const reference = pull ? `${pull.owner}/${pull.repo}#${number}` : `#${number}`;
  const actionLabel = pull ? "Toggle details and checks" : "View example changes";

  return (
    <ResultChip
      icon={<PrStatusIcon state={current?.state ?? "OPEN"} />}
      heading={<span className="line-clamp-2 wrap-anywhere whitespace-normal">{heading}</span>}
      detail={
        <span className="text-pretty whitespace-normal">
          {pull && (
            <span className="mr-1 inline-block max-w-[calc(100%-4rem)] truncate align-bottom">
              {pull.repo}
            </span>
          )}
          #{number} · {attention ? <span className="text-destructive">{attention}</span> : description}
        </span>
      }
      aria-label={`${actionLabel} · ${reference} · ${heading} · ${description}`}
      tooltip={
        <>
          <span className="block font-medium">{actionLabel}</span>
          {reference} · {heading}
        </>
      }
      {...("pull" in props ? { render: <CollapsibleTrigger /> } : { onClick: props.onClick })}
    >
      {pull && (
        <ChevronDownIcon className="mr-2 ml-auto size-4 text-muted-foreground transition-transform group-aria-expanded/button:rotate-180" />
      )}
    </ResultChip>
  );
}
