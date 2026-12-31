'use client';

import { useRouter } from 'next/navigation';
import { useTheme } from 'next-themes';
import { useEffect, useState } from 'react';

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
import { confirmLeave } from '@/components/session/unsaved-changes';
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

export function CommandMenu({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  return (
    <CommandDialog
      open={open}
      onOpenChange={onOpenChange}
      className="top-[clamp(1rem,calc(100dvh-23rem),33dvh)] max-h-[calc(100dvh-2rem)]"
      title="Search"
      description="Find a session or run an action"
    >
      <CommandContent close={() => onOpenChange(false)} />
    </CommandDialog>
  );
}

function CommandContent({ close }: { close: () => void }) {
  const router = useRouter();
  const { resolvedTheme, setTheme } = useTheme();
  const [search, setSearch] = useState('');
  const [query, setQuery] = useState('');
  const debouncing = search !== query;

  useEffect(() => {
    if (!debouncing) {
      return;
    }
    const timer = window.setTimeout(() => setQuery(search), 200);
    return () => window.clearTimeout(timer);
  }, [search, debouncing]);

  const sessions = useAgentSessionSearch(query, !debouncing);
  const results = sessions.data ?? [];

  function navigate(href: string) {
    close();
    if (href !== location.pathname) {
      confirmLeave(() => router.push(href));
    }
  }

  function toggleTheme() {
    close();
    setTheme(resolvedTheme === 'dark' ? 'light' : 'dark');
  }

  return (
    <Command className="min-h-0">
      <CommandInput
        onValueChange={value => setSearch(value.trim())}
        maxLength={120}
        placeholder="Search sessions and actions…"
      />
      <CommandList className="min-h-0 max-h-[min(18rem,calc(100dvh-6rem))]">
        {sessions.isError && !sessions.isFetchNextPageError && !debouncing ? (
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
            {sessions.isLoading || debouncing ? 'Searching…' : 'Nothing found.'}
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
          <CommandItem onSelect={toggleTheme}>
            <SunIcon className="hidden dark:block" />
            <MoonIcon className="dark:hidden" />
            Toggle theme
          </CommandItem>
        </CommandGroup>

        {results.length > 0 && (
          <>
            <CommandSeparator />

            <CommandGroup heading="Sessions">
              {results.map(session => (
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
              {!debouncing && sessions.hasNextPage && (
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
  );
}
