'use client';

import { type PointerEvent, type ReactNode, useRef, useState } from 'react';

import { cn } from '@/lib/utils';
import { savePaneWidth } from '@/lib/workspace-pane';

const MIN_WIDTH = 360;
const MAIN_MIN_WIDTH = 420;

export function RightPane({
  open,
  expanded,
  initialWidth,
  animate = true,
  persistWidth = true,
  children,
}: {
  open: boolean;
  expanded: boolean;
  initialWidth: number | null;
  /** Set false on diff-heavy pages to avoid 60fps Shadow DOM ResizeObserver thrashing. */
  animate?: boolean;
  persistWidth?: boolean;
  children: ReactNode;
}) {
  const [width, setWidth] = useState(initialWidth ?? 560);
  const [dragging, setDragging] = useState(false);
  const latestWidth = useRef(width);
  const pane = useRef<HTMLElement>(null);

  const startResize = (event: PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) {
      return;
    }
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    setDragging(true);
  };

  const resize = (event: PointerEvent<HTMLDivElement>) => {
    if (!event.currentTarget.hasPointerCapture(event.pointerId)) {
      return;
    }
    const bounds = pane.current?.parentElement?.getBoundingClientRect();
    if (!bounds || bounds.width < MIN_WIDTH + MAIN_MIN_WIDTH) {
      return;
    }
    const next = Math.round(
      Math.min(
        Math.max(bounds.right - event.clientX, MIN_WIDTH),
        bounds.width - MAIN_MIN_WIDTH,
      ),
    );
    latestWidth.current = next;
    setWidth(next);
  };

  const endResize = () => {
    if (!dragging) {
      return;
    }
    setDragging(false);
    if (persistWidth) {
      savePaneWidth(latestWidth.current);
    }
  };

  return (
    <aside
      ref={pane}
      aria-label="Workspace"
      inert={!open}
      className={cn(
        'relative flex shrink-0 justify-start overflow-hidden',
        animate &&
          !dragging &&
          'transition-[width] duration-300 ease-out motion-reduce:transition-none',
        expanded && open && 'min-w-0 flex-1',
        '@max-[780px]/split:absolute @max-[780px]/split:inset-0 @max-[780px]/split:z-40 @max-[780px]/split:w-full! @max-[780px]/split:max-w-full! @max-[780px]/split:bg-background',
        !open && '@max-[780px]/split:hidden',
      )}
      style={
        expanded && open
          ? undefined
          : {
              width: open ? width : 0,
              maxWidth: `calc(100% - ${MAIN_MIN_WIDTH}px)`,
            }
      }
    >
      {!expanded && (
        <div
          role="separator"
          aria-orientation="vertical"
          aria-label="Resize panel"
          onPointerDown={startResize}
          onPointerMove={resize}
          onLostPointerCapture={endResize}
          className={cn(
            'absolute inset-y-4 left-0 z-10 w-1.5 cursor-col-resize touch-none rounded-full transition-colors hover:bg-primary/40 @max-[780px]/split:hidden',
            dragging && 'bg-primary/60',
          )}
        />
      )}
      <div className="flex min-w-0 flex-1 flex-col overflow-hidden border-l bg-background @max-[780px]/split:border-0">
        {children}
      </div>
    </aside>
  );
}
