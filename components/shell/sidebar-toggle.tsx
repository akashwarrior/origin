"use client";

import { PanelLeftIcon } from "@/components/common/contour";

import { Shortcut, TooltipButton } from "@/components/common/tooltip-button";
import { useSidebar } from "@/components/ui/sidebar";

/** Shows or hides the sidebar (Ctrl/⌘+B); on mobile, opens or closes its sheet. */
export function SidebarToggle({ className }: { className?: string }) {
  const { open, isMobile, openMobile, toggleSidebar } = useSidebar();
  const label = (isMobile ? openMobile : open) ? "Close sidebar" : "Open sidebar";
  return (
    <TooltipButton
      label={label}
      tooltip={isMobile ? label : <Shortcut label={label} hotkey="mod+b" />}
      onClick={toggleSidebar}
      className={className}
    >
      <PanelLeftIcon />
    </TooltipButton>
  );
}

/** The toggle for where the page begins, shown only while the sidebar is hidden. */
export function SidebarOpenToggle({ className }: { className?: string }) {
  const { open, isMobile } = useSidebar();
  return isMobile || !open ? <SidebarToggle className={className} /> : null;
}
