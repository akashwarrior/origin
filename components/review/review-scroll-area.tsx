'use client';

import type { ReactNode, Ref } from 'react';

import { ScrollArea, ScrollAreaContent } from '@/components/ui/scroll-area';

// The virtualizers and the thumb must read the same viewport. Content observes
// height changes even when the viewport itself hasn't resized.
export function ReviewScrollArea({
  viewportRef,
  label,
  contentClassName,
  children,
}: {
  viewportRef: Ref<HTMLDivElement>;
  label: string;
  contentClassName: string;
  children: ReactNode;
}) {
  return (
    <ScrollArea
      className="min-h-0 min-w-0 flex-1"
      viewportProps={{
        ref: viewportRef,
        'aria-label': label,
        className: 'overscroll-contain focus-visible:ring-inset',
        style: { overflowX: 'hidden', overflowAnchor: 'none' },
      }}
    >
      <ScrollAreaContent className={contentClassName} style={{ minWidth: 0 }}>
        {children}
      </ScrollAreaContent>
    </ScrollArea>
  );
}
