import type { Metadata } from 'next';
import Link from 'next/link';

import { ArrowLeftIcon } from '@/components/common/contour';
import { BrandMark } from '@/components/common/logo';
import { Button } from '@/components/ui/button';
import { BRAND } from '@/lib/brand';

export const metadata: Metadata = { title: 'Page not found' };

export default function NotFound() {
  return (
    <main className="flex min-h-svh flex-col items-center px-6">
      <Link
        href="/"
        aria-label={`${BRAND.name} home`}
        className="group/logo my-7 flex items-center gap-2 text-2xl font-semibold tracking-tighter sm:my-9"
      >
        <BrandMark />
        {BRAND.name}
      </Link>
      <section className="flex flex-1 flex-col items-center justify-center pt-8 pb-28 text-center">
        <div
          aria-hidden="true"
          className="flex items-center gap-[0.055em] text-[clamp(6rem,25vw,10rem)] leading-none font-light"
        >
          4<BrandMark className="size-[0.68em]" />4
        </div>
        <h1 className="mt-6 text-3xl font-light tracking-tight text-balance sm:text-4xl">
          <span className="sr-only">404 · </span>Page not found
        </h1>
        <p className="mt-3 max-w-sm text-balance text-muted-foreground">
          The page may have moved, or you may not have access to it.
        </p>
        <Button
          nativeButton={false}
          render={<Link href="/" />}
          className="mt-7 h-11 gap-2 rounded-full px-5"
        >
          <ArrowLeftIcon />
          Back to home
        </Button>
      </section>
    </main>
  );
}
