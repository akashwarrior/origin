'use client';

import { useCallback, useLayoutEffect, useRef, useState } from 'react';
import Link from 'next/link';
import {
  ArrowLeftIcon,
  ArrowUpRightIcon,
  ChevronDownIcon,
  CircleAlertIcon,
  FolderTreeIcon,
  LinkIcon,
  PanelRightIcon,
  RefreshCwIcon,
  XIcon,
} from '@/components/common/contour';
import { toast } from 'sonner';

import { GitHubMark } from '@/components/common/github-mark';
import { LoadingLines, Placeholder } from '@/components/common/states';
import { TooltipButton } from '@/components/common/tooltip-button';
import { CommentDrafts } from '@/components/review/pr-comment-thread';
import {
  PrDiffSection,
  type PrDiffSectionHandle,
} from '@/components/review/pr-diff-section';
import { PrFileTreePane } from '@/components/review/pr-file-tree';
import { PrOverview } from '@/components/review/pr-overview';
import { ReviewScrollArea } from '@/components/review/review-scroll-area';
import { PrRightPane } from '@/components/review/pr-right-pane';
import { RightPane } from '@/components/session/right-pane';
import { PageHeader } from '@/components/shell/page-header';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from '@/components/ui/dialog';
import {
  Field,
  FieldContent,
  FieldDescription,
  FieldLabel,
} from '@/components/ui/field';
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group';
import { Skeleton } from '@/components/ui/skeleton';
import { Spinner } from '@/components/ui/spinner';
import { Textarea } from '@/components/ui/textarea';
import {
  useOpenPullRequestInSession,
  usePullRequestActivity,
  usePullRequestFiles,
  usePullRequestMutations,
  usePullRequestSummary,
} from '@/hooks/use-pull-request-review';
import type {
  MergeMethod,
  PullRequestRef,
  ReviewEvent,
} from '@/lib/github/pull-request-review';
import { isOpenPull } from '@/lib/github/pull-state';

const EMPTY_VIEWED: string[] = [];

const REVIEW_CHOICES: {
  value: ReviewEvent;
  label: string;
  description: string;
}[] = [
  {
    value: 'COMMENT',
    label: 'Comment',
    description: 'Submit general feedback without approval.',
  },
  {
    value: 'APPROVE',
    label: 'Approve',
    description: 'Give your approval to merge these changes.',
  },
  {
    value: 'REQUEST_CHANGES',
    label: 'Request changes',
    description: 'Submit feedback that must be addressed before merging.',
  },
];

function ReviewDialog({
  title,
  disabled,
  headSha,
  pendingCount,
  hasPending,
  submitting,
  discarding,
  onSubmit,
  onDiscard,
}: {
  title: string;
  disabled: boolean;
  headSha: string;
  pendingCount: number;
  hasPending: boolean;
  submitting: boolean;
  discarding: boolean;
  onSubmit: (
    event: ReviewEvent,
    body: string | null,
    onSuccess: () => void,
  ) => void;
  onDiscard: (onSuccess: () => void) => void;
}) {
  const [openedAt, setOpenedAt] = useState<string | null>(null);
  const changed = openedAt !== null && openedAt !== headSha;
  const busy = submitting || discarding;
  const [body, setBody] = useState('');
  const [event, setEvent] = useState<ReviewEvent>('COMMENT');
  const needsBody = event !== 'APPROVE' && !body.trim() && pendingCount === 0;

  return (
    <Dialog
      open={openedAt !== null}
      onOpenChange={open => setOpenedAt(open ? headSha : null)}
    >
      <DialogTrigger disabled={disabled || busy} render={<Button size="sm" />}>
        Review
        {pendingCount > 0 && <Badge variant="secondary">{pendingCount}</Badge>}
        <ChevronDownIcon data-icon="inline-end" />
      </DialogTrigger>
      <DialogContent>
        <form
          className="flex flex-col gap-5"
          onSubmit={formEvent => {
            formEvent.preventDefault();
            if (changed || disabled || busy || needsBody) {
              return;
            }
            onSubmit(event, body.trim() || null, () => {
              setBody('');
              setEvent('COMMENT');
              setOpenedAt(null);
            });
          }}
        >
          <DialogHeader>
            <DialogTitle>Review {title}</DialogTitle>
            {changed && (
              <DialogDescription>
                The branch changed. Check the new changes before reopening this
                review.
              </DialogDescription>
            )}
            {disabled && (
              <DialogDescription>
                Wait for the pending review to load before submitting.
              </DialogDescription>
            )}
            {pendingCount > 0 && (
              <DialogDescription>
                {pendingCount} pending{' '}
                {pendingCount === 1 ? 'comment' : 'comments'} will be submitted
                with your review.
              </DialogDescription>
            )}
          </DialogHeader>
          <Textarea
            autoFocus
            readOnly={busy}
            className="rounded-lg"
            rows={4}
            aria-label="Review summary"
            placeholder="Leave a review summary…"
            value={body}
            onChange={change => setBody(change.target.value)}
          />
          <RadioGroup
            disabled={busy}
            value={event}
            onValueChange={value => setEvent(value as ReviewEvent)}
          >
            {REVIEW_CHOICES.map(choice => (
              <Field key={choice.value} orientation="horizontal">
                <RadioGroupItem
                  id={`review-${choice.value}`}
                  value={choice.value}
                />
                <FieldContent>
                  <FieldLabel htmlFor={`review-${choice.value}`}>
                    {choice.label}
                  </FieldLabel>
                  <FieldDescription>{choice.description}</FieldDescription>
                </FieldContent>
              </Field>
            ))}
          </RadioGroup>
          <DialogFooter>
            {hasPending && (
              <Button
                type="button"
                variant="ghost"
                className="mr-auto text-destructive"
                disabled={busy || disabled}
                onClick={() => onDiscard(() => setOpenedAt(null))}
              >
                Discard pending review
              </Button>
            )}
            <DialogClose render={<Button type="button" variant="outline" />}>
              Cancel
            </DialogClose>
            <Button
              type="submit"
              disabled={disabled || changed || busy || needsBody}
            >
              {submitting && <Spinner />}
              Submit review
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function OverviewSkeleton() {
  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-col gap-2.5">
        <Skeleton className="h-7 w-2/3" />
        <Skeleton className="h-4 w-72" />
        <div className="flex gap-2">
          <Skeleton className="h-6 w-24" />
          <Skeleton className="h-6 w-48" />
        </div>
      </div>
      <Skeleton className="h-12 w-full rounded-xl" />
      <Skeleton className="h-32 w-full rounded-xl" />
    </div>
  );
}

export function ReviewWorkspace({ pullRef }: { pullRef: PullRequestRef }) {
  // File pages belong to the revision being reviewed.
  const summaryQuery = usePullRequestSummary(pullRef);
  const activityQuery = usePullRequestActivity(pullRef);
  const filesQuery = usePullRequestFiles(pullRef, summaryQuery.data);
  const {
    setViewed,
    addConversationComment,
    createInlineComment,
    replyToComment,
    resolveThread,
    submitReview,
    discardReview,
    updatePull,
    mergePull,
  } = usePullRequestMutations(pullRef);
  const { open: openInSession, isPending: openingSession } =
    useOpenPullRequestInSession();
  const workspaceRef = useRef<HTMLDivElement>(null);
  const splitRef = useRef<HTMLDivElement>(null);
  const [filesOpen, setFilesPaneOpen] = useState<boolean | null>(null);
  const [infoOpen, setRightPaneOpen] = useState<boolean | null>(null);
  const [wide, setWide] = useState(false);
  const [split, setSplit] = useState(false);
  const filesPaneOpen = filesOpen ?? wide;
  const rightPaneOpen = infoOpen ?? split;
  const scrollContainerRef = useRef<HTMLDivElement>(null);
  const diffSectionRef = useRef<PrDiffSectionHandle>(null);

  const summary = summaryQuery.data;
  const activity = activityQuery.data;
  const viewedFiles = activity?.viewedFiles ?? EMPTY_VIEWED;
  const activityReady = activityQuery.isSuccess;
  const { refetch: refetchActivity } = activityQuery;
  const retryActivity = useCallback(
    () => void refetchActivity(),
    [refetchActivity],
  );
  const failed = summaryQuery.isError && !summary;

  // The shell sidebar and file tree both reduce the space available for a split.
  useLayoutEffect(() => {
    const workspace = workspaceRef.current;
    const main = splitRef.current;
    if (!workspace || !main) {
      return;
    }
    const measure = () => {
      setWide(workspace.clientWidth >= 780);
      setSplit(main.clientWidth >= 780);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(workspace);
    observer.observe(main);
    return () => observer.disconnect();
  }, [failed]);

  const handleSelectFile = useCallback(
    (path: string) => {
      diffSectionRef.current?.scrollToFile(path);
      if (!wide) {
        setFilesPaneOpen(false);
      }
    },
    [wide],
  );

  const handleCloseFilesPane = useCallback(() => setFilesPaneOpen(false), []);

  const closeInfo = useCallback(() => setRightPaneOpen(false), []);
  const openSession = useCallback(
    (prompt?: string) => {
      if (!summary) {
        return;
      }
      openInSession(summary, prompt);
    },
    [summary, openInSession],
  );

  const { mutate: mutateUpdate } = updatePull;
  const handleSaveDescription = useCallback(
    (body: string, onSuccess: () => void) =>
      mutateUpdate({ body }, { onSuccess }),
    [mutateUpdate],
  );
  const handleToggleDraft = useCallback(
    (draft: boolean) => mutateUpdate({ draft }),
    [mutateUpdate],
  );

  const { mutate: mutateMerge } = mergePull;
  const handleMerge = useCallback(
    (method: MergeMethod) => {
      if (summary) {
        mutateMerge({ method, sha: summary.head.sha });
      }
    },
    [mutateMerge, summary],
  );

  const { mutate: mutateConvComment } = addConversationComment;
  const handleAddComment = useCallback(
    (body: string, onSuccess: () => void) =>
      mutateConvComment(body, { onSuccess }),
    [mutateConvComment],
  );

  const { mutate: mutateViewed } = setViewed;
  const handleSetViewed = useCallback(
    (paths: string[], viewed: boolean) => mutateViewed({ paths, viewed }),
    [mutateViewed],
  );

  const { mutate: mutateInlineComment } = createInlineComment;
  const handleCreateComment = useCallback(
    (
      payload: Parameters<typeof mutateInlineComment>[0],
      onSuccess: () => void,
    ) => mutateInlineComment(payload, { onSuccess }),
    [mutateInlineComment],
  );

  const { mutate: mutateReply } = replyToComment;
  const handleReply = useCallback(
    (commentId: string, body: string, onSuccess: () => void) =>
      mutateReply({ commentId, body }, { onSuccess }),
    [mutateReply],
  );

  const { mutate: mutateResolve } = resolveThread;
  const handleResolve = useCallback(
    (threadId: string, resolved: boolean) =>
      mutateResolve({ threadId, resolved }),
    [mutateResolve],
  );

  if (failed) {
    return (
      <div className="flex h-full min-h-0 flex-col">
        <PageHeader>
          <span className="font-mono text-sm">
            {pullRef.owner}/{pullRef.repo}#{pullRef.number}
          </span>
        </PageHeader>
        <Placeholder
          icon={CircleAlertIcon}
          title="Could not load pull request"
          description={summaryQuery.error.message}
        >
          <Button
            size="sm"
            variant="outline"
            onClick={() => void summaryQuery.refetch()}
          >
            <RefreshCwIcon />
            Try again
          </Button>
        </Placeholder>
      </div>
    );
  }

  return (
    <div
      ref={workspaceRef}
      data-review-workspace=""
      className="flex h-full min-h-0"
    >
      <PrFileTreePane
        open={filesPaneOpen}
        pullRef={pullRef}
        reviewFiles={filesQuery}
        viewedFiles={viewedFiles}
        totalCount={summary?.stats.changedFiles ?? 0}
        loading={!summary}
        onSelectFile={handleSelectFile}
        onClose={handleCloseFilesPane}
      />

      <div
        ref={splitRef}
        className="@container/split relative flex min-w-0 flex-1"
      >
        <div className="flex min-w-0 flex-1 flex-col">
          <PageHeader className="@container/review-header gap-1 px-2">
            <Button
              variant="ghost"
              size="sm"
              aria-label="Pull requests"
              nativeButton={false}
              render={<Link href="/review" />}
            >
              <ArrowLeftIcon />
              <span className="@max-[620px]/review-header:hidden">
                Pull requests
              </span>
            </Button>
            <TooltipButton
              label={filesPaneOpen ? 'Hide files' : 'Show files'}
              aria-expanded={filesPaneOpen}
              className="text-muted-foreground"
              onClick={() => setFilesPaneOpen(!filesPaneOpen)}
            >
              <FolderTreeIcon />
            </TooltipButton>
            <span className="truncate text-sm text-muted-foreground max-md:hidden">
              {pullRef.owner} / {pullRef.repo}
            </span>

            <div className="ml-auto flex shrink-0 items-center gap-1">
              <TooltipButton
                label="Copy link"
                className="text-muted-foreground @max-[460px]/review-header:hidden"
                onClick={() =>
                  void navigator.clipboard
                    .writeText(window.location.href)
                    .then(() => toast.success('Link copied'))
                }
              >
                <LinkIcon />
              </TooltipButton>
              {summary && (
                <>
                  <TooltipButton
                    label="Open on GitHub"
                    className="text-muted-foreground @max-[380px]/review-header:hidden"
                    nativeButton={false}
                    render={
                      <a
                        href={summary.githubUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                      />
                    }
                  >
                    <GitHubMark />
                  </TooltipButton>
                  <Button
                    variant="ghost"
                    size="sm"
                    aria-label="New session"
                    disabled={openingSession || !summary.head.repoFullName}
                    onClick={() => openSession()}
                  >
                    {openingSession && <Spinner />}
                    <span className="@max-[540px]/review-header:hidden">
                      New session
                    </span>
                    <ArrowUpRightIcon data-icon="inline-end" />
                  </Button>
                  {isOpenPull(summary.state) && (
                    <ReviewDialog
                      title={`${summary.repository.fullName} #${summary.number}`}
                      disabled={
                        !activityReady ||
                        activityQuery.isFetching ||
                        createInlineComment.isPending
                      }
                      headSha={summary.head.sha}
                      pendingCount={activity?.pendingReview.commentCount ?? 0}
                      hasPending={activity?.pendingReview.pendingId != null}
                      submitting={submitReview.isPending}
                      discarding={discardReview.isPending}
                      onSubmit={(event, body, onSuccess) =>
                        submitReview.mutate(
                          { event, body, commitSha: summary.head.sha },
                          { onSuccess },
                        )
                      }
                      onDiscard={onSuccess =>
                        discardReview.mutate(undefined, { onSuccess })
                      }
                    />
                  )}
                </>
              )}
              <TooltipButton
                label={
                  rightPaneOpen ? 'Hide info and chat' : 'Show info and chat'
                }
                aria-expanded={rightPaneOpen}
                className="text-muted-foreground"
                onClick={() => setRightPaneOpen(!rightPaneOpen)}
              >
                <PanelRightIcon />
              </TooltipButton>
            </div>
          </PageHeader>

          {(summaryQuery.isError || activityQuery.isError) && (
            <div
              role="alert"
              className="flex items-center gap-3 border-b px-4 py-2 text-sm"
            >
              <span className="min-w-0 flex-1">
                {summaryQuery.isError
                  ? 'Couldn’t refresh the pull request.'
                  : 'Couldn’t load checks and discussion.'}{' '}
                {(summaryQuery.error ?? activityQuery.error)?.message}
              </span>
              <Button
                size="xs"
                variant="outline"
                onClick={() => {
                  if (summaryQuery.isError) {
                    void summaryQuery.refetch();
                  }
                  if (activityQuery.isError) {
                    retryActivity();
                  }
                }}
              >
                Retry
              </Button>
            </div>
          )}
          {createInlineComment.isError &&
            summary &&
            createInlineComment.variables.commitSha !== summary.head.sha && (
              <div
                role="alert"
                className="flex items-center gap-3 border-b px-4 py-2 text-sm"
              >
                <details className="min-w-0 flex-1">
                  <summary className="cursor-pointer">
                    The PR changed. Show your unsent comment on{' '}
                    {createInlineComment.variables.path}:
                    {createInlineComment.variables.line}
                  </summary>
                  <p className="mt-2 max-h-32 overflow-auto whitespace-pre-wrap wrap-anywhere select-all">
                    {createInlineComment.variables.body}
                  </p>
                </details>
                <Button
                  size="xs"
                  variant="outline"
                  onClick={createInlineComment.reset}
                >
                  Dismiss
                </Button>
              </div>
            )}
          <ReviewScrollArea
            viewportRef={scrollContainerRef}
            label="Pull request review"
            contentClassName="mx-auto flex w-full max-w-225 flex-col gap-8 px-6 pt-9 pb-24 md:px-12"
          >
            {summary ? (
              <CommentDrafts>
                <PrOverview
                  indexByPath={filesQuery.indexByPath}
                  summary={summary}
                  activity={activity}
                  loadingActivity={activityQuery.isPending}
                  updating={updatePull.isPending}
                  merging={mergePull.isPending}
                  addingComment={addConversationComment.isPending}
                  replying={replyToComment.isPending}
                  resolving={resolveThread.isPending}
                  onSaveDescription={handleSaveDescription}
                  onToggleDraft={handleToggleDraft}
                  onMerge={handleMerge}
                  onAddComment={handleAddComment}
                  onReply={handleReply}
                  onResolve={handleResolve}
                  onSelectFile={handleSelectFile}
                />

                <PrDiffSection
                  handleRef={diffSectionRef}
                  pullRef={pullRef}
                  summary={summary}
                  activity={activity}
                  key={`${summary.base.sha}:${summary.head.sha}`}
                  reviewFiles={filesQuery}
                  scrollContainerRef={scrollContainerRef}
                  settingViewed={!activityReady || setViewed.isPending}
                  creatingComment={
                    !activityReady ||
                    createInlineComment.isPending ||
                    submitReview.isPending ||
                    discardReview.isPending
                  }
                  replying={replyToComment.isPending}
                  resolving={resolveThread.isPending}
                  onSetViewed={handleSetViewed}
                  onCreateComment={handleCreateComment}
                  onReply={handleReply}
                  onResolve={handleResolve}
                />
              </CommentDrafts>
            ) : (
              <OverviewSkeleton />
            )}
          </ReviewScrollArea>
        </div>

        <RightPane
          persistWidth={false}
          open={rightPaneOpen}
          expanded={false}
          initialWidth={380}
          animate={false}
        >
          {summary ? (
            <PrRightPane
              onClose={closeInfo}
              activityFailed={activityQuery.isError}
              onRetry={retryActivity}
              pullRef={pullRef}
              summary={summary}
              activity={activity}
              loadingActivity={activityQuery.isPending}
              openingSession={openingSession}
              onOpenInSession={openSession}
            />
          ) : (
            <div className="p-4">
              <TooltipButton label="Close info and chat" onClick={closeInfo}>
                <XIcon />
              </TooltipButton>
              <LoadingLines count={4} />
            </div>
          )}
        </RightPane>
      </div>
    </div>
  );
}
