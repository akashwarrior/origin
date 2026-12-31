'use client';

import { useInfiniteQuery } from '@tanstack/react-query';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { memo, useMemo, useState } from 'react';
import { toast } from 'sonner';

import {
  ArrowRightIcon,
  GitPullRequestIcon,
  RefreshCwIcon,
  SearchIcon,
  XIcon,
} from '@/components/common/contour';
import { GitHubMark } from '@/components/common/github-mark';
import { LoadingLines } from '@/components/common/states';
import { TooltipButton } from '@/components/common/tooltip-button';
import { Alert, AlertAction, AlertDescription } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from '@/components/ui/empty';
import {
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
  InputGroupInput,
} from '@/components/ui/input-group';
import { ScrollArea } from '@/components/ui/scroll-area';
import { SidebarTrigger } from '@/components/ui/sidebar';
import { Spinner } from '@/components/ui/spinner';
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group';
import { useGitHubRepositories } from '@/hooks/use-sessions';
import { useConnectGitHub } from '@/lib/github/connect.client';
import {
  parsePullRequestInput,
  pullRequestPath,
  type PullRequestListItem,
} from '@/lib/github/pull-request-review';
import { isOpenPull } from '@/lib/github/pull-state';
import { pullsQuery, reviewScope } from '@/lib/queries';
import { shortTimeAgo } from '@/lib/sessions/time';
import { cn, errorMessage } from '@/lib/utils';

import { CheckStatusIcon, PrStatusIcon } from './pr-badges';
import { RepositoryFilter } from './repository-filter';

const STATES = ['open', 'closed', 'all'] as const;
type StateFilter = (typeof STATES)[number];

const GROUPS = ['Review required', 'Open requests', 'Closed'] as const;

function groupOf(pull: PullRequestListItem): (typeof GROUPS)[number] {
  if (!isOpenPull(pull.state)) {
    return 'Closed';
  }
  return pull.reviewDecision === 'REVIEW_REQUIRED'
    ? 'Review required'
    : 'Open requests';
}

function Decision({ pull }: { pull: PullRequestListItem }) {
  if (pull.state === 'MERGED') {
    return <Badge variant="secondary">Merged</Badge>;
  }
  if (pull.state === 'CLOSED') {
    return <Badge variant="secondary">Closed</Badge>;
  }
  if (pull.reviewDecision === 'APPROVED') {
    return (
      <Badge variant="secondary" className="text-chart-2">
        Approved
      </Badge>
    );
  }
  if (pull.reviewDecision === 'CHANGES_REQUESTED') {
    return <Badge variant="destructive">Changes requested</Badge>;
  }
  if (pull.reviewDecision === 'REVIEW_REQUIRED') {
    return (
      <Badge variant="secondary" className="bg-primary/10 text-primary">
        Review required
      </Badge>
    );
  }
  return null;
}

const PullRow = memo(function PullRow({ pull }: { pull: PullRequestListItem }) {
  return (
    <Link
      href={pullRequestPath(pull)}
      className="-mx-3 flex items-center gap-4 rounded-lg px-3 py-3.5 text-sm transition-colors hover:bg-muted"
    >
      <PrStatusIcon state={pull.state} />
      <span className="flex min-w-0 flex-1 flex-col gap-1">
        <strong className="truncate font-medium">{pull.title}</strong>
        <span className="truncate text-xs text-muted-foreground">
          {pull.owner}/{pull.repo} #{pull.number}
          {pull.author && ` · ${pull.author.login}`}
        </span>
      </span>
      <Decision pull={pull} />
      <span className="text-xs font-medium whitespace-nowrap text-chart-2 tabular-nums max-sm:hidden">
        +{pull.additions}{' '}
        {pull.deletions > 0 && (
          <span className="text-destructive">−{pull.deletions}</span>
        )}
      </span>
      {pull.checkState && <CheckStatusIcon conclusion={pull.checkState} />}
      <time
        dateTime={pull.updatedAt}
        className="w-8 text-right text-xs text-muted-foreground tabular-nums"
      >
        {shortTimeAgo(pull.updatedAt)}
      </time>
    </Link>
  );
});

function matchesSearch(pull: PullRequestListItem, term: string) {
  return (
    pull.title.toLowerCase().includes(term) ||
    `${pull.owner}/${pull.repo}`.toLowerCase().includes(term) ||
    pull.author?.login.toLowerCase().includes(term) ||
    pull.headRef.toLowerCase().includes(term) ||
    `#${pull.number}`.includes(term)
  );
}

function GitHubSetup({ connected }: { connected: boolean }) {
  const { connect, connecting } = useConnectGitHub();

  return (
    <Empty>
      <EmptyHeader>
        <EmptyMedia variant="icon">
          <GitHubMark />
        </EmptyMedia>
        <EmptyTitle>
          {connected ? 'Choose repositories to review' : 'Connect GitHub'}
        </EmptyTitle>
        <EmptyDescription>
          {connected
            ? 'Select the repositories you want to see here in GitHub settings.'
            : 'Connect your GitHub account to see pull requests, review changes, and leave comments.'}
        </EmptyDescription>
      </EmptyHeader>
      <EmptyContent>
        {connected ? (
          <Button
            nativeButton={false}
            render={<Link href="/settings/github" />}
          >
            Open settings
          </Button>
        ) : (
          <Button onClick={connect} disabled={connecting}>
            {connecting ? <Spinner /> : <GitHubMark />}
            Connect GitHub
          </Button>
        )}
      </EmptyContent>
    </Empty>
  );
}

export function ReviewHome() {
  const router = useRouter();
  const { account, installed, repositories } = useGitHubRepositories();
  const [repo, setRepo] = useState<string | null>(null);
  const [state, setState] = useState<StateFilter>('open');
  const [query, setQuery] = useState('');

  const scope = !installed
    ? []
    : repo
      ? [repo]
      : reviewScope(repositories.data?.repositories ?? []);
  const enabled = scope.length > 0;
  const open = useInfiniteQuery({ ...pullsQuery(scope, 'open'), enabled });
  const closed = useInfiniteQuery({
    ...pullsQuery(scope, 'closed'),
    enabled: enabled && (state !== 'open' || !open.isPending),
  });
  const pulls = useMemo(() => {
    const pages =
      state === 'all'
        ? [...(open.data?.pages ?? []), ...(closed.data?.pages ?? [])]
        : (state === 'open' ? open.data : closed.data)?.pages;
    const results = pages?.flatMap(page => page.pulls) ?? [];
    if (state === 'all') {
      results.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    }
    return results;
  }, [state, open.data, closed.data]);
  const openCount = open.data?.pages[0].total;
  const closedCount = closed.data?.pages[0].total;
  const counts = {
    open: openCount,
    closed: closedCount,
    all:
      openCount != null && closedCount != null
        ? openCount + closedCount
        : undefined,
  };
  const visible =
    state === 'all' ? [open, closed] : [state === 'open' ? open : closed];
  const hasMore = visible.some(list => list.hasNextPage);
  const total = counts[state];
  const loaded = pulls.length;
  const partial = hasMore || (total !== undefined && loaded < total);
  const loading =
    account.isPending ||
    (!repo && repositories.isPending) ||
    (enabled && visible.some(list => list.isPending));
  const fetching =
    account.isFetching ||
    repositories.isFetching ||
    visible.some(list => list.isFetching);
  const failure =
    account.error ??
    (installed && !repo ? repositories.error : null) ??
    visible.find(list => list.isError)?.error;
  function refresh() {
    if (!installed) {
      void account.refetch();
      return;
    }
    if (!repo && (!scope.length || repositories.isError)) {
      void repositories.refetch();
    }
    if (enabled) {
      void open.refetch();
      void closed.refetch();
    }
  }

  const link = installed ? parsePullRequestInput(query) : null;
  const term = query.trim().toLowerCase();
  const items = link
    ? []
    : term
      ? pulls.filter(pull => matchesSearch(pull, term))
      : pulls;
  const byGroup = Object.groupBy(items, groupOf);
  const groups = GROUPS.flatMap(label => {
    const pulls = byGroup[label];
    return pulls ? [{ label, pulls }] : [];
  });

  function submit() {
    if (link) {
      return router.push(pullRequestPath(link));
    }
    const first = groups[0]?.pulls[0];
    if (first) {
      return router.push(pullRequestPath(first));
    }
    if (query.includes('github.com/')) {
      toast.error(
        'Paste a GitHub pull request URL like https://github.com/owner/repo/pull/123',
      );
    }
  }

  return (
    <div className="relative flex h-full min-h-0 flex-col">
      <SidebarTrigger collapsedOnly className="absolute top-3 left-3 z-10" />
      <ScrollArea className="min-h-0 flex-1">
        <div className="mx-auto flex w-full max-w-205 flex-col gap-8 px-6 pt-16 pb-12 lg:pt-24">
          <div className="flex flex-col gap-5">
            <div className="flex items-center justify-between gap-3">
              <h1 className="text-2xl font-semibold tracking-tight">
                Pull requests
              </h1>
              <div className="flex min-w-0 items-center gap-1">
                <RepositoryFilter
                  page={installed ? repositories.data : undefined}
                  value={installed ? repo : null}
                  onChange={setRepo}
                />
                <TooltipButton
                  label="Refresh pull requests"
                  disabled={!installed || fetching}
                  onClick={refresh}
                >
                  <RefreshCwIcon className={cn(fetching && 'animate-spin')} />
                </TooltipButton>
              </div>
            </div>
            <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
              <form
                className="flex-1"
                onSubmit={event => {
                  event.preventDefault();
                  submit();
                }}
              >
                <InputGroup>
                  <InputGroupAddon>
                    <SearchIcon />
                  </InputGroupAddon>
                  <InputGroupInput
                    aria-label="Search or paste a GitHub pull request URL"
                    placeholder="Search or paste a GitHub PR link"
                    disabled={!installed}
                    value={installed ? query : ''}
                    onChange={event => setQuery(event.target.value)}
                  />
                  {installed && query && (
                    <InputGroupAddon align="inline-end">
                      <InputGroupButton
                        size="icon-xs"
                        aria-label="Clear search"
                        onClick={() => setQuery('')}
                      >
                        <XIcon />
                      </InputGroupButton>
                      {(link || items.length > 0) && (
                        <InputGroupButton
                          type="submit"
                          size="icon-xs"
                          aria-label={
                            link ? 'Open pull request' : 'Open first result'
                          }
                        >
                          <ArrowRightIcon />
                        </InputGroupButton>
                      )}
                    </InputGroupAddon>
                  )}
                </InputGroup>
              </form>
              <ToggleGroup
                aria-label="Pull request state"
                disabled={!installed}
                value={[state]}
                onValueChange={([value]) => {
                  const next = STATES.find(state => state === value);
                  if (next) {
                    setState(next);
                  }
                }}
              >
                {STATES.map(value => (
                  <ToggleGroupItem
                    key={value}
                    value={value}
                    className="capitalize"
                  >
                    {value}
                    <span className="text-xs text-muted-foreground tabular-nums">
                      {counts[value]}
                    </span>
                  </ToggleGroupItem>
                ))}
              </ToggleGroup>
            </div>
          </div>

          {failure && !link && (
            <Alert>
              <AlertDescription>
                {errorMessage(failure, 'Couldn’t load pull requests')}
              </AlertDescription>
              <AlertAction>
                <Button
                  size="xs"
                  variant="outline"
                  disabled={fetching}
                  onClick={refresh}
                >
                  Retry
                </Button>
              </AlertAction>
            </Alert>
          )}
          {!link && partial && (
            <p className="text-sm text-muted-foreground">
              {term
                ? `Searching ${loaded} loaded pull requests`
                : `Showing ${loaded} pull requests`}
              {total != null && ` of ${total}`}.
              {!hasMore &&
                ' GitHub limited these results. Choose a repository or paste a PR link.'}
            </p>
          )}
          {account.isSuccess && !installed ? (
            <GitHubSetup connected={Boolean(account.data)} />
          ) : groups.length ? (
            groups.map(group => (
              <section key={group.label} className="flex flex-col">
                <h2 className="flex items-center gap-2 pb-2 text-sm font-medium text-muted-foreground">
                  {group.label}
                  <span className="text-xs font-normal tabular-nums">
                    {group.pulls.length}
                  </span>
                </h2>
                <div className="flex flex-col divide-y">
                  {group.pulls.map(pull => (
                    <PullRow
                      key={`${pull.owner}/${pull.repo}#${pull.number}`}
                      pull={pull}
                    />
                  ))}
                </div>
              </section>
            ))
          ) : !link && failure ? null : !link && loading ? (
            <LoadingLines count={6} />
          ) : (
            <Empty>
              <EmptyHeader>
                <EmptyMedia variant="icon">
                  <GitPullRequestIcon />
                </EmptyMedia>
                <EmptyTitle>
                  {link
                    ? 'Open this pull request'
                    : partial
                      ? 'No matches in loaded pull requests'
                      : 'No matching pull requests'}
                </EmptyTitle>
                <EmptyDescription>
                  {link
                    ? `${link.owner}/${link.repo}#${link.number}`
                    : 'Try another search, repository or state.'}
                </EmptyDescription>
              </EmptyHeader>
              <EmptyContent>
                {link ? (
                  <Button onClick={submit}>
                    Open pull request
                    <ArrowRightIcon data-icon="inline-end" />
                  </Button>
                ) : (
                  <Button
                    variant="ghost"
                    onClick={() => {
                      setQuery('');
                      setRepo(null);
                      setState('open');
                    }}
                  >
                    Reset filters
                  </Button>
                )}
              </EmptyContent>
            </Empty>
          )}
          {!link && hasMore && (
            <Button
              variant="outline"
              disabled={fetching}
              onClick={() => {
                for (const list of visible) {
                  if (list.hasNextPage) {
                    void list.fetchNextPage();
                  }
                }
              }}
            >
              {fetching && <Spinner />}
              Load more pull requests
            </Button>
          )}
        </div>
      </ScrollArea>
    </div>
  );
}
