"use client";

import type { ReactNode } from "react";
import { PopoverContent } from "@/components/ui/popover";

/** Keep the search field slightly softer than the result rows. */
export function CommandPopoverContent({
  align,
  children,
}: {
  align: "start" | "end";
  children: ReactNode;
}) {
  return (
    <PopoverContent
      align={align}
      className="w-80 max-w-[calc(100vw-2rem)] overflow-hidden rounded-xl p-0 [&_[data-slot=input-group]]:rounded-md!"
    >
      {children}
    </PopoverContent>
  );
}
