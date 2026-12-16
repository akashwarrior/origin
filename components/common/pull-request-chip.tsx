import Link from "next/link";
import type { PullState } from "@/generated/prisma/enums";
import { PrStatusIcon } from "@/components/review/pr-badges";
import { ChevronRightIcon } from "@/components/common/contour";
import { Button } from "@/components/ui/button";
import type { PublishedPullRequest } from "@/ai/message/data-part";
import { pullRequestPath } from "@/lib/github/pull-request-review";

type Props = { state?: PullState } & (
  | { pull: PublishedPullRequest }
  | { title: string; number: number; onClick: () => void }
);

/** The public demo opens a local patch. A real session links directly to the PR in Review. */
export function PullRequestChip(props: Props) {
  const pull = "pull" in props ? props.pull : null;
  const { title, number } = "pull" in props ? props.pull : props;
  const updated = pull?.status === "updated";
  const label = pull
    ? `${updated ? "Updated" : "Opened"} ${pull.owner}/${pull.repo}#${number} · ${title}`
    : `View example pull request #${number} · ${title}`;

  return (
    <Button
      variant="outline"
      size="sm"
      className="w-fit max-w-full gap-2 font-normal"
      aria-label={label}
      title={label}
      {...("pull" in props
        ? { nativeButton: false, render: <Link href={pullRequestPath(props.pull)} prefetch={false} /> }
        : { onClick: props.onClick })}
    >
      <PrStatusIcon state={props.state ?? "OPEN"} />
      <span className="truncate">{title}</span>
      <span className="text-muted-foreground">#{number}</span>
      {updated && <span className="text-xs text-muted-foreground">Updated</span>}
      <ChevronRightIcon className="size-3.5 text-muted-foreground" />
    </Button>
  );
}
