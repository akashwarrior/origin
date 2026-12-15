"use client";

import { createContext, useContext, type CSSProperties } from "react";

import { AppSidebar } from "@/components/shell/app-sidebar";
import { SidebarOpenToggle } from "@/components/shell/sidebar-toggle";
import { SidebarInset, SidebarProvider } from "@/components/ui/sidebar";
import { cn } from "@/lib/utils";

export type SignedInUser = {
  id: string;
  name: string;
  email: string;
  emailVerified: boolean;
  image?: string | null;
};

const UserContext = createContext<SignedInUser | null>(null);

export function useUser() {
  const user = useContext(UserContext);
  if (!user) throw new Error("useUser must be used inside AppShell");
  return user;
}

export function AppShell({
  user,
  sidebarOpen,
  children,
}: {
  user: SignedInUser;
  sidebarOpen: boolean;
  children: React.ReactNode;
}) {
  return (
    <UserContext value={user}>
      <SidebarProvider
        defaultOpen={sidebarOpen}
        style={{ "--sidebar-width": "18rem" } as CSSProperties}
      >
        <AppSidebar user={user} />

        <SidebarInset className="h-svh overflow-hidden md:h-[calc(100svh-1rem)]">
          {children}
        </SidebarInset>
      </SidebarProvider>
    </UserContext>
  );
}

export function PageHeader({
  children,
  className,
}: {
  children?: React.ReactNode;
  className?: string;
}) {
  return (
    <header
      className={cn(
        "flex h-14 shrink-0 items-center gap-2 border-b px-3",
        className,
      )}
    >
      <SidebarOpenToggle className="-ml-1" />
      {children}
    </header>
  );
}
