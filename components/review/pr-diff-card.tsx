'use client';

import {
  memo,
  useCallback,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
  type RefObject,
} from 'react';
import {
  processFile,
  Virtualizer,
  type DiffLineAnnotation,
  type SelectedLineRange,
} from '@pierre/diffs';
import {
  FileDiff,
  VirtualizerContext,
  WorkerPoolContextProvider,
  useVirtualizer,
} from '@pierre/diffs/react';
import {
  ArrowUpRightIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  CopyIcon,
  UnfoldVerticalIcon,
} from '@/components/common/contour';
import { toast } from 'sonner';

import { TooltipButton } from '@/components/common/tooltip-button';
import { Label } from '@/components/ui/label';
import { FileTypeIcon } from '@/components/common/file-type-icon';
import {
  PrCommentComposer,
  PrCommentThread,
} from '@/components/review/pr-comment-thread';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { usePullRequestFileContent } from '@/hooks/use-pull-request-review';
import {
  enrichWithContents,
  canExpandFile,
  patchLineText,
  toGitPatch,
  type PullRequestFile,
  type PullRequestRef,
  type ReviewThread,
} from '@/lib/github/pull-request-review';

const DIFF_THEME = {
  dark: 'github-dark-default',
  light: 'github-light-default',
} as const;

// One dedicated Shiki worker + bounded AST LRU keeps memory low while staying off the main thread.
const workerPoolOptions = {
  workerFactory: () =>
    new Worker(
      new URL('@pierre/diffs/worker/worker-portable.js', import.meta.url),
    ),
  poolSize: 1,
  totalASTLRUCacheSize: 40,
};

const highlighterOptions = {
  theme: DIFF_THEME,
  tokenizeMaxLineLength: 600,
  maxLineDiffLength: 600,
};

export function DiffWorkerPool({
  children,
  scrollContainerRef,
}: {
  children: ReactNode;
  scrollContainerRef: RefObject<HTMLDivElement | null>;
}) {
  const [virtualizer] = useState(() => new Virtualizer());

  useEffect(() => {
    const scroller = scrollContainerRef.current;
    if (!scroller) {
      return;
    }
    virtualizer.setup(scroller);
    return () => virtualizer.cleanUp();
  }, [scrollContainerRef, virtualizer]);

  return (
    <WorkerPoolContextProvider
      poolOptions={workerPoolOptions}
      highlighterOptions={highlighterOptions}
    >
      <VirtualizerContext.Provider value={virtualizer}>
        {children}
      </VirtualizerContext.Provider>
    </WorkerPoolContextProvider>
  );
}

export const COLLAPSED_CARD_HEIGHT = 42;

export type DraftSite = {
  path: string;
  line: number;
  startLine: number | null;
  side: 'additions' | 'deletions';
};

type AnnotationMeta = {
  showDraft: boolean;
  threads: ReviewThread[];
};

export function DiffCardSkeleton({
  height,
  retry,
}: {
  height: number;
  retry?: () => void;
}) {
  return (
    <div
      data-loading-file=""
      className="overflow-hidden rounded-xl border bg-card"
      style={{ height }}
    >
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
const patchSizes = new WeakMap<
  PullRequestFile,
  { patch: string; unified: number; split: number }
>();

// Match the renderer's 20px lines, 8px padding and line-info separators.
export function estimateExpandedHeight(
  file: PullRequestFile,
  patch: string | null,
  split: boolean,
) {
  if (!patch || file.renderability !== 'patch') {
    return COLLAPSED_CARD_HEIGHT + 52;
  }
  const cached = patchSizes.get(file);
  if (cached?.patch === patch) {
    return split ? cached.split : cached.unified;
  }

  let height = COLLAPSED_CARD_HEIGHT + 1 + 16;
  let deletions = 0;
  let paired = 0;
  for (let i = 0; i < patch.length;) {
    const prefix = patch[i];
    if (prefix === '@') {
      if (i > 0) {
        height += 48;
      } else if (!/^@@ -[01][, ]/.test(patch)) {
        height += 40;
      }
      deletions = 0;
    } else {
      height += 20;
      if (prefix === '-') {
        deletions++;
      } else if (prefix === '+' && deletions > 0) {
        paired++;
        deletions--;
      } else {
        deletions = 0;
      }
    }
    const end = patch.indexOf('\n', i);
    if (end === -1) {
      break;
    }
    i = end + 1;
  }
  // A replacement occupies two rows in unified view and one in split view.
  const splitHeight = height - paired * 20;
  patchSizes.set(file, { patch, unified: height, split: splitHeight });
  return split ? splitHeight : height;
}

type DiffProps = {
  pullRef: PullRequestRef;
  headSha: string;
  baseSha: string;
  deferHighlight: boolean;
  file: PullRequestFile;
  patch: string | null;
  diffStyle: 'unified' | 'split';
  themeType: 'dark' | 'light';
  threads: ReviewThread[];
  draft: DraftSite | null;
  hasPendingReview: boolean;
  creating: boolean;
  replying: boolean;
  resolving: boolean;
  onOpenDraft: (site: DraftSite) => void;
  onCancelDraft: () => void;
  onSubmitDraft: (
    site: DraftSite,
    body: string,
    pending: boolean,
    clear: () => void,
  ) => void;
  onReply: (commentId: string, body: string, onSuccess: () => void) => void;
  onResolve: (threadId: string, resolved: boolean) => void;
};

const DiffBody = memo(function DiffBody({
  headSha,
  baseSha,
  deferHighlight,
  file,
  patch,
  fullContent,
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
}: DiffProps & { fullContent: string | null }) {
  const virtualizer = useVirtualizer();

  // Only newly mounted cards skip tokenization during a fling. Keep the real
  // diff layout and line colors, and never downgrade an already highlighted file.
  const [plain, setPlain] = useState(deferHighlight);
  if (plain && !deferHighlight) {
    setPlain(false);
  }

  // The same blob can have different diffs against different bases.
  const baseDiff = useMemo(() => {
    if (file.renderability !== 'patch' || !patch) {
      return null;
    }
    return processFile(toGitPatch(file, patch), {
      cacheKey: `review:${baseSha}:${headSha}:${file.path}`,
      isGitDiff: true,
    });
  }, [file, patch, baseSha, headSha]);
  const fileDiff = useMemo(() => {
    if (!baseDiff) {
      return null;
    }
    if (fullContent !== null) {
      return enrichWithContents(baseDiff, fullContent);
    }
    if (plain) {
      return { ...baseDiff, lang: 'text' as const, cacheKey: undefined };
    }
    return baseDiff;
  }, [baseDiff, fullContent, plain]);

  const lineAnnotations = useMemo(() => {
    if (!threads.length && !draft) {
      return undefined;
    }
    const byKey = new Map<string, DiffLineAnnotation<AnnotationMeta>>();
    function annotation(side: DraftSite['side'], lineNumber: number) {
      const key = `${side}:${lineNumber}`;
      let entry = byKey.get(key);
      if (!entry) {
        entry = {
          side,
          lineNumber,
          metadata: { showDraft: false, threads: [] },
        };
        byKey.set(key, entry);
      }
      return entry.metadata;
    }
    for (const thread of threads) {
      if (thread.line != null) {
        annotation(thread.side, thread.line).threads.push(thread);
      }
    }
    if (draft) {
      annotation(draft.side, draft.line).showDraft = true;
    }
    return [...byKey.values()];
  }, [threads, draft]);

  const selectedLines: SelectedLineRange | null = useMemo(
    () =>
      draft
        ? {
            start: draft.startLine ?? draft.line,
            end: draft.line,
            side: draft.side,
          }
        : null,
    [draft],
  );

  const handleGutterClick = useCallback(
    (range: SelectedLineRange) => {
      if (range.endSide && range.endSide !== (range.side ?? 'additions')) {
        toast.error('Select lines on the same side of the diff.');
        return;
      }
      const start = Math.min(range.start, range.end);
      const end = Math.max(range.start, range.end);
      onOpenDraft({
        path: file.path,
        line: end,
        startLine: start !== end ? start : null,
        side: range.side ?? 'additions',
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
      hunkSeparators: 'line-info' as const,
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
      return (
        <div className="flex flex-col gap-2 border-y border-border bg-muted/20 p-3">
          {meta.threads.map(thread => (
            <PrCommentThread
              key={thread.id ?? `${thread.line}-${thread.comments[0]?.id}`}
              thread={thread}
              originalLines={
                patch && thread.side === 'additions' && thread.line != null
                  ? patchLineText(
                      patch,
                      thread.startLine ?? thread.line,
                      thread.line,
                    )
                  : []
              }
              replying={replying}
              resolving={resolving}
              onReply={onReply}
              onResolve={onResolve}
              className="max-w-3xl"
            />
          ))}
          {meta.showDraft && draft && (
            <PrCommentComposer
              draftKey={JSON.stringify([
                baseSha,
                headSha,
                file.path,
                draft.side,
                draft.startLine,
                draft.line,
              ])}
              busy={creating}
              hasPendingReview={hasPendingReview}
              mode="thread"
              suggestionSeed={
                patch && draft.side === 'additions'
                  ? patchLineText(
                      patch,
                      draft.startLine ?? draft.line,
                      draft.line,
                    ).join('\n')
                  : ''
              }
              onCancel={onCancelDraft}
              onSubmit={(body, pending, clear) =>
                onSubmitDraft(draft, body, pending, clear)
              }
              className="max-w-3xl"
            />
          )}
        </div>
      );
    },
    [
      baseSha,
      headSha,
      file.path,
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
        ? file.status === 'added'
          ? 'Empty file added.'
          : file.status === 'deleted'
            ? 'Empty file deleted.'
            : file.status === 'renamed'
              ? 'File renamed without content changes.'
              : 'No textual changes.'
        : 'Binary or very large diff not shown inline.';
    return (
      <div className="flex items-center justify-between gap-3 px-4 py-4 text-xs text-muted-foreground">
        <span>{emptyNote}</span>
        {file.changes > 0 && (
          <Button
            size="xs"
            variant="outline"
            nativeButton={false}
            render={
              <a
                href={file.githubUrl}
                target="_blank"
                rel="noopener noreferrer"
              />
            }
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

type FileDiffCardProps = DiffProps & {
  autoCollapsed: boolean;
  estimatedHeight: number;
  viewed: boolean;
  settingViewed: boolean;
  collapsed: boolean;
  onRegisterNode: (path: string, node: HTMLElement | null) => void;
  onToggleCollapse: (path: string, collapsed: boolean) => void;
  onToggleViewed: (path: string, viewed: boolean) => void;
};

export const FileDiffCard = memo(function FileDiffCard({
  autoCollapsed,
  estimatedHeight,
  viewed,
  settingViewed,
  collapsed,
  onRegisterNode,
  onToggleCollapse,
  onToggleViewed,
  ...diff
}: FileDiffCardProps) {
  const { file, threads, draft, deferHighlight } = diff;
  const context = usePullRequestFileContent(
    diff.pullRef,
    diff.headSha,
    file.path,
  );

  const attachRef = useCallback(
    (node: HTMLElement | null) => {
      onRegisterNode(file.path, node);
    },
    [file.path, onRegisterNode],
  );

  const openThreads = threads.filter(t => !t.isResolved).length;
  const canLoadContext =
    !collapsed && canExpandFile(file) && context.data == null;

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
          <FileTypeIcon
            path={file.path}
            className="size-4 shrink-0 text-muted-foreground"
          />
          <span className="truncate font-mono text-xs font-medium">
            {file.previousPath && file.previousPath !== file.path
              ? `${file.previousPath} → ${file.path}`
              : file.path}
          </span>
        </Button>

        {collapsed && autoCollapsed && !viewed && (
          <Badge
            variant="outline"
            className="text-[10px] text-muted-foreground"
          >
            Large diff
          </Badge>
        )}

        <TooltipButton
          size="icon-xs"
          label="Copy file path"
          className="text-muted-foreground"
          onClick={() =>
            void navigator.clipboard
              .writeText(file.path)
              .then(() => toast.success('Path copied'))
          }
        >
          <CopyIcon className="size-3.5" />
        </TooltipButton>

        {canLoadContext &&
          (context.data === null ? (
            <span className="text-xs text-muted-foreground">
              Full context unavailable
            </span>
          ) : context.isError || context.isFetching ? (
            <Button
              variant="ghost"
              size="xs"
              disabled={context.isFetching}
              onClick={() => void context.refetch()}
            >
              {context.isFetching
                ? 'Loading context…'
                : 'Retry loading context'}
            </Button>
          ) : (
            <TooltipButton
              size="icon-xs"
              label="Load full file context"
              tooltip="Load full file context to expand unchanged lines"
              className="text-muted-foreground"
              onClick={() => void context.refetch()}
            >
              <UnfoldVerticalIcon className="size-3.5" />
            </TooltipButton>
          ))}

        {openThreads > 0 && (
          <Badge variant="secondary" className="text-[11px]">
            {openThreads} {openThreads === 1 ? 'thread' : 'threads'}
          </Badge>
        )}

        <span className="flex items-center gap-1.5 font-mono text-xs tabular-nums">
          {file.additions > 0 && (
            <span className="text-chart-2">+{file.additions}</span>
          )}
          {file.deletions > 0 && (
            <span className="text-destructive">−{file.deletions}</span>
          )}
        </span>

        <Label className="cursor-pointer gap-1.5 rounded-md px-1.5 py-1 text-xs text-muted-foreground hover:bg-accent hover:text-foreground">
          <input
            type="checkbox"
            checked={viewed}
            disabled={settingViewed}
            onChange={event => onToggleViewed(file.path, event.target.checked)}
            className="size-3.5 cursor-pointer accent-primary"
          />
          Viewed
        </Label>

        <TooltipButton
          size="icon-xs"
          label="Open on GitHub"
          className="text-muted-foreground"
          nativeButton={false}
          render={
            <a
              href={file.githubUrl}
              target="_blank"
              rel="noopener noreferrer"
            />
          }
        >
          <ArrowUpRightIcon className="size-3.5" />
        </TooltipButton>
      </div>

      {!collapsed && (
        <div
          className="border-t"
          style={{ minHeight: estimatedHeight - COLLAPSED_CARD_HEIGHT }}
        >
          <DiffBody
            {...diff}
            deferHighlight={deferHighlight && !threads.length && !draft}
            fullContent={context.data ?? null}
          />
        </div>
      )}
    </section>
  );
});
