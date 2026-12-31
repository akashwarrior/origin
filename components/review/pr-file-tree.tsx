'use client';

import {
  memo,
  useCallback,
  useDeferredValue,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { flushSync } from 'react-dom';
import Link from 'next/link';
import {
  CheckIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  ChevronsDownUpIcon,
  ChevronsUpDownIcon,
  FolderIcon,
  FolderOpenIcon,
  InboxIcon,
  XIcon,
} from '@/components/common/contour';

import type { ReviewFiles } from '@/hooks/use-pull-request-review';
import { ReviewScrollArea } from '@/components/review/review-scroll-area';
import { TooltipButton } from '@/components/common/tooltip-button';
import { FileTypeIcon } from '@/components/common/file-type-icon';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Skeleton } from '@/components/ui/skeleton';
import { Spinner } from '@/components/ui/spinner';
import {
  buildFileTree,
  flattenVisibleFileTree,
  type FileTreeNode,
  type PullRequestRef,
} from '@/lib/github/pull-request-review';
import { cn } from '@/lib/utils';

const ROW_HEIGHT = 28;
const ROW_OVERSCAN = 14;
const MIN_WIDTH = 220;
const MAX_WIDTH = 560;
const DEFAULT_WIDTH = 272;

function collectDirectoryKeys(
  nodes: readonly FileTreeNode[],
  out: Set<string>,
) {
  for (const node of nodes) {
    if (node.type === 'directory') {
      out.add(node.key);
      collectDirectoryKeys(node.children, out);
    }
  }
}

/** Resizable, virtualized, path-compacted PR folder tree living inside the PR Review workspace. */
export const PrFileTreePane = memo(function PrFileTreePane({
  open,
  pullRef,
  reviewFiles,
  viewedFiles,
  totalCount,
  loading,
  onSelectFile,
  onClose,
}: {
  open: boolean;
  pullRef: PullRequestRef;
  reviewFiles: ReviewFiles;
  viewedFiles: readonly string[];
  totalCount: number;
  loading: boolean;
  onSelectFile: (path: string) => void;
  onClose: () => void;
}) {
  const { slots, files, loading: loadingMore, prioritize } = reviewFiles;
  const [width, setWidth] = useState(DEFAULT_WIDTH);
  const [dragging, setDragging] = useState(false);
  const paneRef = useRef<HTMLElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const previousTree = useRef({ slots, maxScroll: 0 });
  const [filter, setFilter] = useState('');
  const [expandByDefault, setExpandByDefault] = useState(false);
  const [toggledDirs, setToggledDirs] = useState<Set<string>>(() => new Set());
  const [activePath, setActivePath] = useState<string | null>(null);
  const [viewport, setViewport] = useState({ scrollTop: 0, height: 600 });

  const deferredFilter = useDeferredValue(filter.trim().toLowerCase());
  const viewed = useMemo(() => new Set(viewedFiles), [viewedFiles]);

  const filteredFiles = useMemo(() => {
    if (!open) {
      return [];
    }
    if (!deferredFilter) {
      return files;
    }
    return files.filter(file =>
      file.path.toLowerCase().includes(deferredFilter),
    );
  }, [open, files, deferredFilter]);

  const tree = useMemo(() => buildFileTree(filteredFiles), [filteredFiles]);
  // New directories from later pages follow the same default as the first page.
  const collapsedDirs = useMemo(() => {
    if (expandByDefault) {
      return toggledDirs;
    }
    const collapsed = new Set<string>();
    collectDirectoryKeys(tree, collapsed);
    for (const key of toggledDirs) {
      collapsed.delete(key);
    }
    return collapsed;
  }, [tree, expandByDefault, toggledDirs]);

  const rows = useMemo(() => {
    const visible = flattenVisibleFileTree(
      tree,
      collapsedDirs,
      Boolean(deferredFilter),
    );
    if (!open || !loadingMore || deferredFilter || collapsedDirs.size) {
      return visible;
    }

    // Reserve one row per pending file, keeping directory headers next to their children.
    const pending: (
      (typeof visible)[number] | { type: 'pending'; index: number }
    )[] = [];
    let cursor = 0;
    for (const [index, file] of slots.entries()) {
      if (!file) {
        pending.push({ type: 'pending', index });
        continue;
      }
      while (visible[cursor]?.type === 'directory') {
        pending.push(visible[cursor++]);
      }
      pending.push(visible[cursor++]);
    }
    return pending;
  }, [open, tree, slots, loadingMore, collapsedDirs, deferredFilter]);

  const allDirsCollapsed = useMemo(() => {
    let hasDir = false;
    for (const node of tree) {
      if (node.type === 'directory') {
        hasDir = true;
        if (!collapsedDirs.has(node.key)) {
          return false;
        }
      }
    }
    return hasDir;
  }, [tree, collapsedDirs]);

  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (!el) {
      return;
    }
    const prev = previousTree.current;
    const maxScroll = Math.max(0, el.scrollHeight - el.clientHeight);
    if (
      prev.slots !== slots &&
      prev.maxScroll > 0 &&
      el.scrollTop >= prev.maxScroll - 1
    ) {
      el.scrollTop = maxScroll;
    }
    previousTree.current = { slots, maxScroll };
  }, [slots, rows.length, viewport.height, open]);

  useEffect(() => {
    if (!open) {
      return;
    }
    const el = scrollRef.current;
    if (!el) {
      return;
    }
    const buffer = ROW_HEIGHT * ROW_OVERSCAN;
    let lastTop = el.scrollTop;
    const sync = () => {
      const scrollTop = el.scrollTop;
      const height = el.clientHeight;
      setViewport(prev =>
        Math.abs(prev.scrollTop - scrollTop) < buffer / 2 &&
        prev.height === height
          ? prev
          : { scrollTop, height },
      );
    };
    const onScroll = () => {
      const delta = Math.abs(el.scrollTop - lastTop);
      lastTop = el.scrollTop;
      if (delta >= buffer / 2) {
        flushSync(sync);
      } else {
        sync();
      }
    };
    sync();
    el.addEventListener('scroll', onScroll, { passive: true });
    const observer = new ResizeObserver(sync);
    observer.observe(el);
    return () => {
      el.removeEventListener('scroll', onScroll);
      observer.disconnect();
    };
  }, [open]);

  const centerRow =
    rows[Math.floor((viewport.scrollTop + viewport.height / 2) / ROW_HEIGHT)];
  const pendingIndex =
    centerRow?.type === 'pending' ? centerRow.index : undefined;
  useEffect(() => {
    if (open && pendingIndex !== undefined) {
      prioritize(pendingIndex);
    }
  }, [open, pendingIndex, prioritize]);

  const startResize = (event: React.PointerEvent<HTMLDivElement>) => {
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    setDragging(true);
  };

  const resize = (event: React.PointerEvent<HTMLDivElement>) => {
    if (!dragging || !paneRef.current) {
      return;
    }
    const left = paneRef.current.getBoundingClientRect().left;
    const next = Math.round(
      Math.min(Math.max(event.clientX - left, MIN_WIDTH), MAX_WIDTH),
    );
    setWidth(next);
  };

  const endResize = () => {
    if (dragging) {
      setDragging(false);
    }
  };

  const toggleDir = useCallback((dirKey: string) => {
    setToggledDirs(prev => {
      const next = new Set(prev);
      if (next.has(dirKey)) {
        next.delete(dirKey);
      } else {
        next.add(dirKey);
      }
      return next;
    });
  }, []);

  const toggleAllDirs = useCallback(() => {
    setExpandByDefault(allDirsCollapsed);
    setToggledDirs(new Set());
    if (scrollRef.current) {
      scrollRef.current.scrollTop = 0;
    }
  }, [allDirsCollapsed]);

  const handleSelect = useCallback(
    (path: string) => {
      setActivePath(path);
      onSelectFile(path);
    },
    [onSelectFile],
  );

  if (!open) {
    return null;
  }

  const firstRow = Math.min(
    Math.floor(viewport.scrollTop / ROW_HEIGHT),
    rows.length - Math.ceil(viewport.height / ROW_HEIGHT),
  );
  const startIndex = Math.max(0, firstRow - ROW_OVERSCAN);
  const endIndex = Math.min(
    rows.length,
    Math.ceil((viewport.scrollTop + viewport.height) / ROW_HEIGHT) +
      ROW_OVERSCAN,
  );
  const visibleRows = rows.slice(startIndex, endIndex);
  const topSpacer = startIndex * ROW_HEIGHT;
  const bottomSpacer = Math.max(0, (rows.length - endIndex) * ROW_HEIGHT);

  return (
    <aside
      ref={paneRef}
      aria-label="Changed files"
      className="relative flex h-full shrink-0 flex-col border-r bg-background max-md:fixed max-md:inset-y-0 max-md:left-0 max-md:z-40 max-md:w-72! max-md:shadow-lg"
      style={{ width }}
    >
      <div className="flex h-12 shrink-0 items-center gap-1.5 border-b px-3">
        <span className="text-sm font-medium text-foreground">Files</span>
        <span className="font-mono text-xs text-muted-foreground tabular-nums">
          {filteredFiles.length}
          {totalCount > files.length ? `/${totalCount}` : ''}
        </span>
        {loadingMore && <Spinner className="size-3 text-muted-foreground" />}
        <div className="ml-auto flex items-center gap-0.5">
          {!deferredFilter && tree.some(n => n.type === 'directory') && (
            <TooltipButton
              label={
                allDirsCollapsed ? 'Expand all folders' : 'Collapse all folders'
              }
              size="icon-xs"
              onClick={toggleAllDirs}
            >
              {allDirsCollapsed ? (
                <ChevronsUpDownIcon />
              ) : (
                <ChevronsDownUpIcon />
              )}
            </TooltipButton>
          )}
          <TooltipButton
            label="All pull requests"
            size="icon-xs"
            nativeButton={false}
            render={<Link href="/review" />}
          >
            <InboxIcon />
          </TooltipButton>
          <TooltipButton
            label="Hide file tree"
            size="icon-xs"
            className="md:hidden"
            onClick={onClose}
          >
            <XIcon />
          </TooltipButton>
        </div>
      </div>

      <div className="shrink-0 p-2 pb-1.5">
        <Input
          placeholder={`Filter PR #${pullRef.number} files…`}
          value={filter}
          onChange={event => {
            setFilter(event.target.value);
            if (scrollRef.current) {
              scrollRef.current.scrollTop = 0;
            }
          }}
          className="h-8 text-xs"
        />
      </div>

      <ReviewScrollArea
        viewportRef={scrollRef}
        label="Changed file tree"
        contentClassName="px-1.5 pb-3"
      >
        {loading ? (
          <div className="flex flex-col gap-1.5 p-1">
            {Array.from({ length: 8 }, (_, index) => (
              <Skeleton key={index} className="h-6 w-full rounded-md" />
            ))}
          </div>
        ) : rows.length === 0 ? (
          <p className="px-2 py-4 text-xs text-muted-foreground">
            No matching files.
          </p>
        ) : (
          <div>
            {topSpacer > 0 && (
              <div style={{ height: topSpacer }} aria-hidden="true" />
            )}
            {visibleRows.map(row => {
              if (row.type === 'pending') {
                return (
                  <div
                    key={`pending:${row.index}`}
                    style={{ height: ROW_HEIGHT }}
                    className="flex items-center px-2"
                    aria-hidden="true"
                  >
                    <Skeleton className="h-3 w-3/4" />
                  </div>
                );
              }
              const paddingLeft = 6 + row.depth * 14;
              if (row.type === 'directory') {
                const rawKey = row.key.slice(4);
                return (
                  <Button
                    variant="ghost"
                    size="xs"
                    key={row.key}
                    type="button"
                    aria-expanded={row.open}
                    title={rawKey}
                    disabled={Boolean(deferredFilter)}
                    onClick={() => toggleDir(rawKey)}
                    style={{ height: ROW_HEIGHT, paddingLeft }}
                    className="w-full justify-start gap-1.5 text-left text-muted-foreground"
                  >
                    {row.open ? (
                      <ChevronDownIcon className="size-3.5 shrink-0 opacity-70" />
                    ) : (
                      <ChevronRightIcon className="size-3.5 shrink-0 opacity-70" />
                    )}
                    {row.open ? (
                      <FolderOpenIcon className="size-3.5 shrink-0 opacity-80" />
                    ) : (
                      <FolderIcon className="size-3.5 shrink-0 opacity-80" />
                    )}
                    <span className="min-w-0 flex-1 truncate font-medium">
                      {row.label}
                    </span>
                    {!row.open && (
                      <span className="shrink-0 font-mono text-[10px] opacity-60 tabular-nums">
                        {row.fileCount}
                      </span>
                    )}
                  </Button>
                );
              }

              const { file } = row;
              const isViewed = viewed.has(file.path);
              const isActive = activePath === file.path;
              return (
                <Button
                  variant="ghost"
                  size="xs"
                  key={row.key}
                  type="button"
                  title={file.path}
                  onClick={() => handleSelect(file.path)}
                  style={{ height: ROW_HEIGHT, paddingLeft: paddingLeft + 14 }}
                  className={cn(
                    'w-full justify-start gap-1.5 text-left font-normal',
                    isActive && 'bg-accent font-medium text-accent-foreground',
                    isViewed && !isActive && 'opacity-55',
                  )}
                >
                  <FileTypeIcon
                    path={file.path}
                    className="size-3.5 shrink-0"
                  />
                  <span className="min-w-0 flex-1 truncate">{row.name}</span>
                  {isViewed && (
                    <CheckIcon className="size-3 shrink-0 text-chart-2" />
                  )}
                  <span className="flex shrink-0 items-center gap-1 font-mono text-[10px] tabular-nums">
                    {file.additions > 0 && (
                      <span className="text-chart-2">+{file.additions}</span>
                    )}
                    {file.deletions > 0 && (
                      <span className="text-destructive">
                        −{file.deletions}
                      </span>
                    )}
                  </span>
                </Button>
              );
            })}
            {bottomSpacer > 0 && (
              <div style={{ height: bottomSpacer }} aria-hidden="true" />
            )}
          </div>
        )}
      </ReviewScrollArea>

      <div
        role="separator"
        aria-orientation="vertical"
        aria-label="Resize file tree"
        onPointerDown={startResize}
        onPointerMove={resize}
        onPointerUp={endResize}
        onPointerCancel={endResize}
        className={cn(
          'absolute inset-y-4 right-0 z-10 w-1.5 cursor-col-resize rounded-full transition-colors hover:bg-primary/40 max-md:hidden',
          dragging && 'bg-primary/60',
        )}
      />
    </aside>
  );
});
