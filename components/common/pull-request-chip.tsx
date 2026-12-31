import type { PublishedPullRequest } from '@/ai/message/data-part';
import { ResultChip } from '@/components/common/result-chip';
import { PrStatusIcon } from '@/components/review/pr-badges';
import {
  ChevronDownIcon,
  GitPullRequestIcon,
} from '@/components/common/contour';
import { CollapsibleTrigger } from '@/components/ui/collapsible';
import type { PullRequestChecks } from '@/lib/github/pull-request-review';
import { isOpenPull } from '@/lib/github/pull-state';

function pullDescription(pull: PullRequestChecks) {
  if (!isOpenPull(pull.state)) {
    return pull.state === 'MERGED' ? 'Merged' : 'Closed';
  }
  if (pull.conflict) {
    return 'Merge conflicts';
  }
  if (pull.review === 'CHANGES_REQUESTED') {
    return 'Changes requested';
  }
  if (pull.ci) {
    if (pull.ci === 'SUCCESS') {
      return 'Checks passed';
    }
    return ['PENDING', 'EXPECTED'].includes(pull.ci)
      ? 'Checks pending'
      : 'Checks failed';
  }
  return pull.state === 'DRAFT' ? 'Draft' : 'Open';
}

type Props =
  | { pull: PublishedPullRequest; current?: PullRequestChecks }
  | { title: string; number: number; onClick: () => void };

/** The public demo opens a local patch. In a session the entire chip toggles the PR details. */
export function PullRequestChip(props: Props) {
  const pull = 'pull' in props ? props.pull : null;
  const current = 'pull' in props ? props.current : undefined;
  const { number, title } = 'pull' in props ? props.pull : props;
  const heading = current?.title ?? title;
  const description = current
    ? pullDescription(current)
    : pull?.status === 'updated'
      ? 'Pull request updated'
      : 'Pull request opened';
  const reference = pull
    ? `${pull.owner}/${pull.repo}#${number}`
    : `#${number}`;
  const actionLabel = pull
    ? 'Toggle details and checks'
    : 'View example changes';

  return (
    <ResultChip
      icon={
        current ? (
          <PrStatusIcon state={current.state} />
        ) : (
          <GitPullRequestIcon className="size-4 text-chart-2" />
        )
      }
      heading={
        <span className="line-clamp-2 wrap-anywhere whitespace-normal">
          {heading}
        </span>
      }
      detail={
        <span className="text-pretty whitespace-normal">
          {pull && (
            <span className="mr-1 inline-block max-w-[calc(100%-4rem)] truncate align-bottom">
              {pull.repo}
            </span>
          )}
          #{number} · {description}
        </span>
      }
      aria-label={`${actionLabel} · ${reference} · ${heading} · ${description}`}
      tooltip={
        <>
          <span className="block font-medium">{actionLabel}</span>
          {reference} · {heading}
        </>
      }
      {...('pull' in props
        ? { render: <CollapsibleTrigger /> }
        : { onClick: props.onClick })}
    >
      {pull && (
        <ChevronDownIcon className="mr-2 ml-auto size-4 text-muted-foreground transition-transform group-aria-expanded/button:rotate-180" />
      )}
    </ResultChip>
  );
}
