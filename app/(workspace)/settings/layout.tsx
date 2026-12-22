import { SidebarOpenToggle } from "@/components/shell/sidebar-toggle";
import { ScrollArea } from "@/components/ui/scroll-area";

export default function SettingsLayout({ children }: LayoutProps<"/settings">) {
  return (
    <div className="relative flex min-h-0 flex-1 flex-col">
      <SidebarOpenToggle className="absolute top-3 left-3 z-10" />
      <ScrollArea className="min-h-0 flex-1">
        <div className="mx-auto w-full max-w-2xl px-6 pt-16 pb-24 lg:pt-24">{children}</div>
      </ScrollArea>
    </div>
  );
}
