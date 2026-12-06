"use client";

import type { ReactNode } from "react";

import { Button } from "@/components/ui/button";
import { Kbd, KbdGroup } from "@/components/ui/kbd";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { useIsApple } from "@/hooks/use-hotkeys";
import { hotkeyLabels } from "@/lib/hotkey";

export function Keys({ hotkey }: { hotkey: string }) {
  const apple = useIsApple();
  return (
    <KbdGroup>
      {hotkeyLabels(hotkey, apple).map((part, index) => (
        <Kbd key={`${part}-${index}`}>{part}</Kbd>
      ))}
    </KbdGroup>
  );
}

/** A tooltip's label with its keyboard shortcut: "New tab Alt T". */
export function Shortcut({ label, hotkey }: { label: string; hotkey: string }) {
  return (
    <>
      {label} <Keys hotkey={hotkey} />
    </>
  );
}

/**
 * An icon button whose label is its accessible name and its tooltip (which may add a shortcut).
 * The icon goes in `children`.
 */
export function TooltipButton({
  label,
  tooltip,
  side,
  size = "icon-sm",
  variant = "ghost",
  children,
  ...props
}: Omit<React.ComponentProps<typeof Button>, "aria-label"> & {
  label: string;
  /** Shown instead of the label, e.g. with a keyboard shortcut. */
  tooltip?: ReactNode;
  side?: React.ComponentProps<typeof TooltipContent>["side"];
}) {
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <Button
            type="button"
            size={size}
            variant={variant}
            aria-label={label}
            {...props}
          />
        }
      >
        {children}
      </TooltipTrigger>
      <TooltipContent side={side}>{tooltip ?? label}</TooltipContent>
    </Tooltip>
  );
}
