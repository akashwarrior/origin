import Image from 'next/image';
import type { ComponentPropsWithoutRef } from 'react';
import {
  defaultUrlTransform,
  Streamdown,
  type StreamdownProps,
} from 'streamdown';

import { cn } from '@/lib/utils';

/** Models occasionally emit `//api/assets/...` (protocol-relative), which breaks image loading. */
function normalizeAssetUrl(url: string) {
  return url.replace(/^\/+(api\/assets\/)/i, '/$1');
}

const transformUrl: NonNullable<StreamdownProps['urlTransform']> = (
  url,
  key,
  node,
) => defaultUrlTransform(normalizeAssetUrl(url), key, node);

/**
 * Renders Markdown images using phrasing elements only (`<a>` + `<img>`), avoiding Streamdown's
 * default `<div>` image wrapper which causes a React `<p> > <div>` hydration error whenever a
 * caption and image share a paragraph.
 */
function MarkdownImage({
  src,
  alt,
  className,
}: ComponentPropsWithoutRef<'img'> & { node?: unknown }) {
  if (typeof src !== 'string' || !src) {
    return null;
  }
  const normalized = normalizeAssetUrl(src);
  return (
    <a
      href={normalized}
      target="_blank"
      rel="noopener noreferrer"
      className="my-2 block max-w-full overflow-hidden rounded-lg border border-border/80 bg-muted/20 shadow-2xs"
    >
      <Image
        src={normalized}
        alt={alt ?? ''}
        width={1280}
        height={800}
        unoptimized
        className={cn('h-auto max-h-[460px] w-full object-contain', className)}
      />
    </a>
  );
}

export function Markdown({
  components,
  urlTransform,
  ...props
}: StreamdownProps) {
  return (
    <Streamdown
      urlTransform={urlTransform ?? transformUrl}
      controls={{
        table: false,
        code: false,
        mermaid: false,
      }}
      components={{
        img: MarkdownImage,
        ...components,
      }}
      {...props}
    />
  );
}
