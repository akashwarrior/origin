import { SidebarTrigger } from '@/components/ui/sidebar';
import { ScrollArea } from '@/components/ui/scroll-area';

export default function SettingsLayout({ children }: LayoutProps<'/settings'>) {
  return (
    <div className="relative flex min-h-0 flex-1 flex-col">
      <SidebarTrigger collapsedOnly className="absolute top-3 left-3 z-10" />
      <ScrollArea className="min-h-0 flex-1">
        <div className="mx-auto w-full max-w-2xl px-5 pt-14 pb-16 sm:px-6 lg:pt-20">
          {children}
        </div>
      </ScrollArea>
    </div>
  );
}
