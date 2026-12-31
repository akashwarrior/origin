'use client';

import { memo, useState } from 'react';
import {
  ArrowRightIcon,
  ArrowUpRightIcon,
  CheckIcon,
  ChevronDownIcon,
  CopyIcon,
  GitBranchIcon,
  GitCommitHorizontalIcon,
  GitMergeIcon,
  MoreHorizontalIcon,
  PencilIcon,
} from '@/components/common/contour';
import { toast } from 'sonner';

import { Markdown } from '@/components/chat/markdown';
import { PrStateBadge, PrStatusIcon } from '@/components/review/pr-badges';
import { PrCommentThread } from '@/components/review/pr-comment-thread';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { LoadingLines } from '@/components/common/states';
import { Spinner } from '@/components/ui/spinner';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Textarea } from '@/components/ui/textarea';
import type {
  MergeMethod,
  PullRequestActivity,
  PullRequestSummary,
} from '@/lib/github/pull-request-review';
import { isOpenPull } from '@/lib/github/pull-state';
import { timeAgo } from '@/lib/sessions/time';
import { cn } from '@/lib/utils';

type OverviewTab = 'description' | 'discussion' | 'commits';

const MERGE_LABELS: Record<MergeMethod, string> = {
  squash: 'Squash and merge',
  merge: 'Create a merge commit',
  rebase: 'Rebase and merge',
};

function PrActionBar({
  summary,
  activity,
  updating,
  merging,
  onToggleDraft,
  onMerge,
}: {
  summary: PullRequestSummary;
  activity: PullRequestActivity | undefined;
  updating: boolean;
  merging: boolean;
  onToggleDraft: (draft: boolean) => void;
  onMerge: (method: MergeMethod) => void;
}) {
  const [mergeMethod, setMergeMethod] = useState<MergeMethod>('squash');
  const [confirmMerge, setConfirmMerge] = useState(false);

  const open = isOpenPull(summary.state);
  const draft = summary.state === 'DRAFT';
  const conflicted = activity?.mergeable === 'CONFLICTING';
  const canUpdate = activity?.viewerCanUpdate ?? false;

  return (
    <>
      <div className="flex flex-wrap items-center gap-2 rounded-xl border bg-card px-3.5 py-2.5">
        <PrStateBadge state={summary.state} />
        {open && conflicted && (
          <span className="text-xs text-destructive">Has merge conflicts</span>
        )}
        {summary.mergedAt && (
          <span className="text-xs text-muted-foreground">
            Merged {timeAgo(summary.mergedAt)}
          </span>
        )}

        <div className="ml-auto flex items-center gap-1.5">
          {summary.state === 'OPEN' && canUpdate && (
            <DropdownMenu>
              <DropdownMenuTrigger
                render={
                  <Button
                    type="button"
                    size="icon-sm"
                    variant="ghost"
                    aria-label="Pull request state options"
                  />
                }
              >
                <MoreHorizontalIcon />
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="w-52">
                <DropdownMenuItem
                  disabled={updating}
                  onClick={() => onToggleDraft(true)}
                >
                  Convert to draft
                </DropdownMenuItem>
                <DropdownMenuRadioGroup
                  value={mergeMethod}
                  onValueChange={value => setMergeMethod(value as MergeMethod)}
                >
                  {(Object.keys(MERGE_LABELS) as MergeMethod[]).map(method => (
                    <DropdownMenuRadioItem key={method} value={method}>
                      {MERGE_LABELS[method]}
                    </DropdownMenuRadioItem>
                  ))}
                </DropdownMenuRadioGroup>
              </DropdownMenuContent>
            </DropdownMenu>
          )}

          {draft && (
            <Button
              size="sm"
              disabled={updating || !canUpdate}
              onClick={() => onToggleDraft(false)}
            >
              {updating && <Spinner />}
              Mark ready for review
            </Button>
          )}

          {summary.state === 'OPEN' && (
            <Button
              size="sm"
              disabled={merging || conflicted}
              onClick={() => setConfirmMerge(true)}
            >
              {merging ? <Spinner /> : <GitMergeIcon />}
              {MERGE_LABELS[mergeMethod]}
            </Button>
          )}
        </div>
      </div>

      <AlertDialog open={confirmMerge} onOpenChange={setConfirmMerge}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              Merge pull request #{summary.number}?
            </AlertDialogTitle>
            <AlertDialogDescription>
              {MERGE_LABELS[mergeMethod]}:{' '}
              <code className="font-mono text-xs">
                {summary.head.ref} @ {summary.head.sha.slice(0, 7)}
              </code>{' '}
              into <code className="font-mono text-xs">{summary.base.ref}</code>
              .
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel variant="outline" disabled={merging}>
              Cancel
            </AlertDialogCancel>
            <AlertDialogAction
              disabled={merging}
              onClick={() => {
                onMerge(mergeMethod);
                setConfirmMerge(false);
              }}
            >
              {merging ? 'Merging…' : 'Confirm merge'}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}

function BranchPill({ name }: { name: string }) {
  return (
    <Button
      variant="secondary"
      size="xs"
      onClick={() =>
        void navigator.clipboard
          .writeText(name)
          .then(() => toast.success('Branch name copied'))
      }
      className="max-w-full gap-1.5 font-mono font-normal"
      title={`Copy ${name}`}
    >
      <span className="truncate">{name}</span>
      <CopyIcon className="size-3 shrink-0 text-muted-foreground" />
    </Button>
  );
}

const VERDICT_LABEL = {
  approved: { text: 'Approved', tone: 'bg-chart-2/15 text-chart-2' },
  'changes-requested': {
    text: 'Changes requested',
    tone: 'bg-destructive/15 text-destructive',
  },
  commented: { text: 'Commented', tone: 'bg-muted text-muted-foreground' },
  dismissed: { text: 'Dismissed', tone: 'bg-muted text-muted-foreground' },
} as const;

export const PrOverview = memo(function PrOverview({
  summary,
  activity,
  loadingActivity,
  updating,
  merging,
  addingComment,
  replying,
  resolving,
  onSaveDescription,
  onToggleDraft,
  onMerge,
  onAddComment,
  onReply,
  onResolve,
  onSelectFile,
  indexByPath,
}: {
  summary: PullRequestSummary;
  activity: PullRequestActivity | undefined;
  loadingActivity: boolean;
  updating: boolean;
  merging: boolean;
  addingComment: boolean;
  replying: boolean;
  resolving: boolean;
  onSaveDescription: (body: string, onSuccess: () => void) => void;
  onToggleDraft: (draft: boolean) => void;
  onMerge: (method: MergeMethod) => void;
  onAddComment: (body: string, onSuccess: () => void) => void;
  onReply: (commentId: string, body: string, onSuccess: () => void) => void;
  onResolve: (threadId: string, resolved: boolean) => void;
  onSelectFile: (path: string) => void;
  indexByPath: ReadonlyMap<string, number>;
}) {
  const [tab, setTab] = useState<OverviewTab>('description');
  const [editingDescription, setEditingDescription] = useState(false);
  const [descriptionDraft, setDescriptionDraft] = useState(summary.body);
  const [expandedDescription, setExpandedDescription] = useState(false);
  const [commentText, setCommentText] = useState('');

  const discussionCount = summary.stats.comments + summary.stats.reviewComments;
  const longDescription =
    summary.body.length > 900 || summary.body.split('\n').length > 14;
  const canUpdate = activity?.viewerCanUpdate ?? false;

  const feed =
    tab === 'discussion' && activity
      ? [
          ...activity.comments.map(c => ({
            kind: 'comment' as const,
            at: c.createdAt,
            item: c,
          })),
          ...activity.reviews.map(r => ({
            kind: 'review' as const,
            at: r.submittedAt,
            item: r,
          })),
          ...activity.threads.map(t => ({
            kind: 'thread' as const,
            at: t.comments[0]?.createdAt ?? summary.createdAt,
            item: t,
          })),
        ].sort((a, b) => new Date(a.at).getTime() - new Date(b.at).getTime())
      : [];

  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-col gap-2">
        <div className="flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
          <PrStatusIcon state={summary.state} />
          {summary.repository.fullName} #{summary.number}
          <PrStateBadge state={summary.state} />
        </div>
        <h1 className="text-2xl font-semibold tracking-tight text-balance">
          {summary.title}
        </h1>
        <div className="flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
          {summary.author && (
            <span className="flex items-center gap-1.5">
              <Avatar size="sm">
                <AvatarImage src={summary.author.avatarUrl} alt="" />
                <AvatarFallback>
                  {summary.author.login[0]?.toUpperCase()}
                </AvatarFallback>
              </Avatar>
              {summary.author.login}
            </span>
          )}
          <span>· {timeAgo(summary.createdAt)}</span>
          <GitBranchIcon className="ml-1 size-3.5" />
          <BranchPill name={summary.head.ref} />
          <ArrowRightIcon className="size-3.5" />
          <BranchPill name={summary.base.ref} />
        </div>
      </div>

      <PrActionBar
        key={summary.head.sha}
        summary={summary}
        activity={activity}
        updating={updating}
        merging={merging}
        onToggleDraft={onToggleDraft}
        onMerge={onMerge}
      />

      <Tabs
        value={tab}
        onValueChange={value => setTab(value as OverviewTab)}
        className="gap-3"
      >
        <TabsList variant="line">
          <TabsTrigger value="description">Description</TabsTrigger>
          <TabsTrigger value="discussion">
            Discussion
            <span className="text-xs text-muted-foreground tabular-nums">
              {discussionCount}
            </span>
          </TabsTrigger>
          <TabsTrigger value="commits">
            Commits
            <span className="text-xs text-muted-foreground tabular-nums">
              {summary.stats.commits}
            </span>
          </TabsTrigger>
        </TabsList>

        <TabsContent value="description">
          <div className="relative rounded-xl border bg-card p-4">
            <div className="mb-2 flex items-center justify-between gap-2">
              <span className="text-xs font-medium text-muted-foreground">
                Description
              </span>
              {canUpdate && !editingDescription && (
                <Button
                  type="button"
                  size="xs"
                  variant="ghost"
                  className="text-muted-foreground"
                  onClick={() => {
                    setDescriptionDraft(summary.body);
                    setEditingDescription(true);
                  }}
                >
                  <PencilIcon />
                  Edit description
                </Button>
              )}
            </div>
            {editingDescription ? (
              <form
                className="flex flex-col gap-2.5"
                onSubmit={event => {
                  event.preventDefault();
                  if (!updating) {
                    onSaveDescription(descriptionDraft, () =>
                      setEditingDescription(false),
                    );
                  }
                }}
              >
                <Textarea
                  autoFocus
                  readOnly={updating}
                  value={descriptionDraft}
                  onChange={event => setDescriptionDraft(event.target.value)}
                  rows={8}
                  className="font-mono text-xs"
                />
                <div className="flex justify-end gap-2">
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    disabled={updating}
                    onClick={() => setEditingDescription(false)}
                  >
                    Cancel
                  </Button>
                  <Button type="submit" size="sm" disabled={updating}>
                    {updating && <Spinner />}
                    Save
                  </Button>
                </div>
              </form>
            ) : summary.body.trim() ? (
              <div className="relative">
                <div
                  className={cn(
                    'text-sm',
                    longDescription &&
                      !expandedDescription &&
                      'max-h-56 overflow-hidden',
                  )}
                >
                  <Markdown mode="static">{summary.body}</Markdown>
                </div>
                {longDescription && (
                  <div
                    className={cn(
                      'flex justify-center pt-2',
                      !expandedDescription &&
                        'absolute inset-x-0 bottom-0 bg-gradient-to-t from-card via-card/90 to-transparent pt-10',
                    )}
                  >
                    <Button
                      type="button"
                      size="xs"
                      variant="secondary"
                      onClick={() => setExpandedDescription(value => !value)}
                    >
                      {expandedDescription ? 'Show less' : 'Read more'}
                      <ChevronDownIcon
                        className={cn(
                          'transition-transform',
                          expandedDescription && 'rotate-180',
                        )}
                      />
                    </Button>
                  </div>
                )}
              </div>
            ) : (
              <p className="text-sm text-muted-foreground">
                No description provided.
              </p>
            )}
          </div>
        </TabsContent>

        <TabsContent value="discussion">
          <div className="flex flex-col gap-3">
            {activity?.hasEarlierDiscussion && (
              <p className="text-sm text-muted-foreground">
                Showing up to the last 50 conversation comments and 50 reviews,
                plus inline threads.{' '}
                <a
                  href={summary.githubUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="underline"
                >
                  View earlier discussion on GitHub
                </a>
              </p>
            )}
            {loadingActivity && !activity ? (
              <div className="rounded-xl border p-2">
                <LoadingLines count={4} />
              </div>
            ) : !activity ? null : feed.length === 0 &&
              !activity.hasEarlierDiscussion ? (
              <p className="rounded-xl border border-dashed p-6 text-center text-sm text-muted-foreground">
                No discussion yet. Leave a comment below or click any diff line
                to start an inline thread.
              </p>
            ) : (
              feed.map((entry, idx) => {
                if (entry.kind !== 'thread') {
                  const { id, author, body } = entry.item;
                  const verdict =
                    entry.kind === 'review' ? entry.item.verdict : null;
                  const meta = verdict && VERDICT_LABEL[verdict];
                  return (
                    <div
                      key={`${verdict ? 'r' : 'c'}-${id}`}
                      className="flex gap-2.5 rounded-xl border bg-card p-3.5"
                    >
                      <Avatar className="mt-0.5 size-6 shrink-0">
                        <AvatarImage
                          src={author?.avatarUrl}
                          alt={author?.login ?? ''}
                        />
                        <AvatarFallback className="text-[10px]">
                          {(author?.login ?? '?').charAt(0).toUpperCase()}
                        </AvatarFallback>
                      </Avatar>
                      <div
                        className={cn(
                          'flex min-w-0 flex-1 flex-col',
                          verdict ? 'gap-1.5' : 'gap-1',
                        )}
                      >
                        <div
                          className={cn(
                            'flex items-center gap-2 text-xs',
                            verdict && 'flex-wrap',
                          )}
                        >
                          <span className="font-medium">
                            {author?.login ?? 'ghost'}
                          </span>
                          {meta && (
                            <Badge variant="secondary" className={meta.tone}>
                              {verdict === 'approved' && (
                                <CheckIcon className="size-3" />
                              )}
                              {meta.text}
                            </Badge>
                          )}
                          <span className="text-muted-foreground">
                            {timeAgo(entry.at)}
                          </span>
                        </div>
                        {(!verdict || body.trim()) && (
                          <div className="text-sm">
                            <Markdown mode="static">{body}</Markdown>
                          </div>
                        )}
                      </div>
                    </div>
                  );
                }
                const t = entry.item;
                return (
                  <PrCommentThread
                    key={`t-${t.id ?? idx}`}
                    thread={t}
                    replying={replying}
                    resolving={resolving}
                    onReply={onReply}
                    onResolve={onResolve}
                    anchor={
                      t.line == null || !indexByPath.has(t.path) ? (
                        <a
                          className="truncate font-mono underline"
                          href={t.comments[0]?.githubUrl ?? summary.githubUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                        >
                          {t.path}
                        </a>
                      ) : (
                        <Button
                          variant="link"
                          size="xs"
                          onClick={() => onSelectFile(t.path)}
                          className="h-auto min-w-0 px-0 font-mono text-foreground underline"
                        >
                          {t.path}:{t.line}
                        </Button>
                      )
                    }
                  />
                );
              })
            )}

            <form
              className="flex flex-col gap-2 rounded-xl border bg-card p-3.5"
              onSubmit={event => {
                event.preventDefault();
                const text = commentText.trim();
                if (!text || addingComment) {
                  return;
                }
                onAddComment(text, () =>
                  setCommentText(current =>
                    current === commentText ? '' : current,
                  ),
                );
              }}
            >
              <Textarea
                value={commentText}
                onChange={event => setCommentText(event.target.value)}
                placeholder="Add a comment to this pull request…"
                rows={3}
                className="text-sm"
              />
              <div className="flex justify-end">
                <Button
                  type="submit"
                  size="sm"
                  disabled={addingComment || !commentText.trim()}
                >
                  {addingComment && <Spinner />}
                  Comment
                </Button>
              </div>
            </form>
          </div>
        </TabsContent>

        <TabsContent value="commits">
          {activity && activity.commits.length < summary.stats.commits && (
            <p className="mb-2 text-sm text-muted-foreground">
              Showing the last {activity.commits.length} of{' '}
              {summary.stats.commits} commits.{' '}
              <a
                className="underline"
                href={`${summary.githubUrl}/commits`}
                target="_blank"
                rel="noopener noreferrer"
              >
                View all on GitHub
              </a>
            </p>
          )}
          <div className="overflow-hidden rounded-xl border bg-card">
            {loadingActivity && !activity ? (
              <LoadingLines count={4} />
            ) : (
              activity?.commits.map(commit => (
                <div
                  key={commit.sha}
                  className="flex items-center gap-3 border-b px-3.5 py-2.5 text-sm last:border-b-0"
                >
                  <GitCommitHorizontalIcon className="size-4 shrink-0 text-muted-foreground" />
                  <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                    <span className="truncate font-medium">
                      {commit.messageHeadline}
                    </span>
                    <span className="text-xs text-muted-foreground">
                      {commit.author?.login ?? commit.authorName ?? 'unknown'} ·{' '}
                      {timeAgo(commit.committedDate)}
                    </span>
                  </div>
                  <Button
                    size="xs"
                    variant="outline"
                    className="font-mono"
                    nativeButton={false}
                    render={
                      <a
                        href={commit.url}
                        target="_blank"
                        rel="noopener noreferrer"
                      />
                    }
                  >
                    {commit.shortSha}
                    <ArrowUpRightIcon />
                  </Button>
                </div>
              ))
            )}
          </div>
        </TabsContent>
      </Tabs>
    </div>
  );
});
