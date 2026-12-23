"use client";

import { useEffect, useState, type ReactNode } from "react";
import { useInfiniteQuery } from "@tanstack/react-query";

import { LockIcon } from "@/components/common/contour";
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from "@/components/ui/command";
import { Spinner } from "@/components/ui/spinner";
import { keys, repositoryPage } from "@/lib/queries";
import type { GitHubRepository } from "@/lib/sessions/session-types";

export type RepositoryPage = Awaited<ReturnType<typeof repositoryPage>>;

export function RepositoryCommand({
  page,
  loading,
  value,
  onSelect,
  heading,
  children,
  footer,
}: {
  page?: RepositoryPage;
  loading?: boolean;
  value?: string | null;
  onSelect: (repo: GitHubRepository) => void;
  heading?: string;
  children: ReactNode;
  footer?: ReactNode;
}) {
  const [search, setSearch] = useState("");
  const first = page?.repositories ?? [];
  const searching = !!page?.nextPage && !!search.trim();
  const { data, fetchNextPage, hasNextPage, isFetching, isError, refetch } = useInfiniteQuery({
    queryKey: [...keys.repositories, "more", first.at(-1)?.fullName],
    initialPageParam: page?.nextPage ?? 2,
    queryFn: ({ pageParam, signal }) => repositoryPage(pageParam, signal),
    getNextPageParam: (last) => last.nextPage,
    staleTime: 60_000,
    retry: 1,
    enabled: searching,
  });

  // Command ranks the loaded items. Keep fetching while a search spans GitHub pages.
  const more = !!page?.nextPage && (!data || hasNextPage);
  useEffect(() => {
    if (searching && hasNextPage && !isFetching && !isError) void fetchNextPage();
  }, [searching, hasNextPage, isFetching, isError, fetchNextPage]);

  // A push can move the same repository across page boundaries.
  const repos = new Map(first.map((repo) => [repo.fullName, repo]));
  for (const next of data?.pages ?? []) {
    for (const repo of next.repositories) repos.set(repo.fullName, repo);
  }

  return (
    <Command loop label="Repositories">
      <CommandInput autoFocus placeholder="Search repositories" value={search} onValueChange={setSearch} />
      <CommandList
        onScroll={(event) => {
          const list = event.currentTarget;
          if (
            more &&
            !isFetching &&
            !isError &&
            list.scrollTop + list.clientHeight >= list.scrollHeight - 96
          ) {
            void fetchNextPage();
          }
        }}
      >
        {!loading && !isError && !(searching && more) && <CommandEmpty>No repositories found.</CommandEmpty>}
        <CommandGroup heading={heading}>
          {children}
          {Array.from(repos.values(), (repo) => (
            <CommandItem
              key={repo.fullName}
              value={repo.fullName}
              data-checked={value === repo.fullName}
              onSelect={() => onSelect(repo)}
            >
              <span className="truncate">{repo.fullName}</span>
              {repo.private && <LockIcon className="size-3 text-muted-foreground" />}
            </CommandItem>
          ))}
          {more && !searching && !isError && !isFetching && (
            <CommandItem value="more" onSelect={() => void fetchNextPage()}>
              Show more repositories
            </CommandItem>
          )}
        </CommandGroup>
        {isError ? (
          <CommandItem forceMount value="retry" onSelect={() => void (data ? fetchNextPage() : refetch())}>
            Couldn’t load repositories. Retry
          </CommandItem>
        ) : loading || isFetching || (searching && more) ? (
          <div
            role="status"
            className="flex items-center justify-center gap-2 p-3 text-xs text-muted-foreground"
          >
            <Spinner /> {searching ? "Searching repositories…" : "Loading repositories…"}
          </div>
        ) : null}
        {footer}
      </CommandList>
    </Command>
  );
}
