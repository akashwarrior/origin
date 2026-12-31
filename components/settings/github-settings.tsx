'use client';

import { useMutation, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';

import {
  ArrowUpRightIcon,
  FolderGit2Icon,
  PlusIcon,
} from '@/components/common/contour';
import { GitHubMark } from '@/components/common/github-mark';
import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar';
import { Button } from '@/components/ui/button';
import { Spinner } from '@/components/ui/spinner';
import { useGitHubAccount } from '@/hooks/use-sessions';
import { authClient } from '@/lib/auth-client';
import { BRAND } from '@/lib/brand';
import { useConnectGitHub } from '@/lib/github/connect.client';
import { keys } from '@/lib/queries';
import type { GitHubAccount } from '@/lib/sessions/session-types';

import {
  SettingsGroup,
  SettingsProfile,
  SettingsQueryState,
  SettingsRow,
} from './settings-section';

async function disconnectGitHub() {
  const { data: accounts, error: lookupError } =
    await authClient.listAccounts();
  if (lookupError) {
    throw new Error(
      lookupError.message || 'Couldn’t verify your linked accounts',
    );
  }
  const github = accounts.find(account => account.providerId === 'github');
  if (!github) {
    return;
  }
  const { error } = await authClient.unlinkAccount({ accountId: github.id });
  if (error) {
    throw new Error(error.message || 'Couldn’t disconnect GitHub');
  }
}

function ConnectedAccount({ account }: { account: GitHubAccount }) {
  const client = useQueryClient();
  const disconnect = useMutation({
    mutationFn: disconnectGitHub,
    onSuccess: async () => {
      await client.cancelQueries({ queryKey: keys.github, exact: true });
      client.removeQueries({ queryKey: keys.repositories });
      client.removeQueries({
        queryKey: keys.github,
        predicate: ({ queryKey }) => queryKey.length > keys.github.length,
      });
      client.setQueryData(keys.github, null);
      toast.success('GitHub disconnected');
    },
  });

  return (
    <SettingsProfile
      media={
        <Avatar className="size-12">
          <AvatarImage src={account.avatarUrl} alt="" />
          <AvatarFallback>{account.login[0]?.toUpperCase()}</AvatarFallback>
        </Avatar>
      }
      title={account.login}
      description={`${BRAND.name} uses this account for repositories and pull requests.`}
    >
      <Button
        variant="outline"
        onClick={() => disconnect.mutate()}
        disabled={disconnect.isPending}
      >
        {disconnect.isPending && <Spinner />}
        Disconnect
      </Button>
    </SettingsProfile>
  );
}

function RepositoryAccess({ account }: { account: GitHubAccount }) {
  const { installations, installUrl } = account;
  const installed = installations.length > 0;
  return (
    <SettingsGroup title="Repository access">
      {installations.map(
        ({ id, accountLogin, accountType, repositorySelection }) => {
          const organization = accountType === 'Organization';
          const owner = organization ? 'Organization' : 'Personal account';
          const access =
            repositorySelection === 'all'
              ? 'all repositories'
              : 'selected repositories';
          const url = organization
            ? `https://github.com/organizations/${accountLogin}/settings/installations/${id}`
            : `https://github.com/settings/installations/${id}`;
          return (
            <SettingsRow
              key={id}
              title={
                <>
                  <FolderGit2Icon className="size-4 shrink-0 text-muted-foreground" />
                  <span className="truncate">{accountLogin}</span>
                </>
              }
              description={`${owner} · ${access}`}
            >
              <Button
                variant="outline"
                size="sm"
                nativeButton={false}
                render={
                  <a href={url} target="_blank" rel="noopener noreferrer" />
                }
              >
                Choose repositories
                <ArrowUpRightIcon data-icon="inline-end" />
              </Button>
            </SettingsRow>
          );
        },
      )}
      <SettingsRow
        title={
          installed
            ? 'Another account or organization'
            : 'Install the GitHub app'
        }
        description={`Choose which repositories ${BRAND.name} can access.`}
      >
        <Button
          variant={installed ? 'outline' : 'default'}
          size="sm"
          nativeButton={false}
          render={<a href={installUrl} />}
        >
          <PlusIcon />
          Install on GitHub
        </Button>
      </SettingsRow>
    </SettingsGroup>
  );
}

function GitHubConnection() {
  const account = useGitHubAccount();
  const { connect, connecting } = useConnectGitHub();
  if (account.data === undefined) {
    return (
      <SettingsQueryState
        title="Couldn’t load your GitHub account"
        query={account}
      />
    );
  }
  if (!account.data) {
    return (
      <SettingsProfile
        media={<GitHubMark className="size-10" />}
        title="Connect your account"
        description="Let the agent work on private repositories, push branches and open pull requests."
      >
        <Button onClick={connect} disabled={connecting}>
          {connecting && <Spinner />}
          Connect GitHub
        </Button>
      </SettingsProfile>
    );
  }
  return (
    <>
      <ConnectedAccount account={account.data} />
      <RepositoryAccess account={account.data} />
    </>
  );
}

export function GitHubSettings({ linkError }: { linkError: string | null }) {
  return (
    <>
      {linkError && (
        <p role="alert" className="text-sm text-destructive">
          {linkError}
        </p>
      )}
      <GitHubConnection />
    </>
  );
}
