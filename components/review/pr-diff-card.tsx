"use client";

import { memo, useCallback, useEffect, useMemo, useState, type ReactNode, type RefObject } from "react";
import { processFile, Virtualizer, type DiffLineAnnotation, type SelectedLineRange } from "@pierre/diffs";
import { FileDiff, VirtualizerContext, WorkerPoolContext, useVirtualizer } from "@pierre/diffs/react";
import { getOrCreateWorkerPoolSingleton, type WorkerPoolManager } from "@pierre/diffs/worker";
import {
  ArrowUpRightIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  CopyIcon,
  UnfoldVerticalIcon,
} from "@/components/common/contour";
import { toast } from "sonner";

import { TooltipButton } from "@/components/common/tooltip-button";
import { Label } from "@/components/ui/label";
import { FileTypeIcon } from "@/components/session/code-workspace";
import { PrCommentComposer, PrCommentThread } from "@/components/review/pr-comment-thread";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { usePullRequestFileContent } from "@/hooks/use-pull-request-review";
import {
  enrichWithContents,
  expandableFilePath,
  patchLineText,
  toGitPatch,
  type PullRequestFile,
  type PullRequestRef,
  type ReviewThread,
} from "@/lib/github/pull-request-review";

const DIFF_THEME = { dark: "github-dark-default", light: "github-light-default" } as const;

// One dedicated Shiki worker + bounded AST LRU keeps memory low while staying off the main thread.
const workerPoolOptions = {
  workerFactory: () => new Worker(new URL("@pierre/diffs/worker/worker-portable.js", import.meta.url)),
  poolSize: 1,
  totalASTLRUCacheSize: 40,
};

const highlighterOptions = {
  theme: DIFF_THEME,
  tokenizeMaxLineLength: 600,
  maxLineDiffLength: 600,
};

/**
 * Strict-Mode-safe worker pool provider: `@pierre/diffs`'s built-in `WorkerPoolContextProvider`
 * terminates the singleton on React 19 Strict Mode's dev double-unmount while keeping the dead
 * reference in state, leaving diffs blank. Keeping one living singleton avoids that completely.
 */
let sharedWorkerPool: WorkerPoolManager | undefined;
function getSharedWorkerPool() {
  if (typeof window === "undefined") return undefined;
  return (sharedWorkerPool ??= getOrCreateWorkerPoolSingleton({
    poolOptions: workerPoolOptions,
    highlighterOptions,
  }));
}

export function DiffWorkerPool({
  children,
  scrollContainerRef,
}: {
  children: ReactNode;
  scrollContainerRef: RefObject<HTMLDivElement | null>;
}) {
  const [pool] = useState(getSharedWorkerPool);
  const [virtualizer] = useState(() => new Virtualizer());

  useEffect(() => {
    const scroller = scrollContainerRef.current;
    if (!scroller) return;
    virtualizer.setup(scroller);
    return () => virtualizer.cleanUp();
  }, [scrollContainerRef, virtualizer]);

  return (
    <WorkerPoolContext.Provider value={pool}>
      <VirtualizerContext.Provider value={virtualizer}>{children}</VirtualizerContext.Provider>
    </WorkerPoolContext.Provider>
  );
}

export const COLLAPSED_CARD_HEIGHT = 42;

export type DraftSite = {
  path: string;
  line: number;
  startLine: number | null;
  side: "additions" | "deletions";
};

type AnnotationMeta = {
  kind: "threads" | "draft" | "both";
  threads: ReviewThread[];
};

export function DiffCardSkeleton({ height, retry }: { height: number; retry?: () => void }) {
  return (
    <div data-loading-file="" className="overflow-hidden rounded-xl border bg-card" style={{ height }}>
      {retry ? (
        <div className="flex h-full items-center justify-center gap-3 text-sm text-muted-foreground">
          Couldn’t load this part of the review.
          <Button onClick={retry} size="sm" variant="outline">
            Retry
          </Button>
        </div>
      ) : (
        <>
          <div className="flex h-10 items-center gap-2 bg-muted/40 px-3">
            <Skeleton className="size-4 rounded" />
            <Skeleton className="h-3.5 w-48" />
          </div>
          <div className="flex flex-col gap-2 border-t p-4">
            <Skeleton className="h-3.5 w-3/4" />
            <Skeleton className="h-3.5 w-11/12" />
            <Skeleton className="h-3.5 w-2/3" />
            <Skeleton className="h-3.5 w-5/6" />
            <Skeleton className="h-3.5 w-1/2" />
          </div>
        </>
      )}
    </div>
  );
}

// Background pages append to the same file objects. Reuse their measurements
// without keeping a review or its patches alive after the query is evicted.
const patchSizes = new WeakMap<PullRequestFile, { patch: string; unified: number; split: number }>();

// Match the renderer's 20px lines, 8px padding and line-info separators.
export function estimateExpandedHeight(file: PullRequestFile, patch: string | null, split: boolean) {
  if (!patch || file.renderability !== "patch") return COLLAPSED_CARD_HEIGHT + 52;
  const cached = patchSizes.get(file);
  if (cached?.patch === patch) return split ? cached.split : cached.unified;

  let height = COLLAPSED_CARD_HEIGHT + 1 + 16;
  let deletions = 0;
  let paired = 0;
  for (let i = 0; i < patch.length;) {
    const prefix = patch[i];
    if (prefix === "@") {
      if (i > 0) height += 48;
      else if (!/^@@ -[01][, ]/.test(patch)) height += 40;
      deletions = 0;
    } else {
      height += 20;
      if (prefix === "-") deletions++;
      else if (prefix === "+" && deletions > 0) {
        paired++;
        deletions--;
      } else deletions = 0;
    }
    const end = patch.indexOf("\n", i);
    if (end === -1) break;
    i = end + 1;
  }
  // A replacement occupies two rows in unified view and one in split view.
  const splitHeight = height - paired * 20;
  patchSizes.set(file, { patch, unified: height, split: splitHeight });
  return split ? splitHeight : height;
}

const DiffBody = memo(function DiffBody({
  pullRef,
  headSha,
  baseSha,
  deferHighlight,
  file,
  patch,
  wantFullContext,
  diffStyle,
  themeType,
  threads,
  draft,
  hasPendingReview,
  creating,
  replying,
  resolving,
  onOpenDraft,
  onCancelDraft,
  onSubmitDraft,
  onReply,
  onResolve,
}: {
  pullRef: PullRequestRef;
  headSha: string;
  baseSha: string;
  deferHighlight: boolean;
  file: PullRequestFile;
  patch: string | null;
  wantFullContext: boolean;
  diffStyle: "unified" | "split";
  themeType: "dark" | "light";
  threads: ReviewThread[];
  draft: DraftSite | null;
  hasPendingReview: boolean;
  creating: boolean;
  replying: boolean;
  resolving: boolean;
  onOpenDraft: (site: DraftSite) => void;
  onCancelDraft: () => void;
  onSubmitDraft: (site: DraftSite, body: string, pending: boolean) => void;
  onReply: (commentId: string, body: string) => void;
  onResolve: (threadId: string, resolved: boolean) => void;
}) {
  const virtualizer = useVirtualizer();
  const fullContentQuery = usePullRequestFileContent(
    pullRef,
    headSha,
    file.path,
    wantFullContext && Boolean(expandableFilePath(file)),
  );
  const fullContent = fullContentQuery.data ?? null;

  // Only newly mounted cards skip tokenization during a fling. Keep the real
  // diff layout and line colors, and never downgrade an already highlighted file.
  const [plain, setPlain] = useState(deferHighlight);
  if (plain && !deferHighlight) setPlain(false);

  // The worker pool is shared across reviews. A file's blob SHA alone doesn't identify its diff.
  const baseDiff = useMemo(() => {
    if (file.renderability !== "patch" || !patch) return null;
    return processFile(toGitPatch(file, patch), {
      cacheKey: `review:${baseSha}:${headSha}:${file.path}`,
      isGitDiff: true,
    });
  }, [file, patch, baseSha, headSha]);
  const fileDiff = useMemo(() => {
    if (!baseDiff) return null;
    if (fullContent !== null) return enrichWithContents(baseDiff, fullContent);
    if (plain) return { ...baseDiff, lang: "text" as const, cacheKey: undefined };
    return baseDiff;
  }, [baseDiff, fullContent, plain]);

  const lineAnnotations = useMemo(() => {
    if (!threads.length && !draft) return undefined;
    const byKey = new Map<
      string,
      { side: "additions" | "deletions"; lineNumber: number; threads: ReviewThread[] }
    >();
    for (const thread of threads) {
      const key = `${thread.side}:${thread.line}`;
      const existing = byKey.get(key);
      if (existing) existing.threads.push(thread);
      else byKey.set(key, { side: thread.side, lineNumber: thread.line, threads: [thread] });
    }
    const list: DiffLineAnnotation<AnnotationMeta>[] = [];
    for (const entry of byKey.values()) {
      const isDraft = draft?.line === entry.lineNumber && draft.side === entry.side;
      list.push({
        side: entry.side,
        lineNumber: entry.lineNumber,
        metadata: { kind: isDraft ? "both" : "threads", threads: entry.threads },
      });
    }
    if (draft && !byKey.has(`${draft.side}:${draft.line}`)) {
      list.push({
        side: draft.side,
        lineNumber: draft.line,
        metadata: { kind: "draft", threads: [] },
      });
    }
    return list;
  }, [threads, draft]);

  const selectedLines: SelectedLineRange | null = useMemo(
    () => (draft ? { start: draft.startLine ?? draft.line, end: draft.line, side: draft.side } : null),
    [draft],
  );

  const handleGutterClick = useCallback(
    (range: SelectedLineRange) => {
      const start = Math.min(range.start, range.end);
      const end = Math.max(range.start, range.end);
      onOpenDraft({
        path: file.path,
        line: end,
        startLine: start !== end ? start : null,
        side: range.side ?? "additions",
      });
    },
    [file.path, onOpenDraft],
  );

  const options = useMemo(
    () => ({
      diffStyle,
      theme: DIFF_THEME,
      themeType,
      disableFileHeader: true,
      hunkSeparators: "line-info" as const,
      expandUnchanged: false,
      enableGutterUtility: true,
      enableLineSelection: true,
      onGutterUtilityClick: handleGutterClick,
    }),
    [diffStyle, themeType, handleGutterClick],
  );

  const renderAnnotation = useCallback(
    (annotation: DiffLineAnnotation<AnnotationMeta>) => {
      const meta = annotation.metadata;
      if (!meta) return null;
      const showDraft = meta.kind === "draft" || meta.kind === "both";
      return (
        <div className="flex flex-col gap-2 border-y border-border bg-muted/20 p-3">
          {meta.threads.map((thread) => (
            <PrCommentThread
              key={thread.id ?? `${thread.line}-${thread.comments[0]?.id}`}
              thread={thread}
              originalLines={patch ? patchLineText(patch, thread.startLine ?? thread.line, thread.line) : []}
              replying={replying}
              resolving={resolving}
              onReply={onReply}
              onResolve={onResolve}
              className="max-w-3xl"
            />
          ))}
          {showDraft && draft && (
            <PrCommentComposer
              busy={creating}
              hasPendingReview={hasPendingReview}
              mode="thread"
              suggestionSeed={
                patch ? patchLineText(patch, draft.startLine ?? draft.line, draft.line).join("\n") : ""
              }
              onCancel={onCancelDraft}
              onSubmit={(body, pending) => onSubmitDraft(draft, body, pending)}
              className="max-w-3xl"
            />
          )}
        </div>
      );
    },
    [
      patch,
      replying,
      resolving,
      onReply,
      onResolve,
      draft,
      creating,
      hasPendingReview,
      onCancelDraft,
      onSubmitDraft,
    ],
  );

  if (!fileDiff) {
    const emptyNote =
      file.changes === 0
        ? file.status === "added"
          ? "Empty file added."
          : file.status === "deleted"
            ? "Empty file deleted."
            : file.status === "renamed"
              ? "File renamed without content changes."
              : "No textual changes."
        : "Binary or very large diff not shown inline.";
    return (
      <div className="flex items-center justify-between gap-3 px-4 py-4 text-xs text-muted-foreground">
        <span>{emptyNote}</span>
        {file.changes > 0 && (
          <Button
            size="xs"
            variant="outline"
            nativeButton={false}
            render={<a href={file.githubUrl} target="_blank" rel="noopener noreferrer" />}
          >
            View on GitHub
            <ArrowUpRightIcon />
          </Button>
        )}
      </div>
    );
  }

  // Window lines inside long patches and files with expandable context.
  // Ordinary patches already live in a window of cards. Nesting another
  // virtualizer there introduces a frame of empty lines on scrollbar jumps.
  const windowLines = fileDiff.unifiedLineCount > 350 || !fileDiff.isPartial;
  return (
    <VirtualizerContext.Provider value={windowLines ? virtualizer : undefined}>
      <FileDiff
        key={fileDiff.cacheKey}
        fileDiff={fileDiff}
        options={options}
        lineAnnotations={lineAnnotations}
        selectedLines={selectedLines}
        renderAnnotation={lineAnnotations ? renderAnnotation : undefined}
      />
    </VirtualizerContext.Provider>
  );
});

export const FileDiffCard = memo(function FileDiffCard({
  pullRef,
  headSha,
  baseSha,
  deferHighlight,
  file,
  patch,
  autoCollapsed,
  estimatedHeight,
  diffStyle,
  themeType,
  viewed,
  collapsed,
  threads,
  draft,
  hasPendingReview,
  creating,
  replying,
  resolving,
  onRegisterNode,
  onToggleCollapse,
  onToggleViewed,
  onOpenDraft,
  onCancelDraft,
  onSubmitDraft,
  onReply,
  onResolve,
}: {
  pullRef: PullRequestRef;
  headSha: string;
  baseSha: string;
  deferHighlight: boolean;
  file: PullRequestFile;
  patch: string | null;
  autoCollapsed: boolean;
  estimatedHeight: number;
  diffStyle: "unified" | "split";
  themeType: "dark" | "light";
  viewed: boolean;
  collapsed: boolean;
  threads: ReviewThread[];
  draft: DraftSite | null;
  hasPendingReview: boolean;
  creating: boolean;
  replying: boolean;
  resolving: boolean;
  onRegisterNode: (path: string, node: HTMLElement | null) => void;
  onToggleCollapse: (path: string, collapsed: boolean) => void;
  onToggleViewed: (path: string, viewed: boolean) => void;
  onOpenDraft: (site: DraftSite) => void;
  onCancelDraft: () => void;
  onSubmitDraft: (site: DraftSite, body: string, pending: boolean) => void;
  onReply: (commentId: string, body: string) => void;
  onResolve: (threadId: string, resolved: boolean) => void;
}) {
  const [wantFullContext, setWantFullContext] = useState(false);

  const attachRef = useCallback(
    (node: HTMLElement | null) => {
      onRegisterNode(file.path, node);
    },
    [file.path, onRegisterNode],
  );

  const openThreads = threads.filter((t) => !t.isResolved).length;
  const canLoadContext = !collapsed && !wantFullContext && Boolean(expandableFilePath(file));

  return (
    <section
      ref={attachRef}
      data-file-path={file.path}
      data-collapsed={collapsed}
      className="scroll-mt-4 overflow-hidden rounded-xl border bg-card [contain:layout_style]"
    >
      <div className="flex min-h-10 flex-wrap items-center gap-2 bg-muted/40 px-3 py-1.5 text-sm">
        <Button
          variant="ghost"
          size="sm"
          onClick={() => onToggleCollapse(file.path, !collapsed)}
          aria-expanded={!collapsed}
          className="h-6 min-w-0 flex-1 justify-start gap-2 px-0"
        >
          {collapsed ? (
            <ChevronRightIcon className="size-4 shrink-0 text-muted-foreground" />
          ) : (
            <ChevronDownIcon className="size-4 shrink-0 text-muted-foreground" />
          )}
          <FileTypeIcon path={file.path} className="size-4 shrink-0 text-muted-foreground" />
          <span className="truncate font-mono text-xs font-medium">
            {file.previousPath && file.previousPath !== file.path
              ? `${file.previousPath} → ${file.path}`
              : file.path}
          </span>
        </Button>

        {collapsed && autoCollapsed && !viewed && (
          <Badge variant="outline" className="text-[10px] text-muted-foreground">
            Large diff
          </Badge>
        )}

        <TooltipButton
          size="icon-xs"
          label="Copy file path"
          className="text-muted-foreground"
          onClick={() =>
            void navigator.clipboard.writeText(file.path).then(() => toast.success("Path copied"))
          }
        >
          <CopyIcon className="size-3.5" />
        </TooltipButton>

        {canLoadContext && (
          <TooltipButton
            size="icon-xs"
            label="Load full file context"
            tooltip="Load full file context to expand unchanged lines"
            className="text-muted-foreground"
            onClick={() => setWantFullContext(true)}
          >
            <UnfoldVerticalIcon className="size-3.5" />
          </TooltipButton>
        )}

        {openThreads > 0 && (
          <Badge variant="secondary" className="text-[11px]">
            {openThreads} {openThreads === 1 ? "thread" : "threads"}
          </Badge>
        )}

        <span className="flex items-center gap-1.5 font-mono text-xs tabular-nums">
          {file.additions > 0 && <span className="text-chart-2">+{file.additions}</span>}
          {file.deletions > 0 && <span className="text-destructive">−{file.deletions}</span>}
        </span>

        <Label className="cursor-pointer gap-1.5 rounded-md px-1.5 py-1 text-xs text-muted-foreground hover:bg-accent hover:text-foreground">
          <input
            type="checkbox"
            checked={viewed}
            onChange={(event) => onToggleViewed(file.path, event.target.checked)}
            className="size-3.5 cursor-pointer accent-primary"
          />
          Viewed
        </Label>

        <TooltipButton
          size="icon-xs"
          label="Open on GitHub"
          className="text-muted-foreground"
          nativeButton={false}
          render={<a href={file.githubUrl} target="_blank" rel="noopener noreferrer" />}
        >
          <ArrowUpRightIcon className="size-3.5" />
        </TooltipButton>
      </div>

      {!collapsed && (
        <div className="border-t" style={{ minHeight: estimatedHeight - COLLAPSED_CARD_HEIGHT }}>
          <DiffBody
            pullRef={pullRef}
            headSha={headSha}
            baseSha={baseSha}
            deferHighlight={deferHighlight && !threads.length && !draft}
            file={file}
            patch={patch}
            wantFullContext={wantFullContext}
            diffStyle={diffStyle}
            themeType={themeType}
            threads={threads}
            draft={draft}
            hasPendingReview={hasPendingReview}
            creating={creating}
            replying={replying}
            resolving={resolving}
            onOpenDraft={onOpenDraft}
            onCancelDraft={onCancelDraft}
            onSubmitDraft={onSubmitDraft}
            onReply={onReply}
            onResolve={onResolve}
          />
        </div>
      )}
    </section>
  );
});
