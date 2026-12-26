import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { HydrationBoundary } from "@tanstack/react-query";

import { GeneralSettings } from "@/components/settings/general-settings";
import { AgentSettings } from "@/components/settings/agent-settings";
import { GitHubSettings } from "@/components/settings/github-settings";
import { MemorySettings } from "@/components/settings/memory-settings";
import { UsageSettings } from "@/components/settings/usage-settings";
import { requireServerUser } from "@/lib/auth";
import { dehydratedState, prefetch } from "@/lib/queries.server";
import { SETTINGS_SECTIONS, type SettingsSectionId } from "@/lib/settings-sections";

const PAGES: Record<
  SettingsSectionId,
  { render: (error: string | null) => React.ReactNode; prefetch?: (userId: string) => Promise<unknown> }
> = {
  general: { render: () => <GeneralSettings /> },
  github: { render: (error) => <GitHubSettings linkError={error} />, prefetch: prefetch.github },
  agent: { render: () => <AgentSettings /> },
  memory: { render: () => <MemorySettings />, prefetch: prefetch.memory },
  usage: { render: () => <UsageSettings />, prefetch: prefetch.usage },
};

const find = (id: string) => SETTINGS_SECTIONS.find((section) => section.id === id);

export async function generateMetadata({ params }: PageProps<"/settings/[section]">): Promise<Metadata> {
  const section = find((await params).section);
  return { title: section ? `${section.title} settings` : "Settings" };
}

function githubLinkError(code: string | string[] | undefined) {
  switch (Array.isArray(code) ? code[0] : code) {
    case undefined:
      return null;
    case "access_denied":
      return "GitHub authorization was cancelled.";
    case "account_already_linked_to_different_user":
      return "That GitHub account is already linked to another user.";
    case "email_does_not_match":
      return "Your GitHub email must match your account email.";
    case "unable_to_link_account":
      return "Couldn’t link GitHub. Sign in again and retry.";
    default:
      return "Couldn’t connect to GitHub. Try again.";
  }
}

export default async function SettingsSectionPage({
  params,
  searchParams,
}: PageProps<"/settings/[section]">) {
  const section = find((await params).section);
  if (!section) notFound();
  const page = PAGES[section.id];
  const user = await requireServerUser();
  await page.prefetch?.(user.id);
  const linkError = section.id === "github" ? githubLinkError((await searchParams).error) : null;
  return <HydrationBoundary state={dehydratedState()}>{page.render(linkError)}</HydrationBoundary>;
}
