import Link from "next/link";
import type { ReactNode } from "react";

import { BrandMark } from "@/components/common/logo";
import { BrandArt } from "@/components/common/brand-art";
import { BRAND } from "@/lib/brand";

/** Sign in and sign up: the brand artwork beside the form (a masthead above it on small screens). */
export default function AuthLayout({ children }: Readonly<{ children: ReactNode }>) {
  return (
    <main className="min-h-svh md:grid md:grid-cols-2">
      <aside className="relative isolate flex h-32 items-center overflow-hidden bg-primary/5 px-6 sm:h-44 md:sticky md:top-0 md:h-svh md:items-start md:p-12">
        <BrandArt
          sizes="50vw"
          className="absolute top-1/2 right-0 -z-10 w-1/2 -translate-y-1/2 mask-x-from-70% mask-x-to-100% md:inset-0 md:size-full md:translate-y-0 md:object-cover md:mask-none"
        />
        <Link
          href="/"
          aria-label={`${BRAND.name} home`}
          className="group/logo flex items-center gap-2 text-2xl font-semibold tracking-tighter"
        >
          <BrandMark className="size-6" />
          {BRAND.name}
        </Link>
      </aside>
      <section className="flex justify-center px-6 py-10 md:min-h-svh md:items-center md:px-8 md:py-12 lg:px-12">
        <div className="w-full max-w-sm [&_[data-slot=input]]:h-10 [&_[data-slot=input-group]]:h-10">
          {children}
        </div>
      </section>
    </main>
  );
}
