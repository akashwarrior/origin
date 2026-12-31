'use client';

import { PlusIcon } from 'lucide-react';
import dynamic from 'next/dynamic';
import { memo, useState } from 'react';

import { ArrowUpRightIcon, PlayIcon, XIcon } from '@/components/common/contour';
import { BrandMark } from '@/components/common/logo';
import { TooltipButton } from '@/components/common/tooltip-button';
import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Progress } from '@/components/ui/progress';
import { ScrollArea } from '@/components/ui/scroll-area';
import { Separator } from '@/components/ui/separator';
import { Skeleton } from '@/components/ui/skeleton';
import { Spinner } from '@/components/ui/spinner';
import { BRAND } from '@/lib/brand';
import type {
  PullRequestActivity,
  PullRequestRef,
  PullRequestSummary,
} from '@/lib/github/pull-request-review';
import { cn } from '@/lib/utils';

import { checkOutcome, CheckStatusIcon } from './pr-badges';

type PaneTab = 'info' | 'chat';

const PrChatTab = dynamic(
  () => import('./pr-chat-tab').then(module => module.PrChatTab),
  {
    loading: () => <Spinner className="m-auto" />,
  },
);

type PrInfoProps = {
  summary: PullRequestSummary;
  activity: PullRequestActivity | undefined;
  loadingActivity: boolean;
  activityFailed: boolean;
  onRetry: () => void;
  openingSession: boolean;
  onOpenInSession: (prompt?: string) => void;
};

function PrInfoTab({
  summary,
  activity,
  loadingActivity,
  activityFailed,
  onRetry,
  openingSession,
  onOpenInSession,
}: PrInfoProps) {
  const checks = activity?.checks ?? [];
  const reviewers = activity?.reviewers ?? [];
  const passed = checks.filter(
    check => checkOutcome(check) === 'passed',
  ).length;
  const total = checks.length;
  const pct = total > 0 ? (passed / total) * 100 : 0;

  return (
    <ScrollArea className="min-h-0 flex-1">
      <div className="flex flex-col gap-5 p-4 text-sm">
        {activityFailed && (
          <div role="alert" className="flex items-center justify-between gap-2">
            Couldn’t load review activity.
            <Button variant="outline" size="xs" onClick={() => void onRetry()}>
              Retry
            </Button>
          </div>
        )}
        {(activity || loadingActivity) && (
          <>
            <section className="flex flex-col gap-2">
              <h3 className="text-xs font-medium text-muted-foreground">
                Reviewers
              </h3>
              {loadingActivity && !activity ? (
                <Skeleton className="h-5 w-32" />
              ) : reviewers.length === 0 ? (
                <p className="text-xs text-muted-foreground">No reviewers</p>
              ) : (
                <div className="flex flex-col gap-2">
                  {reviewers.map(reviewer => (
                    <div
                      key={reviewer.login}
                      className="flex items-center gap-2"
                    >
                      <Avatar className="size-5">
                        <AvatarImage
                          src={reviewer.avatarUrl}
                          alt={reviewer.login}
                        />
                        <AvatarFallback className="text-[10px]">
                          {reviewer.login[0]?.toUpperCase()}
                        </AvatarFallback>
                      </Avatar>
                      <span className="min-w-0 flex-1 truncate text-xs font-medium">
                        {reviewer.login}
                      </span>
                      <Badge
                        variant="outline"
                        className="text-[10px] capitalize"
                      >
                        {reviewer.state.toLowerCase().replace('_', ' ')}
                      </Badge>
                    </div>
                  ))}
                </div>
              )}
            </section>

            <Separator />

            <section className="flex flex-col gap-2">
              <div className="flex items-center justify-between text-xs">
                <h3 className="font-medium text-muted-foreground">Checks</h3>
                {loadingActivity && !activity ? (
                  <Skeleton className="h-3.5 w-8" />
                ) : (
                  <span className="tabular-nums text-muted-foreground">
                    {passed}/{total}
                  </span>
                )}
              </div>
              <Progress value={pct} aria-label="Checks passing" />
              {checks.length > 0 && (
                <div className="flex flex-col gap-1 pt-1">
                  {checks.map((check, i) => (
                    <div
                      key={`${check.name}-${i}`}
                      className="flex items-center gap-2 text-xs"
                    >
                      <CheckStatusIcon
                        status={check.status}
                        conclusion={check.conclusion}
                      />
                      <span className="min-w-0 flex-1 truncate">
                        {check.name}
                      </span>
                      {check.url && (
                        <a
                          href={check.url}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="text-muted-foreground hover:text-foreground"
                          aria-label={`View ${check.name}`}
                        >
                          <ArrowUpRightIcon className="size-3.5" />
                        </a>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </section>

            <Separator />
          </>
        )}

        <section className="flex flex-col gap-2">
          <h3 className="text-xs font-medium text-muted-foreground">
            Assignees
          </h3>
          {summary.assignees.length === 0 ? (
            <p className="text-xs text-muted-foreground">No assignees</p>
          ) : (
            <div className="flex flex-col gap-1.5">
              {summary.assignees.map(assignee => (
                <div
                  key={assignee.login}
                  className="flex items-center gap-2 text-xs"
                >
                  <Avatar className="size-5">
                    <AvatarImage
                      src={assignee.avatarUrl}
                      alt={assignee.login}
                    />
                    <AvatarFallback className="text-[10px]">
                      {assignee.login[0]?.toUpperCase()}
                    </AvatarFallback>
                  </Avatar>
                  <span className="truncate font-medium">{assignee.login}</span>
                </div>
              ))}
            </div>
          )}
        </section>

        <Separator />

        <section className="flex flex-col gap-2">
          <h3 className="text-xs font-medium text-muted-foreground">Labels</h3>
          {summary.labels.length === 0 ? (
            <p className="text-xs text-muted-foreground">No labels assigned</p>
          ) : (
            <div className="flex flex-wrap gap-1.5">
              {summary.labels.map(label => (
                <Badge
                  key={label.name}
                  variant="secondary"
                  className="gap-1.5 text-xs"
                >
                  <span
                    className="size-2 rounded-full"
                    style={{ backgroundColor: `#${label.color}` }}
                  />
                  {label.name}
                </Badge>
              ))}
            </div>
          )}
        </section>

        <Separator />

        <section className="flex flex-col gap-2 rounded-lg border bg-muted/30 p-3">
          <div className="flex items-center gap-2 text-xs font-medium">
            <BrandMark className="size-4" />
            Work on this PR in {BRAND.name}
          </div>
          <p className="text-xs text-muted-foreground">
            {!summary.head.repoFullName ? (
              'The source repository is unavailable.'
            ) : (
              <>
                Boots a machine with{' '}
                <code className="font-mono">{summary.head.ref}</code> checked
                out so {BRAND.name} can run tests, fix issues, and push commits.
              </>
            )}
          </p>
          <Button
            size="sm"
            variant="outline"
            disabled={openingSession || !summary.head.repoFullName}
            onClick={() => onOpenInSession()}
          >
            {openingSession ? <Spinner /> : <PlayIcon />}
            Open in {BRAND.name} session
          </Button>
        </section>
      </div>
    </ScrollArea>
  );
}

export const PrRightPane = memo(function PrRightPane({
  pullRef,
  onClose,
  ...info
}: PrInfoProps & { pullRef: PullRequestRef; onClose: () => void }) {
  const [tab, setTab] = useState<PaneTab>('info');
  const [chatKey, setChatKey] = useState<number | null>(null);

  return (
    <div className="flex h-full min-h-0 flex-col bg-background">
      <div className="flex h-12 shrink-0 items-center gap-1 border-b px-3">
        <Button
          type="button"
          size="sm"
          variant={tab === 'info' ? 'secondary' : 'ghost'}
          className={cn(tab !== 'info' && 'text-muted-foreground')}
          aria-pressed={tab === 'info'}
          onClick={() => setTab('info')}
        >
          Info
        </Button>
        <Button
          type="button"
          size="sm"
          variant={tab === 'chat' ? 'secondary' : 'ghost'}
          className={cn(tab !== 'chat' && 'text-muted-foreground')}
          aria-pressed={tab === 'chat'}
          onClick={() => {
            setChatKey(key => key ?? 0);
            setTab('chat');
          }}
        >
          Chat
        </Button>
        <div className="ml-auto" />
        {tab === 'chat' && (
          <TooltipButton
            label="New PR chat"
            onClick={() => setChatKey(key => (key ?? 0) + 1)}
          >
            <PlusIcon />
          </TooltipButton>
        )}
        <TooltipButton label="Close info and chat" onClick={onClose}>
          <XIcon />
        </TooltipButton>
      </div>

      {tab === 'info' && <PrInfoTab {...info} />}
      {chatKey !== null && (
        <PrChatTab
          key={chatKey}
          visible={tab === 'chat'}
          pullRef={pullRef}
          openingSession={info.openingSession}
          onOpenInSession={
            info.summary.head.repoFullName ? info.onOpenInSession : undefined
          }
        />
      )}
    </div>
  );
});
