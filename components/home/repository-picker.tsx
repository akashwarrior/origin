'use client';

import { useRouter } from 'next/navigation';
import { type ReactNode, useEffect, useState } from 'react';

import { CommandPopoverContent } from '@/components/common/command-popover';
import {
  ChevronDownIcon,
  FolderIcon,
  GitBranchIcon,
  SettingsIcon,
} from '@/components/common/contour';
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
import { useBranches, useGitHubRepositories } from '@/hooks/use-sessions';
import { useConnectGitHub } from '@/lib/github/connect.client';
import type { GitHubAccount } from '@/lib/sessions/session-types';

export interface RepositoryChoice {
  fullName: string;
  branch: string;
}

function PickerTrigger({
  className,
  icon,
  label,
}: {
  className: string;
  icon: ReactNode;
  label: string;
}) {
  return (
    <PopoverTrigger
      render={
        <Button type="button" variant="ghost" size="sm" className={className} />
      }
    >
      {icon}
      <span className="truncate">{label}</span>
      <ChevronDownIcon
        data-icon="inline-end"
        className="text-muted-foreground"
      />
    </PopoverTrigger>
  );
}

export function RepositoryPicker({
  value,
  onChange,
}: {
  value?: RepositoryChoice;
  onChange: (value?: RepositoryChoice) => void;
}) {
  const [open, setOpen] = useState(false);

  function choose(repository?: RepositoryChoice) {
    onChange(repository);
    setOpen(false);
  }

  return (
    <>
      <Popover open={open} onOpenChange={setOpen}>
        <PickerTrigger
          className="max-w-56 font-medium"
          icon={<GitHubMark />}
          label={value ? value.fullName.split('/')[1] : 'Empty workspace'}
        />
        <CommandPopoverContent align="start">
          <RepositoryOptions selected={value?.fullName} onSelect={choose} />
        </CommandPopoverContent>
      </Popover>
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

function RepositoryOptions({
  selected,
  onSelect,
}: {
  selected?: string;
  onSelect: (repository?: RepositoryChoice) => void;
}) {
  const { account, installed, repositories } = useGitHubRepositories();

  let failure;
  if (account.isError) {
    failure = {
      label: 'Couldn’t load your GitHub account.',
      retry: () => void account.refetch(),
    };
  } else if (installed && repositories.isError) {
    failure = {
      label: 'Couldn’t load repositories.',
      retry: () => void repositories.refetch(),
    };
  }

  return (
    <RepositoryCommand
      page={installed ? repositories.data : undefined}
      loading={account.isPending || (installed && repositories.isPending)}
      failure={failure}
      value={selected}
      onSelect={repo =>
        onSelect({ fullName: repo.fullName, branch: repo.defaultBranch })
      }
      heading="Start from"
      footer={
        account.isSuccess && (
          <>
            <CommandSeparator />
            <CommandGroup>
              <GitHubAction account={account.data} />
            </CommandGroup>
          </>
        )
      }
    >
      <CommandItem
        value="empty workspace"
        keywords={['new', 'no repository']}
        data-checked={!selected}
        onSelect={() => onSelect()}
      >
        <FolderIcon />
        <span>Empty workspace</span>
        <span className="truncate text-xs text-muted-foreground">
          No repository
        </span>
      </CommandItem>
    </RepositoryCommand>
  );
}

function GitHubAction({ account }: { account: GitHubAccount | null }) {
  const router = useRouter();
  const { connect, connecting } = useConnectGitHub();

  if (!account) {
    return (
      <CommandItem
        value="connect github"
        disabled={connecting}
        onSelect={connect}
      >
        {connecting ? <Spinner /> : <GitHubMark />}
        Connect GitHub to use your repositories
      </CommandItem>
    );
  }
  if (!account.installations.length) {
    return (
      <CommandItem
        value="choose repositories"
        onSelect={() => window.location.assign(account.installUrl)}
      >
        <GitHubMark />
        Choose repositories on GitHub
      </CommandItem>
    );
  }
  return (
    <CommandItem
      value="manage"
      keywords={['settings', 'add']}
      onSelect={() => router.push('/settings/github')}
    >
      <SettingsIcon />
      Manage repositories
    </CommandItem>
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
  const loading = isFetching || searching;
  const retry = branches.isFetchNextPageError
    ? fetchNextPage
    : branches.refetch;

  function changeOpen(next: boolean) {
    setOpen(next);
    if (!next) {
      setSearch('');
    }
  }

  useEffect(() => {
    if (searching && !isFetching && !isError) {
      void fetchNextPage();
    }
  }, [searching, isFetching, isError, fetchNextPage]);

  return (
    <Popover open={open} onOpenChange={changeOpen}>
      <PickerTrigger
        className="max-w-48 text-muted-foreground"
        icon={<GitBranchIcon />}
        label={branch}
      />
      <CommandPopoverContent align="start">
        <Command loop>
          <CommandInput
            placeholder="Search branches"
            value={search}
            onValueChange={setSearch}
          />
          <CommandList>
            {!loading && !isError && (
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
                    changeOpen(false);
                  }}
                >
                  <span className="truncate">{name}</span>
                </CommandItem>
              ))}
              {hasNextPage && !loading && !isError && (
                <CommandItem
                  value="more branches"
                  onSelect={() => void fetchNextPage()}
                >
                  Show more branches
                </CommandItem>
              )}
            </CommandGroup>
            {isError && (
              <CommandItem
                forceMount
                value="retry branches"
                disabled={isFetching}
                onSelect={() => void retry()}
              >
                Couldn’t load branches. Retry
              </CommandItem>
            )}
            {loading && !isError && (
              <div
                role="status"
                className="flex items-center justify-center gap-2 p-3 text-xs text-muted-foreground"
              >
                <Spinner />{' '}
                {searching ? 'Searching branches…' : 'Loading branches…'}
              </div>
            )}
          </CommandList>
        </Command>
      </CommandPopoverContent>
    </Popover>
  );
}
