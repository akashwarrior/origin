import { HydrationBoundary } from '@tanstack/react-query';
import { cookies, headers } from 'next/headers';
import type { ReactNode } from 'react';

import { SidebarInset, SidebarProvider } from '@/components/ui/sidebar';
import type { SignedInUser } from '@/lib/auth';
import { prefetch } from '@/lib/queries.server';
import { currentMinute } from '@/lib/sessions/time';

import { AppSidebar } from './app-sidebar';

export async function Workspace({
  user,
  children,
}: {
  user: Pick<SignedInUser, 'id' | 'name' | 'image'>;
  children: ReactNode;
}) {
  const sessions = prefetch.agentSessions(user.id);
  const [cookieStore, requestHeaders] = await Promise.all([
    cookies(),
    headers(),
  ]);
  const timeZone =
    requestHeaders.get('x-vercel-ip-timezone') ??
    Intl.DateTimeFormat().resolvedOptions().timeZone;
  const clock = { now: currentMinute(), timeZone };

  return (
    <SidebarProvider
      defaultOpen={cookieStore.get('sidebar_state')?.value !== 'false'}
    >
      <HydrationBoundary state={sessions}>
        <AppSidebar
          user={{ name: user.name, image: user.image }}
          clock={clock}
        />
      </HydrationBoundary>

      <SidebarInset className="h-svh overflow-hidden md:h-[calc(100svh-1rem)]">
        {children}
      </SidebarInset>
    </SidebarProvider>
  );
}
