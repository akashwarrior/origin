"use client";

import { useCallback, useRef, useState } from "react";
import Link from "next/link";
import {
  ArrowLeftIcon,
  ArrowUpRightIcon,
  ChevronDownIcon,
  CircleAlertIcon,
  FolderTreeIcon,
  LinkIcon,
  PanelRightIcon,
  RefreshCwIcon,
} from "@/components/common/contour";
import { toast } from "sonner";

import { GitHubMark } from "@/components/common/github-mark";
import { LoadingLines, Placeholder } from "@/components/common/states";
import { TooltipButton } from "@/components/common/tooltip-button";
import { PrDiffSection, type PrDiffSectionHandle } from "@/components/review/pr-diff-section";
import { PrFileTreePane } from "@/components/review/pr-file-tree";
import { PrOverview } from "@/components/review/pr-overview";
import { ReviewScrollArea } from "@/components/review/review-scroll-area";
import { PrRightPane } from "@/components/review/pr-right-pane";
import { RightPane } from "@/components/session/right-pane";
import { PageHeader } from "@/components/shell/app-shell";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { Field, FieldContent, FieldDescription, FieldLabel } from "@/components/ui/field";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { Skeleton } from "@/components/ui/skeleton";
import { Spinner } from "@/components/ui/spinner";
import { Textarea } from "@/components/ui/textarea";
import {
  useOpenPullRequestInSession,
  usePullRequestActivity,
  usePullRequestFiles,
  usePullRequestMutations,
  usePullRequestSummary,
} from "@/hooks/use-pull-request-review";
import type { MergeMethod, PullRequestRef, ReviewEvent } from "@/lib/github/pull-request-review";
import { isOpenPull } from "@/lib/github/pull-state";

const EMPTY_VIEWED: string[] = [];

const REVIEW_CHOICES: { value: ReviewEvent; label: string; description: string }[] = [
  { value: "COMMENT", label: "Comment", description: "Submit general feedback without approval." },
  { value: "APPROVE", label: "Approve", description: "Give your approval to merge these changes." },
  {
    value: "REQUEST_CHANGES",
    label: "Request changes",
    description: "Submit feedback that must be addressed before merging.",
  },
];

function ReviewDialog({
  title,
  pendingCount,
  hasPending,
  submitting,
  discarding,
  onSubmit,
  onDiscard,
}: {
  title: string;
  pendingCount: number;
  hasPending: boolean;
  submitting: boolean;
  discarding: boolean;
  onSubmit: (event: ReviewEvent, body: string | null) => void;
  onDiscard: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [body, setBody] = useState("");
  const [event, setEvent] = useState<ReviewEvent>("COMMENT");
  const needsBody = event !== "APPROVE" && !body.trim() && pendingCount === 0;

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger render={<Button size="sm" />}>
        Review
        {pendingCount > 0 && <Badge variant="secondary">{pendingCount}</Badge>}
        <ChevronDownIcon data-icon="inline-end" />
      </DialogTrigger>
      <DialogContent>
        <form
          className="flex flex-col gap-5"
          onSubmit={(formEvent) => {
            formEvent.preventDefault();
            onSubmit(event, body.trim() || null);
            setBody("");
            setEvent("COMMENT");
            setOpen(false);
          }}
        >
          <DialogHeader>
            <DialogTitle>Review {title}</DialogTitle>
            {pendingCount > 0 && (
              <DialogDescription>
                {pendingCount} pending {pendingCount === 1 ? "comment" : "comments"} will be submitted with
                your review.
              </DialogDescription>
            )}
          </DialogHeader>
          <Textarea
            autoFocus
            className="rounded-lg"
            rows={4}
            aria-label="Review summary"
            placeholder="Leave a review summary…"
            value={body}
            onChange={(change) => setBody(change.target.value)}
          />
          <RadioGroup value={event} onValueChange={(value) => setEvent(value as ReviewEvent)}>
            {REVIEW_CHOICES.map((choice) => (
              <Field key={choice.value} orientation="horizontal">
                <RadioGroupItem id={`review-${choice.value}`} value={choice.value} />
                <FieldContent>
                  <FieldLabel htmlFor={`review-${choice.value}`}>{choice.label}</FieldLabel>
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
                disabled={discarding}
                onClick={() => {
                  onDiscard();
                  setOpen(false);
                }}
              >
                Discard pending review
              </Button>
            )}
            <DialogClose render={<Button type="button" variant="outline" />}>Cancel</DialogClose>
            <Button type="submit" disabled={submitting || needsBody}>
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
  const openInSession = useOpenPullRequestInSession();
  const [filesPaneOpen, setFilesPaneOpen] = useState(true);
  const [rightPaneOpen, setRightPaneOpen] = useState(true);
  const scrollContainerRef = useRef<HTMLDivElement>(null);
  const diffSectionRef = useRef<PrDiffSectionHandle>(null);

  const summary = summaryQuery.data;
  const activity = activityQuery.data;
  const viewedFiles = activity?.viewedFiles ?? EMPTY_VIEWED;

  const handleSelectFile = useCallback((path: string) => {
    diffSectionRef.current?.scrollToFile(path);
  }, []);

  const handleCloseFilesPane = useCallback(() => setFilesPaneOpen(false), []);

  const { mutate: mutateSession } = openInSession;
  const openSession = useCallback(
    (prompt?: string) => {
      if (!summary) return;
      mutateSession({ pr: summary, prompt });
    },
    [summary, mutateSession],
  );

  const { mutate: mutateUpdate } = updatePull;
  const handleSaveDescription = useCallback((body: string) => mutateUpdate({ body }), [mutateUpdate]);
  const handleToggleDraft = useCallback((draft: boolean) => mutateUpdate({ draft }), [mutateUpdate]);

  const { mutate: mutateMerge } = mergePull;
  const handleMerge = useCallback(
    (method: MergeMethod) => {
      if (summary) mutateMerge({ method, sha: summary.head.sha });
    },
    [mutateMerge, summary],
  );

  const { mutate: mutateConvComment } = addConversationComment;
  const handleAddComment = useCallback((body: string) => mutateConvComment(body), [mutateConvComment]);

  const { mutate: mutateViewed } = setViewed;
  const handleSetViewed = useCallback(
    (paths: string[], viewed: boolean) => mutateViewed({ paths, viewed }),
    [mutateViewed],
  );

  const { mutate: mutateInlineComment } = createInlineComment;
  const handleCreateComment = useCallback(
    (payload: Parameters<typeof mutateInlineComment>[0]) => mutateInlineComment(payload),
    [mutateInlineComment],
  );

  const { mutate: mutateReply } = replyToComment;
  const handleReply = useCallback(
    (commentId: string, body: string) => mutateReply({ commentId, body }),
    [mutateReply],
  );

  const { mutate: mutateResolve } = resolveThread;
  const handleResolve = useCallback(
    (threadId: string, resolved: boolean) => mutateResolve({ threadId, resolved }),
    [mutateResolve],
  );

  if (summaryQuery.isError) {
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
          <Button size="sm" variant="outline" onClick={() => void summaryQuery.refetch()}>
            <RefreshCwIcon />
            Try again
          </Button>
        </Placeholder>
      </div>
    );
  }

  return (
    <div data-review-workspace="" className="flex h-full min-h-0">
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

      <div className="flex min-w-0 flex-1 flex-col">
        <PageHeader>
          <Button variant="ghost" size="sm" nativeButton={false} render={<Link href="/review" />}>
            <ArrowLeftIcon />
            Pull requests
          </Button>
          <TooltipButton
            label={filesPaneOpen ? "Hide files" : "Show files"}
            aria-expanded={filesPaneOpen}
            className="text-muted-foreground"
            onClick={() => setFilesPaneOpen((open) => !open)}
          >
            <FolderTreeIcon />
          </TooltipButton>
          <span className="truncate text-sm text-muted-foreground max-md:hidden">
            {pullRef.owner} / {pullRef.repo}
          </span>

          <div className="ml-auto flex shrink-0 items-center gap-1">
            <TooltipButton
              label="Copy link"
              className="text-muted-foreground"
              onClick={() =>
                void navigator.clipboard
                  .writeText(window.location.href)
                  .then(() => toast.success("Link copied"))
              }
            >
              <LinkIcon />
            </TooltipButton>
            {summary && (
              <>
                <TooltipButton
                  label="Open on GitHub"
                  className="text-muted-foreground"
                  nativeButton={false}
                  render={<a href={summary.githubUrl} target="_blank" rel="noopener noreferrer" />}
                >
                  <GitHubMark />
                </TooltipButton>
                <Button
                  variant="ghost"
                  size="sm"
                  disabled={openInSession.isPending}
                  onClick={() => openSession()}
                >
                  {openInSession.isPending && <Spinner />}
                  New session
                  <ArrowUpRightIcon data-icon="inline-end" />
                </Button>
                {isOpenPull(summary.state) && (
                  <ReviewDialog
                    title={`${summary.repository.fullName} #${summary.number}`}
                    pendingCount={activity?.pendingReview.commentCount ?? 0}
                    hasPending={activity?.pendingReview.pendingId != null}
                    submitting={submitReview.isPending}
                    discarding={discardReview.isPending}
                    onSubmit={(event, body) => submitReview.mutate({ event, body })}
                    onDiscard={() => discardReview.mutate()}
                  />
                )}
              </>
            )}
            <TooltipButton
              label={rightPaneOpen ? "Hide info and chat" : "Show info and chat"}
              aria-expanded={rightPaneOpen}
              className="text-muted-foreground"
              onClick={() => setRightPaneOpen((open) => !open)}
            >
              <PanelRightIcon />
            </TooltipButton>
          </div>
        </PageHeader>

        <ReviewScrollArea
          viewportRef={scrollContainerRef}
          label="Pull request review"
          contentClassName="mx-auto flex w-full max-w-225 flex-col gap-8 px-6 pt-9 pb-24 md:px-12"
        >
          {summary ? (
            <>
              <PrOverview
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
                key={summary.head.sha}
                reviewFiles={filesQuery}
                scrollContainerRef={scrollContainerRef}
                creatingComment={createInlineComment.isPending}
                replying={replyToComment.isPending}
                resolving={resolveThread.isPending}
                onSetViewed={handleSetViewed}
                onCreateComment={handleCreateComment}
                onReply={handleReply}
                onResolve={handleResolve}
              />
            </>
          ) : (
            <OverviewSkeleton />
          )}
        </ReviewScrollArea>
      </div>

      <RightPane open={rightPaneOpen} expanded={false} initialWidth={380} animate={false}>
        {summary ? (
          <PrRightPane
            pullRef={pullRef}
            summary={summary}
            activity={activity}
            loadingActivity={activityQuery.isPending}
            openingSession={openInSession.isPending}
            onOpenInSession={openSession}
          />
        ) : (
          <div className="p-4">
            <LoadingLines count={4} />
          </div>
        )}
      </RightPane>
    </div>
  );
}
