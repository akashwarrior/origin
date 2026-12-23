"use client";

import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { ArrowUpRightIcon, FolderGit2Icon, PlusIcon } from "@/components/common/contour";
import { toast } from "sonner";

import { GitHubMark } from "@/components/common/github-mark";
import {
  SettingsGroup,
  SettingsPage,
  SettingsProfile,
  SettingsRow,
} from "@/components/settings/settings-section";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Spinner } from "@/components/ui/spinner";
import { useGitHubAccount } from "@/hooks/use-sessions";
import { authClient } from "@/lib/auth-client";
import { BRAND } from "@/lib/brand";
import { connectGitHub } from "@/lib/github/connect.client";
import { keys } from "@/lib/queries";
import type { GitHubAccount } from "@/lib/sessions/session-types";
import { errorMessage } from "@/lib/utils";

type Installation = GitHubAccount["installations"][number];

/** Where an installation's repositories are chosen on GitHub (an organization keeps its own under the org). */
const installationUrl = (installation: Installation) =>
  installation.accountType === "Organization"
    ? `https://github.com/organizations/${installation.accountLogin}/settings/installations/${installation.id}`
    : `https://github.com/settings/installations/${installation.id}`;

const external = (href: string) => <a href={href} target="_blank" rel="noopener noreferrer" />;

export function GitHubSettings() {
  const client = useQueryClient();
  const account = useGitHubAccount();
  const [pending, setPending] = useState<"connect" | "disconnect" | null>(null);

  const connect = () => {
    setPending("connect");
    connectGitHub().catch((error) => {
      toast.error(errorMessage(error, "Couldn't reach GitHub"));
      setPending(null);
    });
  };

  const disconnect = async () => {
    setPending("disconnect");
    const accounts = await authClient.listAccounts();
    const github = accounts.data?.find((linked) => linked.providerId === "github");
    const { error } = github ? await authClient.unlinkAccount({ accountId: github.id }) : { error: null };
    setPending(null);
    // better-auth refuses when GitHub is the only way to sign in to this account.
    if (error) return void toast.error(error.message || "Couldn't disconnect GitHub");
    toast.success("GitHub disconnected");
    void client.invalidateQueries({ queryKey: keys.github });
    void client.invalidateQueries({ queryKey: keys.repositories });
  };

  return (
    <SettingsPage title="GitHub">
      {account.isPending ? (
        <Skeleton className="h-16 w-full rounded-xl" />
      ) : (
        <SettingsProfile
          media={
            account.data ? (
              <Avatar className="size-12">
                <AvatarImage src={account.data.avatarUrl} alt="" />
                <AvatarFallback>{account.data.login[0]?.toUpperCase()}</AvatarFallback>
              </Avatar>
            ) : (
              <GitHubMark className="size-10" />
            )
          }
          title={account.data?.login ?? "GitHub"}
          description={account.data ? "git, gh and pull requests use this account." : "No connected account"}
        >
          {account.data ? (
            <Button variant="outline" onClick={() => void disconnect()} disabled={pending !== null}>
              {pending === "disconnect" && <Spinner />}
              Disconnect
            </Button>
          ) : (
            <Button onClick={connect} disabled={pending !== null}>
              {pending === "connect" ? <Spinner /> : <GitHubMark />}
              Connect
            </Button>
          )}
        </SettingsProfile>
      )}

      {account.data ? (
        <SettingsGroup
          title="Repository access"
          description={`Choose which repositories ${BRAND.name} can use on each account where its GitHub app is installed.`}
        >
          {account.data.installations.map((installation) => (
            <SettingsRow
              key={installation.id}
              title={
                <span className="flex min-w-0 items-center gap-2">
                  <FolderGit2Icon className="size-4 text-muted-foreground" />
                  <span className="truncate">{installation.accountLogin}</span>
                </span>
              }
              description={`${installation.accountType === "Organization" ? "Organization" : "Personal account"} · ${
                installation.repositorySelection === "all" ? "all repositories" : "selected repositories"
              }`}
            >
              <Button
                variant="outline"
                size="sm"
                nativeButton={false}
                render={external(installationUrl(installation))}
              >
                Choose repositories
                <ArrowUpRightIcon data-icon="inline-end" />
              </Button>
            </SettingsRow>
          ))}
          <SettingsRow
            title={
              account.data.installations.length ? "Another account or organization" : "Install the GitHub app"
            }
            description={`Install the ${BRAND.name} app where your repositories are.`}
          >
            <Button
              variant={account.data.installations.length ? "outline" : "default"}
              size="sm"
              nativeButton={false}
              render={<a href={account.data.installUrl} />}
            >
              <PlusIcon />
              Install on GitHub
            </Button>
          </SettingsRow>
        </SettingsGroup>
      ) : (
        !account.isPending && (
          <p className="text-sm text-muted-foreground">
            Without GitHub, the agent can only clone public repositories. Connect it to work on private
            repositories, push branches and open pull requests.
          </p>
        )
      )}
    </SettingsPage>
  );
}
