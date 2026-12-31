import { HydrationBoundary } from '@tanstack/react-query';
import { cookies } from 'next/headers';
import type { SignedInUser } from '@/lib/auth';
import { prefetch } from '@/lib/queries.server';
import { SidebarInset, SidebarProvider } from '@/components/ui/sidebar';
import { AppSidebar } from '@/components/shell/app-sidebar';

export async function Workspace({
  user,
  children,
}: {
  user: SignedInUser;
  children: React.ReactNode;
}) {
  const cookieStore = await cookies();

  return (
    <SidebarProvider
      defaultOpen={cookieStore.get('sidebar_state')?.value !== 'false'}
    >
      <HydrationBoundary state={prefetch.agentSessions(user.id)}>
        <AppSidebar user={{ name: user.name, image: user.image }} />
      </HydrationBoundary>

      <SidebarInset className="h-svh overflow-hidden md:h-[calc(100svh-1rem)]">
        {children}
      </SidebarInset>
    </SidebarProvider>
  );
}
