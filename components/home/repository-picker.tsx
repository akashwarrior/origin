'use client';

import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import {
  ChevronDownIcon,
  FolderIcon,
  GitBranchIcon,
  SettingsIcon,
} from '@/components/common/contour';

import { CommandPopoverContent } from '@/components/common/command-popover';
import { RepositoryCommand } from '@/components/common/repository-command';
import { GitHubMark } from '@/components/common/github-mark';
import { Button } from '@/components/ui/button';
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
  CommandSeparator,
} from '@/components/ui/command';
import { Popover, PopoverTrigger } from '@/components/ui/popover';
import { Spinner } from '@/components/ui/spinner';
import {
  useBranches,
  useGitHubAccount,
  useRepositories,
} from '@/hooks/use-sessions';
import { useConnectGitHub } from '@/lib/github/connect.client';

export type RepositoryChoice = { fullName: string; branch: string } | null;

const triggerButton = (className: string) => (
  <Button type="button" variant="ghost" size="sm" className={className} />
);

/**
 * The repository and branch a new session starts from (cloned onto its machine), or none: an empty
 * workspace. Without GitHub connected, or the app installed anywhere, its menu offers that step.
 */
export function RepositoryPicker({
  value,
  onChange,
}: {
  value: RepositoryChoice;
  onChange: (value: RepositoryChoice) => void;
}) {
  return (
    <>
      <RepositoryMenu value={value} onChange={onChange} />
      {value && (
        <BranchMenu
          repository={value.fullName}
          branch={value.branch}
          onChange={branch => onChange({ ...value, branch })}
        />
      )}
    </>
  );
}

function RepositoryMenu({
  value,
  onChange,
}: {
  value: RepositoryChoice;
  onChange: (value: RepositoryChoice) => void;
}) {
  const router = useRouter();
  const account = useGitHubAccount();
  const installed = Boolean(account.data?.installations.length);
  const repositories = useRepositories(installed);
  const [open, setOpen] = useState(false);
  const { connect, connecting } = useConnectGitHub();
  const failure = account.isError
    ? {
        label: 'Couldn’t load your GitHub account.',
        retry: () => void account.refetch(),
      }
    : installed && repositories.isError
      ? {
          label: 'Couldn’t load repositories.',
          retry: () => void repositories.refetch(),
        }
      : undefined;
  const choose = (next: RepositoryChoice) => {
    onChange(next);
    setOpen(false);
  };

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger render={triggerButton('max-w-56 font-medium')}>
        <GitHubMark />
        <span className="truncate">
          {value ? value.fullName.split('/')[1] : 'Empty workspace'}
        </span>
        <ChevronDownIcon
          data-icon="inline-end"
          className="text-muted-foreground"
        />
      </PopoverTrigger>
      <CommandPopoverContent align="start">
        <RepositoryCommand
          page={installed ? repositories.data : undefined}
          loading={account.isPending || (installed && repositories.isPending)}
          failure={failure}
          value={value?.fullName}
          onSelect={repo =>
            choose({ fullName: repo.fullName, branch: repo.defaultBranch })
          }
          heading="Start from"
          footer={
            <>
              <CommandSeparator />
              <CommandGroup>
                {account.isPending || account.isError ? null : !account.data ? (
                  <CommandItem
                    value="connect github"
                    disabled={connecting}
                    onSelect={connect}
                  >
                    {connecting ? <Spinner /> : <GitHubMark />}
                    Connect GitHub to use your repositories
                  </CommandItem>
                ) : !installed ? (
                  <CommandItem
                    value="choose repositories"
                    onSelect={() =>
                      window.location.assign(account.data!.installUrl)
                    }
                  >
                    <GitHubMark />
                    Choose repositories on GitHub
                  </CommandItem>
                ) : (
                  <CommandItem
                    value="manage"
                    keywords={['settings', 'add']}
                    onSelect={() => router.push('/settings/github')}
                  >
                    <SettingsIcon />
                    Manage repositories
                  </CommandItem>
                )}
              </CommandGroup>
            </>
          }
        >
          <CommandItem
            value="empty workspace"
            keywords={['new', 'no repository']}
            data-checked={value === null}
            onSelect={() => choose(null)}
          >
            <FolderIcon />
            <span>Empty workspace</span>
            <span className="truncate text-xs text-muted-foreground">
              No repository
            </span>
          </CommandItem>
        </RepositoryCommand>
      </CommandPopoverContent>
    </Popover>
  );
}

function BranchMenu({
  repository,
  branch,
  onChange,
}: {
  repository: string;
  branch: string;
  onChange: (branch: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState('');
  const branches = useBranches(repository, open);
  const { hasNextPage, fetchNextPage, isFetching, isError } = branches;
  const searching = open && !!search.trim() && hasNextPage;

  useEffect(() => {
    if (searching && !isFetching && !isError) {
      void fetchNextPage();
    }
  }, [searching, isFetching, isError, fetchNextPage]);

  return (
    <Popover
      open={open}
      onOpenChange={next => {
        if (!next) {
          setSearch('');
        }
        setOpen(next);
      }}
    >
      <PopoverTrigger render={triggerButton('max-w-48 text-muted-foreground')}>
        <GitBranchIcon />
        <span className="truncate">{branch}</span>
        <ChevronDownIcon
          data-icon="inline-end"
          className="text-muted-foreground"
        />
      </PopoverTrigger>
      <CommandPopoverContent align="start">
        <Command loop>
          <CommandInput
            placeholder="Search branches"
            value={search}
            onValueChange={setSearch}
          />
          <CommandList>
            {!isFetching && !isError && !searching && (
              <CommandEmpty>No branches found.</CommandEmpty>
            )}
            <CommandGroup>
              {branches.data?.map(name => (
                <CommandItem
                  key={name}
                  value={name}
                  data-checked={name === branch}
                  onSelect={() => {
                    onChange(name);
                    setSearch('');
                    setOpen(false);
                  }}
                >
                  <span className="truncate">{name}</span>
                </CommandItem>
              ))}
              {hasNextPage && !isFetching && !searching && !isError && (
                <CommandItem
                  value="more branches"
                  onSelect={() => void fetchNextPage()}
                >
                  Show more branches
                </CommandItem>
              )}
            </CommandGroup>
            {isError ? (
              <CommandItem
                forceMount
                value="retry branches"
                disabled={isFetching}
                onSelect={() =>
                  void (branches.isFetchNextPageError
                    ? fetchNextPage()
                    : branches.refetch())
                }
              >
                Couldn’t load branches. Retry
              </CommandItem>
            ) : isFetching || searching ? (
              <div
                role="status"
                className="flex items-center justify-center gap-2 p-3 text-xs text-muted-foreground"
              >
                <Spinner />{' '}
                {searching ? 'Searching branches…' : 'Loading branches…'}
              </div>
            ) : null}
          </CommandList>
        </Command>
      </CommandPopoverContent>
    </Popover>
  );
}
