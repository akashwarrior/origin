import Image from 'next/image';
import type { ComponentProps } from 'react';
import { Streamdown, type StreamdownProps } from 'streamdown';

import { cn } from '@/lib/utils';

// Inline images must stay valid inside a Markdown paragraph.
function MarkdownImage({ src, alt, className }: ComponentProps<'img'>) {
  if (typeof src !== 'string' || !src) {
    return null;
  }

  return (
    <a
      href={src}
      target="_blank"
      rel="noopener noreferrer"
      className="my-2 block max-w-full overflow-hidden rounded-lg border border-border/80 bg-muted/20 shadow-2xs"
    >
      <Image
        src={src}
        alt={alt ?? ''}
        width={1280}
        height={800}
        unoptimized
        className={cn('h-auto max-h-[460px] w-full object-contain', className)}
      />
    </a>
  );
}

const components = { img: MarkdownImage };
const controls = { table: false, code: false, mermaid: false };

export function Markdown(props: Pick<StreamdownProps, 'children' | 'mode'>) {
  return <Streamdown controls={controls} components={components} {...props} />;
}
