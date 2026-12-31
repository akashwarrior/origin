'use client';

import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { useInfiniteQuery } from '@tanstack/react-query';

import { LockIcon } from '@/components/common/contour';
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from '@/components/ui/command';
import { Spinner } from '@/components/ui/spinner';
import { keys, repositoryPage } from '@/lib/queries';
import type { GitHubRepository } from '@/lib/sessions/session-types';

export type RepositoryPage = Awaited<ReturnType<typeof repositoryPage>>;

function useRepositoryPages(
  page: RepositoryPage | undefined,
  searching: boolean,
) {
  const {
    data,
    fetchNextPage,
    hasNextPage,
    isFetching,
    isError,
    isRefetchError,
    refetch,
  } = useInfiniteQuery({
    queryKey: [
      ...keys.repositories,
      'more',
      page?.repositories.at(-1)?.fullName,
    ],
    initialPageParam: page?.nextPage ?? 2,
    queryFn: ({ pageParam, signal }) => repositoryPage(pageParam, signal),
    getNextPageParam: last => last.nextPage,
    staleTime: 60_000,
    retry: 1,
    enabled: searching,
  });

  // Command ranks the loaded items. Keep fetching while a search spans GitHub pages.
  const more = !!page?.nextPage && (!data || hasNextPage);
  useEffect(() => {
    if (searching && hasNextPage && !isFetching && !isError) {
      void fetchNextPage();
    }
  }, [searching, hasNextPage, isFetching, isError, fetchNextPage]);

  // A push can move a repository across page boundaries while paging.
  const repos = useMemo(() => {
    const result = new Map<string, GitHubRepository>();
    if (!page) {
      return result;
    }
    const pages = page.nextPage && data ? [page, ...data.pages] : [page];
    for (const { repositories } of pages) {
      for (const repo of repositories) {
        result.set(repo.fullName, repo);
      }
    }
    return result;
  }, [page, data]);

  const loadMore = () =>
    void (data && !isRefetchError ? fetchNextPage() : refetch());
  return {
    repos,
    more,
    isFetching,
    isError: !!page?.nextPage && isError,
    loadMore,
  };
}

export function RepositoryCommand({
  page,
  loading,
  failure,
  value,
  onSelect,
  heading,
  children,
  footer,
}: {
  page?: RepositoryPage;
  loading?: boolean;
  failure?: { label: string; retry: () => void };
  value?: string | null;
  onSelect: (repo: GitHubRepository) => void;
  heading?: string;
  children:
    ReactNode | ((repos: ReadonlyMap<string, GitHubRepository>) => ReactNode);
  footer?: ReactNode;
}) {
  const [hasSearch, setHasSearch] = useState(false);
  const searching = !!page?.nextPage && hasSearch;
  const { repos, more, isFetching, isError, loadMore } = useRepositoryPages(
    page,
    searching,
  );
  const failed = !!failure || isError;
  const busy = loading || isFetching || (searching && more);
  const canLoadMore = more && !failed && !busy;

  return (
    <Command loop label="Repositories">
      <CommandInput
        autoFocus
        placeholder="Search repositories"
        onValueChange={value => setHasSearch(!!value.trim())}
      />
      <CommandList
        onScroll={event => {
          const list = event.currentTarget;
          if (
            canLoadMore &&
            list.scrollTop + list.clientHeight >= list.scrollHeight - 96
          ) {
            loadMore();
          }
        }}
      >
        {!busy && !failed && (
          <CommandEmpty>No repositories found.</CommandEmpty>
        )}
        <CommandGroup heading={heading}>
          {typeof children === 'function' ? children(repos) : children}
          {Array.from(repos.values(), repo => (
            <CommandItem
              key={repo.fullName}
              value={repo.fullName}
              data-checked={value === repo.fullName}
              onSelect={() => onSelect(repo)}
            >
              <span className="truncate">{repo.fullName}</span>
              {repo.private && (
                <LockIcon className="size-3 text-muted-foreground" />
              )}
            </CommandItem>
          ))}
          {canLoadMore && (
            <CommandItem value="more" onSelect={loadMore}>
              Show more repositories
            </CommandItem>
          )}
        </CommandGroup>
        {failed ? (
          <CommandItem
            forceMount
            value="retry"
            disabled={loading || isFetching}
            onSelect={failure?.retry ?? loadMore}
          >
            {failure?.label ?? 'Couldn’t load repositories.'} Retry
          </CommandItem>
        ) : busy ? (
          <div
            role="status"
            className="flex items-center justify-center gap-2 p-3 text-xs text-muted-foreground"
          >
            <Spinner />{' '}
            {searching ? 'Searching repositories…' : 'Loading repositories…'}
          </div>
        ) : null}
        {footer}
      </CommandList>
    </Command>
  );
}
