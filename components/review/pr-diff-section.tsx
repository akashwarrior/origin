'use client';

import { useTheme } from 'next-themes';
import {
  memo,
  useCallback,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type Ref,
  type RefObject,
} from 'react';
import { flushSync } from 'react-dom';

import {
  CheckIcon,
  Columns2Icon,
  FileDiffIcon,
  Rows2Icon,
} from '@/components/common/contour';
import { Placeholder } from '@/components/common/states';
import { Alert, AlertAction, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Spinner } from '@/components/ui/spinner';
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group';
import type { ReviewFiles } from '@/hooks/use-pull-request-review';
import {
  PR_FILES_PER_PAGE,
  isLargeOrGeneratedFile,
  type InlineCommentInput,
  type PullRequestActivity,
  type PullRequestRef,
  type PullRequestSummary,
  type ReviewThread,
} from '@/lib/github/pull-request-review';

import {
  COLLAPSED_CARD_HEIGHT,
  DiffCardSkeleton,
  DiffWorkerPool,
  estimateExpandedHeight,
  FileDiffCard,
  type DraftSite,
} from './pr-diff-card';

const EMPTY_THREADS: ReviewThread[] = [];
const CARD_GAP = 12;
// Keep modest reviews mounted, but bound both DOM size and initial highlighting work.
const MAX_STATIC_FILES = 20;
const MAX_STATIC_HEIGHT = 12_000;
const MAX_STATIC_PATCH_SIZE = 48_000;

type CollapseMode = 'default' | 'expanded' | 'collapsed';

export type PrDiffSectionHandle = {
  scrollToFile: (path: string) => void;
};

/** First offset strictly greater than target, including the terminal bottom. */
function upperBound(offsets: Float64Array, target: number) {
  let lo = 0;
  let hi = offsets.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (offsets[mid] <= target) {
      lo = mid + 1;
    } else {
      hi = mid;
    }
  }
  return lo;
}

export const PrDiffSection = memo(function PrDiffSection({
  handleRef,
  pullRef,
  summary,
  activity,
  reviewFiles,
  scrollContainerRef,
  settingViewed,
  creatingComment,
  replying,
  resolving,
  onSetViewed,
  onCreateComment,
  onReply,
  onResolve,
}: {
  handleRef?: Ref<PrDiffSectionHandle>;
  pullRef: PullRequestRef;
  summary: PullRequestSummary;
  activity: PullRequestActivity | undefined;
  reviewFiles: ReviewFiles;
  scrollContainerRef: RefObject<HTMLDivElement | null>;
  settingViewed: boolean;
  creatingComment: boolean;
  replying: boolean;
  resolving: boolean;
  onSetViewed: (
    paths: string[],
    viewed: boolean,
    onSuccess?: () => void,
  ) => void;
  onCreateComment: (payload: InlineCommentInput, onSuccess: () => void) => void;
  onReply: (commentId: string, body: string, onSuccess: () => void) => void;
  onResolve: (threadId: string, resolved: boolean) => void;
}) {
  const { slots, files, indexByPath, patches, failed, loading, prioritize } =
    reviewFiles;
  const { resolvedTheme } = useTheme();
  const themeType = resolvedTheme === 'dark' ? 'dark' : 'light';
  const [diffStyle, setDiffStyle] = useState<'unified' | 'split'>('unified');
  const [collapseMode, setCollapseMode] = useState<CollapseMode>('default');
  const [overrides, setOverrides] = useState(() => new Map<string, boolean>());
  const [draft, setDraft] = useState<DraftSite | null>(null);

  const listRef = useRef<HTMLDivElement>(null);
  const [measuredHeights, setMeasuredHeights] = useState<
    ReadonlyMap<string, number>
  >(() => new Map());
  const [scrollWindow, setScrollWindow] = useState({
    top: 0,
    bottom: 1400,
    fast: false,
  });
  const observerRef = useRef<ResizeObserver | null>(null);
  const nodeByPathRef = useRef<Map<string, HTMLElement>>(new Map());
  const jumpTarget = useRef<string | null>(null);

  const viewedSet = useMemo(
    () => new Set(activity?.viewedFiles),
    [activity?.viewedFiles],
  );

  const threadsByPath = useMemo(
    () => Map.groupBy(activity?.threads ?? [], thread => thread.path),
    [activity?.threads],
  );

  const setCollapsed = useCallback((path: string, collapsed: boolean) => {
    setOverrides(current => new Map(current).set(path, collapsed));
  }, []);

  // Approximate pending pages from the visible size of loaded files. Counting
  // all the lines of a collapsed generated file would badly distort the thumb.
  const { cards, virtual, pendingHeight, viewedCount, allCollapsed } =
    useMemo(() => {
      let height = 0;
      let size = 0;
      let viewedCount = 0;
      let allCollapsed = files.length > 0;
      const cards = slots.map(file => {
        if (!file) {
          return null;
        }
        const { path } = file;
        const patch = patches[path] ?? null;
        const viewed = viewedSet.has(path);
        const autoCollapsed = isLargeOrGeneratedFile(file, patch);
        const collapsed =
          overrides.get(path) ??
          (collapseMode === 'default'
            ? viewed || autoCollapsed
            : collapseMode === 'collapsed');
        const estimate = collapsed
          ? COLLAPSED_CARD_HEIGHT
          : estimateExpandedHeight(file, patch, diffStyle === 'split');
        if (viewed) {
          viewedCount++;
        }
        allCollapsed &&= collapsed;
        size += patch?.length ?? 0;
        height += estimate;
        return { file, patch, viewed, autoCollapsed, collapsed, estimate };
      });
      const averageChanges =
        (summary.stats.additions + summary.stats.deletions) /
        Math.max(1, slots.length);
      const initialHeight = Math.min(
        1500,
        Math.max(240, 180 + averageChanges * 20),
      );
      const pendingHeight =
        collapseMode === 'collapsed'
          ? COLLAPSED_CARD_HEIGHT
          : Math.round(
              files.length
                ? Math.max(120, height / files.length)
                : initialHeight,
            );
      return {
        cards,
        allCollapsed,
        viewedCount,
        pendingHeight,
        virtual:
          slots.length > MAX_STATIC_FILES ||
          height > MAX_STATIC_HEIGHT ||
          size > MAX_STATIC_PATCH_SIZE,
      };
    }, [
      slots,
      patches,
      diffStyle,
      overrides,
      viewedSet,
      summary.stats.additions,
      summary.stats.deletions,
      collapseMode,
      files.length,
    ]);

  const offsets = useMemo(() => {
    const offsets = new Float64Array(cards.length + 1);
    for (const [index, card] of cards.entries()) {
      const height = !card
        ? pendingHeight
        : card.collapsed
          ? COLLAPSED_CARD_HEIGHT
          : (measuredHeights.get(card.file.path) ?? card.estimate);
      offsets[index + 1] = offsets[index] + height + CARD_GAP;
    }
    return offsets;
  }, [cards, pendingHeight, measuredHeights]);

  useLayoutEffect(() => {
    if (!virtual) {
      return;
    }
    const observer = new ResizeObserver(entries => {
      // Each delivery already batches the resized cards. Keep the snapshot immutable
      // so React can replay the update without dropping measurements.
      const updates = new Map<string, number>();
      for (const entry of entries) {
        const el = entry.target;
        const path = el.getAttribute('data-file-path');
        const height = entry.borderBoxSize[0].blockSize;
        if (
          path &&
          el.getAttribute('data-collapsed') === 'false' &&
          height > COLLAPSED_CARD_HEIGHT + 1
        ) {
          updates.set(path, height);
        }
      }
      if (!updates.size) {
        return;
      }
      setMeasuredHeights(prev => {
        let next: Map<string, number> | undefined;
        for (const [path, height] of updates) {
          if (prev.get(path) === height) {
            continue;
          }
          next ??= new Map(prev);
          next.set(path, height);
        }
        return next ?? prev;
      });
    });
    observerRef.current = observer;
    for (const node of nodeByPathRef.current.values()) {
      observer.observe(node);
    }
    return () => {
      observer.disconnect();
      observerRef.current = null;
    };
  }, [virtual]);

  const handleRegisterNode = useCallback(
    (path: string, node: HTMLElement | null) => {
      const prev = nodeByPathRef.current.get(path);
      if (prev && prev !== node) {
        observerRef.current?.unobserve(prev);
      }
      if (node) {
        nodeByPathRef.current.set(path, node);
        observerRef.current?.observe(node);
      } else {
        nodeByPathRef.current.delete(path);
      }
    },
    [],
  );

  // A pending page can turn out to be much taller or shorter than its estimate.
  // Keep the same file under the viewport, or stay at the end if the user jumped there.
  const previousLayout = useRef({ slots, offsets });
  const position = useRef({ top: 0, scrollTop: 0, atEnd: false });
  const syncWindow = useRef<(() => void) | null>(null);
  useLayoutEffect(() => {
    const prev = previousLayout.current;
    previousLayout.current = { slots, offsets };
    const scroller = scrollContainerRef.current;
    const list = listRef.current;
    if (
      !scroller ||
      !list ||
      !virtual ||
      slots === prev.slots ||
      prev.slots.length !== slots.length
    ) {
      return;
    }
    const { top, scrollTop, atEnd } = position.current;

    // A drag/wheel may have moved the viewport before its scroll event fired.
    // Never undo that input with an older anchor.
    const max = scroller.scrollHeight - scroller.clientHeight;
    if (Math.abs(scroller.scrollTop - Math.min(scrollTop, max)) <= 1) {
      if (atEnd) {
        scroller.scrollTop = max;
      } else if (top > 0) {
        const index = Math.min(
          slots.length - 1,
          Math.max(0, upperBound(prev.offsets, top) - 1),
        );
        const within = Math.min(
          top - prev.offsets[index],
          offsets[index + 1] - offsets[index] - 1,
        );
        const listTop =
          list.getBoundingClientRect().top -
          scroller.getBoundingClientRect().top +
          scroller.scrollTop;
        const target = listTop + offsets[index] + within;
        if (Math.abs(target - scroller.scrollTop) > 1) {
          scroller.scrollTop = target;
        }
      }
    }
    syncWindow.current?.();
  }, [slots, offsets, scrollContainerRef, virtual]);

  useEffect(() => {
    const scroller = scrollContainerRef.current;
    const list = listRef.current;
    if (!virtual || !scroller || !list) {
      return;
    }

    let lastScrollTop = scroller.scrollTop;
    let settleTimer: ReturnType<typeof setTimeout>;
    const sync = (fast: boolean) => {
      const top = Math.max(
        0,
        scroller.getBoundingClientRect().top - list.getBoundingClientRect().top,
      );
      const height = scroller.clientHeight;
      const scrollTop = scroller.scrollTop;
      const remaining = scroller.scrollHeight - scrollTop - height;
      // Expanding the buffer can add a few pixels of horizontal scrollbars
      // beneath the rendered code. Preserve a jump to the very end.
      const atEnd =
        remaining <= 1 ||
        (position.current.atEnd && scrollTop === position.current.scrollTop);
      position.current = { top, scrollTop, atEnd };
      if (loading) {
        const { offsets } = previousLayout.current;
        prioritize(
          Math.min(
            offsets.length - 2,
            Math.max(0, upperBound(offsets, top + height / 2) - 1),
          ),
        );
      }
      const overscan = fast ? 160 : Math.max(800, height * 1.5);
      setScrollWindow(prev => {
        if (
          (!prev.fast || fast) &&
          prev.top <= Math.max(0, top - overscan / 2) &&
          prev.bottom >= top + height + overscan / 2
        ) {
          return prev;
        }
        return {
          top: Math.max(0, top - overscan),
          bottom: top + height + overscan,
          fast,
        };
      });
    };
    const fillBuffer = () => sync(false);
    syncWindow.current = () => {
      lastScrollTop = scroller.scrollTop;
      fillBuffer();
    };
    const onScroll = () => {
      const delta = Math.abs(scroller.scrollTop - lastScrollTop);
      lastScrollTop = scroller.scrollTop;
      clearTimeout(settleTimer);
      if (delta > scroller.clientHeight / 2) {
        // A scrollbar jump can skip the entire buffer. Commit only the destination
        // before paint, then fill the surrounding cards once motion settles.
        flushSync(() => sync(true));
        settleTimer = setTimeout(fillBuffer, 90);
      } else {
        fillBuffer();
      }
    };
    fillBuffer();
    scroller.addEventListener('scroll', onScroll, { passive: true });
    const observer = new ResizeObserver(entries => {
      const { atEnd, scrollTop } = position.current;
      if (atEnd && scrollTop === scroller.scrollTop) {
        scroller.scrollTop = scroller.scrollHeight;
      }
      if (entries.some(entry => entry.target === scroller)) {
        fillBuffer();
      }
    });
    observer.observe(scroller);
    observer.observe(list);
    return () => {
      syncWindow.current = null;
      clearTimeout(settleTimer);
      scroller.removeEventListener('scroll', onScroll);
      observer.disconnect();
    };
  }, [scrollContainerRef, virtual, prioritize, loading]);

  useImperativeHandle(
    handleRef,
    () => ({
      scrollToFile(path: string) {
        const index = indexByPath.get(path);
        if (index === undefined) {
          return;
        }
        jumpTarget.current = path;
        setCollapsed(path, false);
        if (virtual) {
          const offset = offsets[index];
          const height = scrollContainerRef.current?.clientHeight ?? 0;
          setScrollWindow({
            top: Math.max(0, offset - 800),
            bottom: offset + height + 800,
            fast: false,
          });
        }
      },
    }),
    [indexByPath, offsets, scrollContainerRef, virtual, setCollapsed],
  );

  // Align the actual card after expansion, including when jumping to the last file.
  useLayoutEffect(() => {
    const path = jumpTarget.current;
    if (path === null) {
      return;
    }
    jumpTarget.current = null;
    const scroller = scrollContainerRef.current;
    const node = nodeByPathRef.current.get(path);
    if (node && scroller) {
      scroller.scrollTop +=
        node.getBoundingClientRect().top -
        scroller.getBoundingClientRect().top -
        16;
    }
  }, [overrides, scrollContainerRef]);

  const startIndex = virtual
    ? Math.min(
        slots.length - 1,
        Math.max(0, upperBound(offsets, scrollWindow.top) - 1),
      )
    : 0;
  const endIndex = virtual
    ? Math.max(
        startIndex + 1,
        Math.min(slots.length, upperBound(offsets, scrollWindow.bottom)),
      )
    : slots.length;
  const visibleCards = virtual ? cards.slice(startIndex, endIndex) : cards;
  const allViewed = files.length > 0 && viewedCount === files.length;

  function toggleAll() {
    setCollapseMode(allCollapsed ? 'expanded' : 'collapsed');
    setOverrides(new Map());
  }

  const handleToggleViewed = useCallback(
    (path: string, next: boolean) => {
      onSetViewed([path], next, () => setCollapsed(path, next));
    },
    [onSetViewed, setCollapsed],
  );

  const handleOpenDraft = useCallback(
    (site: DraftSite) => {
      setCollapsed(site.path, false);
      setDraft(site);
    },
    [setCollapsed],
  );

  const handleCancelDraft = useCallback(() => setDraft(null), []);

  const handleSubmitDraft = useCallback(
    (site: DraftSite, body: string, pending: boolean, clear: () => void) => {
      onCreateComment(
        {
          body,
          commitSha: summary.head.sha,
          path: site.path,
          line: site.line,
          side: site.side,
          startLine: site.startLine,
          pending,
        },
        () => {
          clear();
          setDraft(current => (current === site ? null : current));
        },
      );
    },
    [summary.head.sha, onCreateComment],
  );

  return (
    <DiffWorkerPool scrollContainerRef={scrollContainerRef}>
      <section className="flex flex-col gap-3">
        <div className="flex flex-wrap items-center justify-between gap-2 pt-2">
          <div className="flex items-center gap-2.5">
            <h2 className="text-base font-medium">Changes</h2>
            {slots.length > 0 && (
              <span className="inline-flex items-center gap-1.5 text-xs text-muted-foreground tabular-nums">
                {loading && <Spinner className="size-3" />}
                {files.length < summary.stats.changedFiles
                  ? `${files.length}/${summary.stats.changedFiles} files`
                  : `${files.length} ${files.length === 1 ? 'file' : 'files'}`}{' '}
                {activity && `· ${viewedCount} viewed`}
              </span>
            )}
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            <ToggleGroup
              size="sm"
              aria-label="Diff layout"
              variant="outline"
              value={[diffStyle]}
              onValueChange={(value: string[]) => {
                if (value[0] === 'unified' || value[0] === 'split') {
                  setDiffStyle(value[0]);
                  setMeasuredHeights(new Map());
                }
              }}
            >
              <ToggleGroupItem value="unified" aria-label="Unified diff">
                <Rows2Icon />
                <span className="max-sm:hidden">Unified</span>
              </ToggleGroupItem>
              <ToggleGroupItem value="split" aria-label="Split diff">
                <Columns2Icon />
                <span className="max-sm:hidden">Split</span>
              </ToggleGroupItem>
            </ToggleGroup>
            {files.length > 0 && (
              <>
                <Button size="sm" variant="ghost" onClick={toggleAll}>
                  {allCollapsed ? 'Expand all' : 'Collapse all'}
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={
                    settingViewed || files.length !== summary.stats.changedFiles
                  }
                  onClick={() =>
                    onSetViewed(
                      files
                        .filter(f => allViewed || !viewedSet.has(f.path))
                        .map(f => f.path),
                      !allViewed,
                    )
                  }
                >
                  <CheckIcon />
                  {allViewed ? 'Unmark viewed' : 'Mark viewed'}
                </Button>
              </>
            )}
          </div>
        </div>

        {failed.size > 0 && (
          <Alert>
            <AlertDescription>Some files couldn’t be loaded.</AlertDescription>
            <AlertAction>
              <Button
                size="xs"
                variant="outline"
                onClick={() => {
                  for (const retry of failed.values()) {
                    retry();
                  }
                }}
              >
                Retry
              </Button>
            </AlertAction>
          </Alert>
        )}
        {slots.length < summary.stats.changedFiles && (
          <p className="text-sm text-muted-foreground">
            This review shows the first {slots.length.toLocaleString()} files.{' '}
            <a
              className="underline"
              href={summary.githubUrl}
              target="_blank"
              rel="noopener noreferrer"
            >
              Open on GitHub
            </a>
          </p>
        )}
        {!slots.length ? (
          <Placeholder
            icon={FileDiffIcon}
            title="No changed files"
            description="This pull request has no file changes."
            className="h-auto rounded-xl border border-dashed py-10"
          />
        ) : (
          <div
            ref={listRef}
            className="flex flex-col gap-3"
            style={{
              minHeight: offsets[slots.length] - CARD_GAP,
              paddingTop: offsets[startIndex],
              paddingBottom: offsets[slots.length] - offsets[endIndex],
            }}
          >
            {visibleCards.map((card, i) => {
              const index = startIndex + i;
              if (!card) {
                return (
                  <DiffCardSkeleton
                    key={`pending:${index}`}
                    height={pendingHeight}
                    retry={failed.get(
                      Math.floor(index / PR_FILES_PER_PAGE) + 1,
                    )}
                  />
                );
              }
              const {
                file,
                patch,
                viewed,
                autoCollapsed,
                collapsed,
                estimate,
              } = card;
              return (
                <FileDiffCard
                  key={file.path}
                  pullRef={pullRef}
                  headSha={summary.head.sha}
                  baseSha={summary.base.sha}
                  file={file}
                  patch={patch}
                  autoCollapsed={autoCollapsed}
                  estimatedHeight={estimate}
                  deferHighlight={virtual && scrollWindow.fast}
                  diffStyle={diffStyle}
                  themeType={themeType}
                  viewed={viewed}
                  settingViewed={settingViewed}
                  collapsed={collapsed}
                  threads={threadsByPath.get(file.path) ?? EMPTY_THREADS}
                  draft={draft?.path === file.path ? draft : null}
                  hasPendingReview={activity?.pendingReview.pendingId != null}
                  creating={creatingComment}
                  replying={replying}
                  resolving={resolving}
                  onRegisterNode={handleRegisterNode}
                  onToggleCollapse={setCollapsed}
                  onToggleViewed={handleToggleViewed}
                  onOpenDraft={handleOpenDraft}
                  onCancelDraft={handleCancelDraft}
                  onSubmitDraft={handleSubmitDraft}
                  onReply={onReply}
                  onResolve={onResolve}
                />
              );
            })}
          </div>
        )}
      </section>
    </DiffWorkerPool>
  );
});
