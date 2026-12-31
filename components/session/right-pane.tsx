'use client';

import { useRef, useState } from 'react';
import { cn } from '@/lib/utils';
import { savePaneWidth } from '@/lib/workspace-pane';

const MIN_WIDTH = 360;
/** Room the main card keeps while the pane is being widened. */
const MAIN_MIN_WIDTH = 420;

/**
 * The session page's right panel, a resizable split on the right of the main card. The server's HTML
 * already has it at its saved width, so there is no flicker on load. It stays mounted while closed so
 * its tabs (terminals, side chats) keep their state.
 */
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
  /** The width the person last left it at (a cookie), or null for the default. */
  initialWidth: number | null;
  /** Set false on diff-heavy pages to avoid 60fps Shadow DOM ResizeObserver thrashing. */
  animate?: boolean;
  persistWidth?: boolean;
  children: React.ReactNode;
}) {
  const [width, setWidth] = useState(initialWidth ?? 560);
  const [dragging, setDragging] = useState(false);
  const latestWidth = useRef(width);
  const pane = useRef<HTMLElement>(null);

  const startResize = (event: React.PointerEvent<HTMLDivElement>) => {
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    setDragging(true);
  };

  const resize = (event: React.PointerEvent<HTMLDivElement>) => {
    const bounds = pane.current?.parentElement?.getBoundingClientRect();
    if (!dragging || !bounds || bounds.width < MIN_WIDTH + MAIN_MIN_WIDTH) {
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
          onPointerUp={endResize}
          onPointerCancel={endResize}
          className={cn(
            'absolute inset-y-4 left-0 z-10 w-1.5 cursor-col-resize rounded-full transition-colors hover:bg-primary/40 @max-[780px]/split:hidden',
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
