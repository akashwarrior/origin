'use client';

import { useQueryClient } from '@tanstack/react-query';
import {
  confirmLeave,
  redirectAfterLogout,
} from '@/components/session/unsaved-changes';
import Link from 'next/link';
import { useTheme } from 'next-themes';
import { useState } from 'react';
import { toast } from 'sonner';
import {
  ChevronsUpDownIcon,
  ContrastIcon,
  LogOutIcon,
  MonitorIcon,
  MoonIcon,
  SettingsIcon,
  SunIcon,
} from '@/components/common/contour';

import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar';
import { Button } from '@/components/ui/button';
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '@/components/ui/popover';
import { Separator } from '@/components/ui/separator';
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group';
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from '@/components/ui/tooltip';
import {
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
} from '@/components/ui/sidebar';
import type { SignedInUser } from '@/lib/auth';
import { authClient } from '@/lib/auth-client';
import { errorMessage } from '@/lib/utils';

export const THEMES = [
  { value: 'system', label: 'System', icon: MonitorIcon },
  { value: 'light', label: 'Light', icon: SunIcon },
  { value: 'dark', label: 'Dark', icon: MoonIcon },
] as const;

function useSignOut() {
  const queryClient = useQueryClient();
  const [pending, setPending] = useState(false);

  async function signOut() {
    if (pending) {
      return;
    }
    setPending(true);
    try {
      const { error } = await authClient.signOut();
      if (error) {
        throw new Error(error.message || 'Could not log out');
      }
      queryClient.clear();
      // A full navigation also drops the router's cached authenticated pages.
      redirectAfterLogout();
    } catch (error) {
      toast.error(errorMessage(error, 'Could not log out'));
      setPending(false);
    }
  }

  return { signOut, pending };
}

function initials(name: string) {
  return name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map(part => part[0]!.toUpperCase())
    .join('');
}

export type AvatarUser = Pick<SignedInUser, 'name' | 'image'>;

export function UserAvatar({
  user,
  className,
}: {
  user: AvatarUser;
  className?: string;
}) {
  return (
    <Avatar className={className}>
      <AvatarImage src={user.image || undefined} alt="" />
      <AvatarFallback className="bg-primary/10 text-xs font-semibold text-primary">
        {initials(user.name)}
      </AvatarFallback>
    </Avatar>
  );
}

export function NavUser({ user }: { user: AvatarUser }) {
  const { signOut, pending } = useSignOut();
  const { theme, setTheme } = useTheme();
  const [open, setOpen] = useState(false);
  const row =
    'w-full justify-start gap-2.5 px-2.5 font-normal hover:bg-accent dark:hover:bg-accent [&_svg]:text-muted-foreground';

  return (
    <SidebarMenu>
      <SidebarMenuItem>
        <Popover open={open} onOpenChange={setOpen}>
          <PopoverTrigger
            render={
              <SidebarMenuButton
                size="lg"
                className="font-medium data-popup-open:bg-sidebar-accent"
              />
            }
          >
            <UserAvatar user={user} />
            <span className="truncate">{user.name}</span>
            <ChevronsUpDownIcon className="ml-auto text-muted-foreground" />
          </PopoverTrigger>
          <PopoverContent
            aria-label="Account options"
            side="top"
            align="start"
            sideOffset={8}
            className="max-h-(--available-height) w-(--anchor-width) gap-0.5 overflow-y-auto rounded-xl p-1.5 shadow-lg"
          >
            <Button
              variant="ghost"
              className={row}
              nativeButton={false}
              render={<Link href="/settings/general" />}
              onClick={() => setOpen(false)}
            >
              <SettingsIcon />
              Settings
            </Button>
            <div className="flex items-center gap-2.5 py-1 pr-1.5 pl-2.5">
              <ContrastIcon className="size-4 text-muted-foreground" />
              Theme
              <ToggleGroup
                aria-label="Theme"
                value={[theme ?? 'system']}
                onValueChange={([value]) => {
                  if (value) {
                    setTheme(value);
                  }
                }}
                spacing={0.5}
                className="ml-auto rounded-lg bg-muted p-0.5 dark:bg-background/70"
              >
                {THEMES.map(({ value, label, icon: Icon }) => (
                  <Tooltip key={value}>
                    <TooltipTrigger
                      render={
                        <ToggleGroupItem
                          value={value}
                          aria-label={label}
                          className="h-7 min-w-8 rounded-md px-2 text-muted-foreground hover:bg-transparent aria-pressed:bg-background aria-pressed:text-foreground aria-pressed:shadow-xs aria-pressed:ring-1 aria-pressed:ring-foreground/7 dark:aria-pressed:bg-accent"
                        />
                      }
                    >
                      <Icon />
                    </TooltipTrigger>
                    <TooltipContent>{label}</TooltipContent>
                  </Tooltip>
                ))}
              </ToggleGroup>
            </div>
            <Separator className="my-1" />
            <Button
              variant="ghost"
              className={row}
              disabled={pending}
              onClick={() => confirmLeave(signOut)}
            >
              <LogOutIcon />
              {pending ? 'Logging out…' : 'Log out'}
            </Button>
          </PopoverContent>
        </Popover>
      </SidebarMenuItem>
    </SidebarMenu>
  );
}
