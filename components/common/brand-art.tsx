import Image from 'next/image';

import { cn } from '@/lib/utils';
import art from '@/public/brand/folio.png';

/** The brand illustration: multiplied onto light pages, inverted back to blue on dark ones. */
export function BrandArt({
  className,
  sizes,
}: {
  className?: string;
  sizes: string;
}) {
  return (
    <Image
      src={art}
      alt=""
      preload
      sizes={sizes}
      className={cn(
        'pointer-events-none select-none mix-blend-multiply dark:mix-blend-screen dark:invert dark:hue-rotate-180',
        className,
      )}
    />
  );
}
