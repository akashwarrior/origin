'use client';

import { QueryClientProvider } from '@tanstack/react-query';
import { atom, useAtomValue } from 'jotai';
import { MotionConfig } from 'motion/react';
import { ThemeProvider } from 'next-themes';
import { type ReactNode, useEffect } from 'react';

import { Toaster } from '@/components/ui/sonner';
import { TooltipProvider } from '@/components/ui/tooltip';
import { preferencesAtom } from '@/lib/preferences';
import { getQueryClient } from '@/lib/queries';

const reduceMotionAtom = atom(get => get(preferencesAtom).reduceMotion);

export function Providers({ children }: { children: ReactNode }) {
  const reduceMotion = useAtomValue(reduceMotionAtom);

  useEffect(() => {
    document.documentElement.toggleAttribute(
      'data-reduce-motion',
      reduceMotion,
    );
  }, [reduceMotion]);

  return (
    <QueryClientProvider client={getQueryClient()}>
      <ThemeProvider attribute="class" disableTransitionOnChange>
        <MotionConfig reducedMotion={reduceMotion ? 'always' : 'user'}>
          <TooltipProvider>{children}</TooltipProvider>
        </MotionConfig>
        <Toaster position="top-right" />
      </ThemeProvider>
    </QueryClientProvider>
  );
}
