import { useId } from 'react';

import { cn } from '@/lib/utils';

/**
 * The brand mark: four lobes joined around a rounded-square opening. Inside a `group/logo`, hovering
 * the group turns it a quarter.
 */
export function BrandMark({ className }: { className?: string }) {
  const mask = useId();
  return (
    // Overflow stays visible: turned 45°, the lobes reach past the square viewBox.
    <svg
      viewBox="0 0 32 32"
      overflow="visible"
      aria-hidden
      className={cn('size-6 overflow-visible', className)}
    >
      <mask id={mask}>
        <g fill="white">
          <circle cx="8.5" cy="8.5" r="8.5" />
          <circle cx="23.5" cy="8.5" r="8.5" />
          <circle cx="8.5" cy="23.5" r="8.5" />
          <circle cx="23.5" cy="23.5" r="8.5" />
          <rect x="8.5" y="8.5" width="15" height="15" />
        </g>
        <rect x="10" y="10" width="12" height="12" rx="3.2" fill="black" />
      </mask>
      <g
        className={
          'origin-center transition-transform duration-700 ease-out group-hover/logo:rotate-90'
        }
      >
        <rect
          width="32"
          height="32"
          className="fill-primary"
          mask={`url(#${mask})`}
        />
      </g>
    </svg>
  );
}
