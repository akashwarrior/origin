'use client';

import { useQueryErrorResetBoundary } from '@tanstack/react-query';
import { PinIcon, PinOffIcon } from 'lucide-react';
import { catchError, type ErrorInfo } from 'next/error';
import Link from 'next/link';
import { useParams, usePathname, useRouter } from 'next/navigation';
import {
  type ComponentType,
  type ReactNode,
  memo,
  Suspense,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';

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
  machineLabels,
  SessionStatusIcon,
  sessionStatusLabel,
} from '@/components/common/session-status';
import { Keys } from '@/components/common/tooltip-button';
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
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from '@/components/ui/tooltip';
import { useHotkeys } from '@/hooks/use-hotkeys';
import { useAgentSessions, useUpdateAgentSession } from '@/hooks/use-sessions';
import { BRAND } from '@/lib/brand';
import type { SessionSummary } from '@/lib/sessions/session-types';
import {
  currentMinute,
  sessionGrouper,
  shortTimeAgo,
} from '@/lib/sessions/time';
import {
  SETTINGS_SECTIONS,
  type SettingsSectionId,
} from '@/lib/settings-sections';
import { cn } from '@/lib/utils';

import { CommandMenu } from './command-menu';
import { NavUser, type AvatarUser } from './nav-user';

const settingsGroups = Object.entries(
  Object.groupBy(SETTINGS_SECTIONS, section => section.group),
);
const SETTINGS_ICONS: Record<SettingsSectionId, ComponentType> = {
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

function SessionLink({
  session,
  active,
}: {
  session: SessionSummary;
  active: boolean;
}) {
  const machine = `Machine ${machineLabels[session.machineState]}`;
  const unread = !!session.unreadRunId;
  const working = session.status === 'RUNNING';
  const indicator = machineIndicators[session.machineState];

  return (
    <SidebarMenuButton
      isActive={active}
      render={
        <ContextMenuTrigger
          render={
            <Link
              href={`/sessions/${session.id}`}
              aria-current={active ? 'page' : undefined}
            />
          }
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
          <div className="opacity-80">{machine}</div>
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
              aria-label={machine}
              className={cn('size-1.5 rounded-full', indicator)}
            />
          </TooltipTrigger>
          <TooltipContent>{machine}</TooltipContent>
        </Tooltip>
      )}
    </SidebarMenuButton>
  );
}

const SessionRow = memo(function SessionRow({
  session,
  active,
  age,
  onDelete,
}: {
  session: SessionSummary;
  active: boolean;
  age: string;
  onDelete: (id: string) => void;
}) {
  const [renaming, setRenaming] = useState(false);
  const actions = {
    onRename: () => setRenaming(true),
    onDelete: () => onDelete(session.id),
  };

  return (
    <SidebarMenuItem>
      <ContextMenu>
        {renaming ? (
          <SessionTitleInput
            session={session}
            onDone={() => setRenaming(false)}
            className="h-8 max-w-none bg-background shadow-none"
          />
        ) : (
          <SessionLink session={session} active={active} />
        )}
        <ContextMenuContent finalFocus={renaming ? false : undefined}>
          <SessionActionItems session={session} menu="context" {...actions} />
        </ContextMenuContent>
      </ContextMenu>

      {!renaming && (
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
              dateTime={session.updatedAt}
              className="text-xs text-muted-foreground tabular-nums opacity-100 group-hover/menu-item:opacity-0 group-has-data-popup-open/menu-item:opacity-0 transition-opacity"
            >
              {age}
            </time>

            <MoreHorizontalIcon className="opacity-0 group-hover/menu-item:opacity-100 group-has-data-popup-open/menu-item:opacity-100 transition-opacity absolute m-auto" />
          </DropdownMenuTrigger>

          <DropdownMenuContent className="w-fit">
            <SessionActionItems
              session={session}
              menu="dropdown"
              {...actions}
            />
          </DropdownMenuContent>
        </DropdownMenu>
      )}
    </SidebarMenuItem>
  );
});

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
  _props,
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

function subscribeMinute(update: () => void) {
  const interval = window.setInterval(update, 60_000);
  return () => window.clearInterval(interval);
}

type SidebarClock = { now: number; timeZone: string };

function SessionList({ clock }: { clock: SidebarClock }) {
  const { id: activeId } = useParams<{ id?: string }>();
  const router = useRouter();
  const sessions = useAgentSessions();
  const [deleteId, setDeleteId] = useState<string | null>(null);
  const now = useSyncExternalStore(
    subscribeMinute,
    currentMinute,
    () => clock.now,
  );
  const groupFor = useMemo(
    () => sessionGrouper(now, clock.timeZone),
    [now, clock.timeZone],
  );
  const end = useRef<HTMLDivElement>(null);
  const { fetchNextPage, hasNextPage, isFetching, isError } = sessions;
  const retry = sessions.isFetchNextPageError
    ? fetchNextPage
    : sessions.refetch;

  useEffect(() => {
    const target = end.current;
    if (!target || !hasNextPage || isFetching || isError) {
      return;
    }
    const observer = new IntersectionObserver(([entry]) => {
      if (entry.isIntersecting) {
        void fetchNextPage({ cancelRefetch: false });
      }
    });
    observer.observe(target);
    return () => observer.disconnect();
  }, [fetchNextPage, hasNextPage, isFetching, isError]);

  if (sessions.isSuccess && sessions.data.length === 0) {
    return (
      <p className="px-4 py-2 text-sm text-muted-foreground">
        Start a session and {BRAND.name} gets to work.
      </p>
    );
  }

  const rows: ReactNode[] = [];
  let previousGroup: string | undefined;
  for (const session of sessions.data) {
    const group = session.pinned ? 'Pinned' : groupFor(session.updatedAt);
    if (group !== previousGroup) {
      rows.push(
        <SidebarGroupLabel
          key={group}
          render={<li />}
          className="not-first:mt-1 -mb-1"
        >
          {group}
        </SidebarGroupLabel>,
      );
      previousGroup = group;
    }
    rows.push(
      <SessionRow
        key={session.id}
        session={session}
        active={session.id === activeId}
        age={shortTimeAgo(session.updatedAt, now)}
        onDelete={setDeleteId}
      />,
    );
  }

  return (
    <>
      <SidebarGroup className="py-0">
        <SidebarMenu>{rows}</SidebarMenu>
      </SidebarGroup>

      {deleteId && (
        <DeleteSessionDialog
          sessionId={deleteId}
          open
          onOpenChange={() => setDeleteId(null)}
          onDeleted={() => {
            if (deleteId === activeId) {
              router.replace('/');
            }
          }}
        />
      )}

      {isError ? (
        <SidebarGroup className="py-0">
          <SidebarMenuButton disabled={isFetching} onClick={() => void retry()}>
            {isFetching
              ? 'Retrying…'
              : sessions.isFetchNextPageError
                ? 'Couldn’t load more. Retry'
                : 'Couldn’t load sessions. Retry'}
          </SidebarMenuButton>
        </SidebarGroup>
      ) : hasNextPage ? (
        <div
          ref={end}
          role="status"
          className="min-h-px shrink-0 px-4 text-sm text-muted-foreground"
        >
          {sessions.isFetchingNextPage && 'Loading…'}
        </div>
      ) : null}
    </>
  );
}

function SettingsNavigation({ pathname }: { pathname: string }) {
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
        {settingsGroups.map(([group, sections]) => (
          <SidebarGroup key={group}>
            <SidebarGroupLabel>{group}</SidebarGroupLabel>
            <SidebarMenu>
              {sections.map(section => {
                const href = `/settings/${section.id}`;
                const Icon = SETTINGS_ICONS[section.id];
                return (
                  <SidebarMenuItem key={section.id}>
                    <SidebarMenuButton
                      isActive={pathname === href}
                      render={
                        <Link
                          href={href}
                          aria-current={pathname === href ? 'page' : undefined}
                        />
                      }
                    >
                      <Icon />
                      <span>{section.title}</span>
                    </SidebarMenuButton>
                  </SidebarMenuItem>
                );
              })}
            </SidebarMenu>
          </SidebarGroup>
        ))}
      </SidebarContent>
    </>
  );
}

export function AppSidebar({
  user,
  clock,
}: {
  user: AvatarUser;
  clock: SidebarClock;
}) {
  const pathname = usePathname();
  const { setOpenMobile } = useSidebar();
  const [commandOpen, setCommandOpen] = useState(false);

  useEffect(() => {
    setOpenMobile(false);
  }, [pathname, setOpenMobile]);

  function toggleSearch() {
    setOpenMobile(false);
    setCommandOpen(open => !open);
  }

  useHotkeys({ 'mod+k': toggleSearch });

  return (
    <>
      <Sidebar variant="inset">
        {pathname.startsWith('/settings') ? (
          <SettingsNavigation pathname={pathname} />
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
                  <SidebarMenuButton onClick={toggleSearch}>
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
                  <SessionList clock={clock} />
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
