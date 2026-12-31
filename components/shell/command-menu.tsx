'use client';

import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { confirmLeave } from '@/components/session/unsaved-changes';
import { useTheme } from 'next-themes';
import {
  ReviewIcon,
  MoonIcon,
  SettingsIcon,
  SquarePenIcon,
  SunIcon,
} from '@/components/common/contour';

import {
  SessionStatusIcon,
  sessionStatusLabel,
} from '@/components/common/session-status';
import {
  Command,
  CommandDialog,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
  CommandSeparator,
  CommandShortcut,
} from '@/components/ui/command';
import { useAgentSessionSearch } from '@/hooks/use-sessions';
import { timeAgo } from '@/lib/sessions/time';

/** Jump to any session or action. Opens with Ctrl/⌘+K or the sidebar's search button. */
export function CommandMenu({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const router = useRouter();
  const { resolvedTheme, setTheme } = useTheme();
  const [search, setSearch] = useState('');
  const [query, setQuery] = useState('');

  useEffect(() => {
    const timer = window.setTimeout(() => setQuery(search.trim()), 200);
    return () => window.clearTimeout(timer);
  }, [search]);

  const sessions = useAgentSessionSearch(query, open);

  const run = (action: () => void) => {
    onOpenChange(false);
    action();
  };

  const navigate = (href: string) => {
    onOpenChange(false);
    if (href !== location.pathname) {
      confirmLeave(() => router.push(href));
    }
  };

  return (
    <CommandDialog
      open={open}
      onOpenChange={onOpenChange}
      className="top-[clamp(1rem,calc(100dvh-23rem),33dvh)] max-h-[calc(100dvh-2rem)]"
      title="Search"
      description="Find a session or run an action"
    >
      <Command className="min-h-0">
        <CommandInput
          value={search}
          onValueChange={setSearch}
          maxLength={120}
          placeholder="Search sessions and actions…"
        />
        <CommandList className="min-h-0 max-h-[min(18rem,calc(100dvh-6rem))]">
          {sessions.isError &&
          !sessions.isFetchNextPageError &&
          query === search.trim() ? (
            <CommandItem
              forceMount
              disabled={sessions.isFetching}
              onSelect={() => void sessions.refetch()}
            >
              {sessions.isFetching
                ? 'Retrying…'
                : 'Couldn’t load sessions. Retry'}
            </CommandItem>
          ) : (
            <CommandEmpty>
              {sessions.isLoading || query !== search.trim()
                ? 'Searching…'
                : 'Nothing found.'}
            </CommandEmpty>
          )}
          <CommandGroup heading="Actions">
            <CommandItem onSelect={() => navigate('/')}>
              <SquarePenIcon />
              New session
            </CommandItem>
            <CommandItem onSelect={() => navigate('/review')}>
              <ReviewIcon />
              Review pull requests
            </CommandItem>
            <CommandItem onSelect={() => navigate('/settings/general')}>
              <SettingsIcon />
              Settings
            </CommandItem>
            <CommandItem
              onSelect={() =>
                run(() => setTheme(resolvedTheme === 'dark' ? 'light' : 'dark'))
              }
            >
              <SunIcon className="hidden dark:block" />
              <MoonIcon className="dark:hidden" />
              Toggle theme
            </CommandItem>
          </CommandGroup>

          {Boolean(sessions.data?.length) && (
            <>
              <CommandSeparator />

              <CommandGroup heading="Sessions">
                {sessions.data!.map(session => (
                  <CommandItem
                    key={session.id}
                    value={`${session.title} ${session.id}`}
                    onSelect={() => navigate(`/sessions/${session.id}`)}
                  >
                    <SessionStatusIcon
                      status={session.status}
                      unread={!!session.unreadRunId}
                    />
                    <span className="truncate">{session.title}</span>
                    <CommandShortcut className="tracking-normal">
                      {sessionStatusLabel(session.status)} ·{' '}
                      {timeAgo(session.updatedAt)}
                    </CommandShortcut>
                  </CommandItem>
                ))}
                {sessions.hasNextPage && (
                  <CommandItem
                    value={`${search} load more`}
                    disabled={sessions.isFetchingNextPage}
                    onSelect={() => void sessions.fetchNextPage()}
                  >
                    {sessions.isFetchingNextPage
                      ? 'Loading…'
                      : sessions.isFetchNextPageError
                        ? 'Couldn’t load more. Retry'
                        : 'Load more sessions'}
                  </CommandItem>
                )}
              </CommandGroup>
            </>
          )}
        </CommandList>
      </Command>
    </CommandDialog>
  );
}
