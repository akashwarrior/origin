"use client";

import { QueryClientProvider } from "@tanstack/react-query";
import { useAtomValue } from "jotai";
import { MotionConfig } from "motion/react";
import { ThemeProvider } from "next-themes";
import { useEffect } from "react";

import { Toaster } from "@/components/ui/sonner";
import { TooltipProvider } from "@/components/ui/tooltip";
import { preferencesAtom } from "@/lib/preferences";
import { getQueryClient } from "@/lib/queries";

/** The app's client context: queries, theme, the motion preference, tooltips and toasts. */
export function Providers({ children }: { children: React.ReactNode }) {
  const { reduceMotion } = useAtomValue(preferencesAtom);

  useEffect(() => {
    document.documentElement.toggleAttribute("data-reduce-motion", reduceMotion);
  }, [reduceMotion]);

  return (
    <QueryClientProvider client={getQueryClient()}>
      <ThemeProvider attribute="class" defaultTheme="system" enableSystem disableTransitionOnChange>
        <MotionConfig reducedMotion={reduceMotion ? "always" : "user"}>
          <TooltipProvider>{children}</TooltipProvider>
        </MotionConfig>
        <Toaster position="top-right" />
      </ThemeProvider>
    </QueryClientProvider>
  );
}
