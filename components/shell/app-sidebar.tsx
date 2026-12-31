'use client';

import { useQueryErrorResetBoundary } from '@tanstack/react-query';
import { catchError, type ErrorInfo } from 'next/error';
import Link from 'next/link';
import { PinIcon, PinOffIcon } from 'lucide-react';
import { useParams, usePathname, useRouter } from 'next/navigation';
import { Suspense, useState } from 'react';
import {
  ArrowLeftIcon,
  BotIcon,
  BrainIcon,
  ChartPieIcon,
  MoreHorizontalIcon,
  PencilIcon,
  ReviewIcon,
  SearchIcon,
  SlidersHorizontalIcon,
  SquarePenIcon,
  Trash2Icon,
} from '@/components/common/contour';

import { GitHubMark } from '@/components/common/github-mark';
import { BrandMark } from '@/components/common/logo';
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from '@/components/ui/tooltip';
import {
  machineLabels,
  SessionStatusIcon,
  sessionStatusLabel,
} from '@/components/common/session-status';
import { Keys } from '@/components/common/tooltip-button';
import { CommandMenu } from '@/components/shell/command-menu';
import { NavUser, type AvatarUser } from '@/components/shell/nav-user';
import {
  DeleteSessionDialog,
  SessionTitleInput,
  useSessionPower,
} from '@/components/session/session-actions';
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger,
} from '@/components/ui/context-menu';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarGroupContent,
  SidebarGroupLabel,
  SidebarHeader,
  SidebarMenu,
  SidebarMenuAction,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarMenuSkeleton,
  SidebarTrigger,
  useSidebar,
} from '@/components/ui/sidebar';
import { useHotkeys } from '@/hooks/use-hotkeys';
import { useAgentSessions, useUpdateAgentSession } from '@/hooks/use-sessions';
import { BRAND } from '@/lib/brand';
import type { SessionSummary } from '@/lib/sessions/session-types';
import { recencyGroup, shortTimeAgo } from '@/lib/sessions/time';
import {
  SETTINGS_SECTIONS,
  type SettingsSectionId,
} from '@/lib/settings-sections';
import { cn } from '@/lib/utils';

const SETTINGS_ICONS: Record<SettingsSectionId, React.ComponentType> = {
  general: SlidersHorizontalIcon,
  usage: ChartPieIcon,
  agent: BotIcon,
  memory: BrainIcon,
  github: GitHubMark,
};

function SessionActionItems({
  session,
  menu,
  onRename,
  onDelete,
}: {
  session: SessionSummary;
  menu: 'context' | 'dropdown';
  onRename: () => void;
  onDelete: () => void;
}) {
  const Item = menu === 'context' ? ContextMenuItem : DropdownMenuItem;
  const Separator =
    menu === 'context' ? ContextMenuSeparator : DropdownMenuSeparator;
  const update = useUpdateAgentSession(session.id);
  const power = useSessionPower(session);

  return (
    <>
      <Item onClick={() => update.mutate({ pinned: !session.pinned })}>
        {session.pinned ? <PinOffIcon /> : <PinIcon />}
        {session.pinned ? 'Unpin' : 'Pin'}
      </Item>
      <Item onClick={onRename}>
        <PencilIcon />
        Rename
      </Item>
      <Separator />
      {power && (
        <Item onClick={power.run}>
          <power.Icon />
          {power.label}
        </Item>
      )}
      <Item variant="destructive" onClick={onDelete}>
        <Trash2Icon />
        Delete
      </Item>
    </>
  );
}

const machineIndicators: Partial<
  Record<SessionSummary['machineState'], string>
> = {
  RUNNING: 'bg-chart-2',
  BOOTING: 'bg-primary motion-safe:animate-pulse',
  FAILED: 'bg-destructive',
  MISSING: 'bg-destructive',
};

function SessionRow({
  session,
  active,
}: {
  session: SessionSummary;
  active: boolean;
}) {
  const router = useRouter();
  const [renaming, setRenaming] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const unread = !!session.unreadRunId;
  const working = session.status === 'RUNNING';
  const indicator = machineIndicators[session.machineState];
  const actions = {
    onRename: () => setRenaming(true),
    onDelete: () => setConfirmDelete(true),
  };

  if (renaming) {
    return (
      <SidebarMenuItem>
        <SessionTitleInput
          session={session}
          onDone={() => setRenaming(false)}
          className="h-8 max-w-none bg-background shadow-none"
        />
      </SidebarMenuItem>
    );
  }

  return (
    <SidebarMenuItem className="relative">
      <ContextMenu>
        <SidebarMenuButton
          isActive={active}
          render={
            <ContextMenuTrigger
              render={<Link href={`/sessions/${session.id}`} />}
            />
          }
          className={cn(
            'group-has-data-[sidebar=menu-action]/menu-item:pr-10',
            working && 'font-medium text-sidebar-accent-foreground',
            unread && 'text-sidebar-accent-foreground',
          )}
        >
          <Tooltip>
            <TooltipTrigger render={<span className="flex shrink-0" />}>
              <SessionStatusIcon status={session.status} unread={unread} />
            </TooltipTrigger>
            <TooltipContent side="top" align="start" className="block max-w-72">
              <div>
                {sessionStatusLabel(session.status)}
                {unread && ' · Unread'}
              </div>
              <div className="opacity-80">
                Machine {machineLabels[session.machineState]}
              </div>
            </TooltipContent>
          </Tooltip>
          {unread && <span className="sr-only">Unread</span>}
          <span
            className={cn(
              'flex-1 truncate',
              unread && 'font-semibold',
              working && 'shimmer shimmer-color-primary',
            )}
          >
            {session.title}
          </span>
          {indicator && (
            <Tooltip>
              <TooltipTrigger
                render={<span />}
                className="flex h-full shrink-0 items-center"
              >
                <span
                  role="img"
                  aria-label={`Machine ${machineLabels[session.machineState]}`}
                  className={cn('size-1.5 rounded-full', indicator)}
                />
              </TooltipTrigger>
              <TooltipContent>
                Machine {machineLabels[session.machineState]}
              </TooltipContent>
            </Tooltip>
          )}
        </SidebarMenuButton>

        <ContextMenuContent>
          <SessionActionItems session={session} menu="context" {...actions} />
        </ContextMenuContent>
      </ContextMenu>

      <DropdownMenu>
        <DropdownMenuTrigger
          render={
            <SidebarMenuAction
              className="size-7 top-1/2! -translate-y-1/2 data-popup-open:bg-sidebar-accent data-popup-open:text-sidebar-accent-foreground"
              aria-label="Session actions"
            />
          }
        >
          <time
            suppressHydrationWarning
            className="text-xs text-muted-foreground tabular-nums opacity-100 group-hover/menu-item:opacity-0 group-has-data-popup-open/menu-item:opacity-0 transition-opacity"
          >
            {shortTimeAgo(session.updatedAt)}
          </time>

          <MoreHorizontalIcon className="opacity-0 group-hover/menu-item:opacity-100 group-has-data-popup-open/menu-item:opacity-100 transition-opacity absolute m-auto" />
        </DropdownMenuTrigger>

        <DropdownMenuContent align="start" side="right" className="w-fit">
          <SessionActionItems session={session} menu="dropdown" {...actions} />
        </DropdownMenuContent>
      </DropdownMenu>

      <DeleteSessionDialog
        sessionId={session.id}
        open={confirmDelete}
        onOpenChange={setConfirmDelete}
        onDeleted={() => active && router.replace('/')}
      />
    </SidebarMenuItem>
  );
}

function SessionListSkeleton() {
  return (
    <SidebarGroup>
      <SidebarMenu>
        {Array.from({ length: 5 }, (_, index) => (
          <SidebarMenuSkeleton key={index} showIcon />
        ))}
      </SidebarMenu>
    </SidebarGroup>
  );
}

const SessionListError = catchError(function SessionListFallback(
  _props: { children?: React.ReactNode },
  { reset }: ErrorInfo,
) {
  const query = useQueryErrorResetBoundary();
  return (
    <SidebarGroup>
      <SidebarMenuButton
        onClick={() => {
          query.reset();
          reset();
        }}
      >
        Couldn’t load sessions. Retry
      </SidebarMenuButton>
    </SidebarGroup>
  );
});

function SessionList() {
  const { id: activeId } = useParams<{ id?: string }>();
  const sessions = useAgentSessions();

  const groups: { label: string; sessions: SessionSummary[] }[] = [];

  for (const session of sessions.data) {
    const label = session.pinned ? 'Pinned' : recencyGroup(session.updatedAt);
    if (groups.at(-1)?.label !== label) {
      groups.push({ label, sessions: [] });
    }
    groups.at(-1)!.sessions.push(session);
  }

  if (sessions.isSuccess && !groups.length) {
    return (
      <p className="px-4 py-2 text-sm text-muted-foreground">
        Start a session and {BRAND.name} gets to work.
      </p>
    );
  }

  return (
    <>
      {groups.map(group => (
        <SidebarGroup key={group.label} className="py-0">
          <SidebarGroupLabel>{group.label}</SidebarGroupLabel>
          <SidebarGroupContent>
            <SidebarMenu>
              {group.sessions.map(session => (
                <SessionRow
                  key={session.id}
                  session={session}
                  active={session.id === activeId}
                />
              ))}
            </SidebarMenu>
          </SidebarGroupContent>
        </SidebarGroup>
      ))}

      {sessions.isError && !sessions.isFetchNextPageError && (
        <SidebarGroup className="py-0">
          <SidebarMenuButton
            disabled={sessions.isFetching}
            onClick={() => void sessions.refetch()}
          >
            {sessions.isFetching
              ? 'Retrying…'
              : 'Couldn’t load sessions. Retry'}
          </SidebarMenuButton>
        </SidebarGroup>
      )}
      {sessions.hasNextPage && (
        <SidebarGroup className="py-0">
          <SidebarMenuButton
            className="text-muted-foreground"
            disabled={sessions.isFetchingNextPage}
            onClick={() => void sessions.fetchNextPage()}
          >
            {sessions.isFetchingNextPage
              ? 'Loading…'
              : sessions.isFetchNextPageError
                ? 'Couldn’t load more. Retry'
                : 'Load older sessions'}
          </SidebarMenuButton>
        </SidebarGroup>
      )}
    </>
  );
}

function SettingsNavigation() {
  const pathname = usePathname();
  const groups = [...new Set(SETTINGS_SECTIONS.map(section => section.group))];

  return (
    <>
      <SidebarHeader className="flex-row items-center gap-1">
        <SidebarMenu className="min-w-0 flex-1">
          <SidebarMenuItem>
            <SidebarMenuButton
              render={<Link href="/" />}
              className="text-muted-foreground"
            >
              <ArrowLeftIcon />
              <span>Back to workspace</span>
            </SidebarMenuButton>
          </SidebarMenuItem>
        </SidebarMenu>
        <SidebarTrigger />
      </SidebarHeader>
      <SidebarContent>
        {groups.map(group => (
          <SidebarGroup key={group}>
            <SidebarGroupLabel>{group}</SidebarGroupLabel>
            <SidebarMenu>
              {SETTINGS_SECTIONS.filter(section => section.group === group).map(
                section => {
                  const href = `/settings/${section.id}`;
                  const Icon = SETTINGS_ICONS[section.id];
                  return (
                    <SidebarMenuItem key={section.id}>
                      <SidebarMenuButton
                        isActive={pathname === href}
                        render={<Link href={href} />}
                      >
                        <Icon />
                        <span>{section.title}</span>
                      </SidebarMenuButton>
                    </SidebarMenuItem>
                  );
                },
              )}
            </SidebarMenu>
          </SidebarGroup>
        ))}
      </SidebarContent>
    </>
  );
}

/**
 * One column: the brand and the toggle, navigation, the sessions by recency, and the account at
 * the foot; in Settings, its pages instead. Hidden, it slides away entirely; on mobile it is a sheet.
 */
export function AppSidebar({ user }: { user: AvatarUser }) {
  const pathname = usePathname();
  const { setOpenMobile } = useSidebar();
  const [commandOpen, setCommandOpen] = useState<boolean>(false);

  const openSearch = () => {
    setOpenMobile(false);
    setCommandOpen(true);
  };

  useHotkeys({ 'mod+k': () => setCommandOpen(open => !open) });

  return (
    <>
      <Sidebar variant="inset">
        {pathname.startsWith('/settings') ? (
          <SettingsNavigation />
        ) : (
          <>
            <SidebarHeader className="flex-row items-center justify-between">
              <Link
                href="/"
                className="group/logo flex h-8 items-center gap-2 rounded-md px-2 text-lg font-semibold tracking-tight"
              >
                <BrandMark className="size-5" />
                {BRAND.name}
              </Link>
              <SidebarTrigger />
            </SidebarHeader>

            <SidebarGroup>
              <SidebarMenu>
                <SidebarMenuItem className="mb-1">
                  <SidebarMenuButton
                    variant="outline"
                    render={<Link href="/" />}
                    className="font-medium"
                  >
                    <SquarePenIcon className="text-primary" />
                    <span>New session</span>
                  </SidebarMenuButton>
                </SidebarMenuItem>

                <SidebarMenuItem>
                  <SidebarMenuButton onClick={openSearch}>
                    <SearchIcon />
                    <span>Search</span>
                    <span className="ml-auto max-md:hidden">
                      <Keys hotkey="mod+k" />
                    </span>
                  </SidebarMenuButton>
                </SidebarMenuItem>

                <SidebarMenuItem>
                  <SidebarMenuButton
                    isActive={pathname.startsWith('/review')}
                    render={<Link href="/review" />}
                  >
                    <ReviewIcon />
                    <span>Review</span>
                  </SidebarMenuButton>
                </SidebarMenuItem>
              </SidebarMenu>
            </SidebarGroup>

            <SidebarContent className="pb-4 scroll-fade-y">
              <SessionListError>
                <Suspense fallback={<SessionListSkeleton />}>
                  <SessionList />
                </Suspense>
              </SessionListError>
            </SidebarContent>
          </>
        )}
        <SidebarFooter>
          <NavUser user={user} />
        </SidebarFooter>
      </Sidebar>

      <CommandMenu open={commandOpen} onOpenChange={setCommandOpen} />
    </>
  );
}
