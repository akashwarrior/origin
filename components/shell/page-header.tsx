import type { ReactNode } from 'react';

import { SidebarTrigger } from '@/components/ui/sidebar';
import { cn } from '@/lib/utils';

export function PageHeader({
  children,
  className,
}: {
  children?: ReactNode;
  className?: string;
}) {
  return (
    <header
      className={cn(
        'flex h-14 shrink-0 items-center gap-2 border-b px-3',
        className,
      )}
    >
      <SidebarTrigger collapsedOnly className="-ml-1" />
      {children}
    </header>
  );
}
