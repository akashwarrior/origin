import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { HydrationBoundary } from '@tanstack/react-query';

import { GeneralSettings } from '@/components/settings/general-settings';
import { AgentSettings } from '@/components/settings/agent-settings';
import { GitHubSettings } from '@/components/settings/github-settings';
import { MemorySettings } from '@/components/settings/memory-settings';
import { UsageSettings } from '@/components/settings/usage-settings';
import { requireServerUser } from '@/lib/auth';
import { prefetch } from '@/lib/queries.server';
import { SETTINGS_SECTIONS } from '@/lib/settings-sections';

const findSection = (id: string) =>
  SETTINGS_SECTIONS.find(section => section.id === id);

export async function generateMetadata({
  params,
}: PageProps<'/settings/[section]'>): Promise<Metadata> {
  const section = findSection((await params).section);
  return { title: section ? `${section.title} settings` : 'Settings' };
}

function githubLinkError(code: string | string[] | undefined) {
  switch (Array.isArray(code) ? code[0] : code) {
    case undefined:
      return null;
    case 'access_denied':
      return 'GitHub authorization was cancelled.';
    case 'account_already_linked_to_different_user':
      return 'That GitHub account is already linked to another user.';
    case 'unable_to_link_account':
      return 'Couldn’t link GitHub. Sign in again and retry.';
    default:
      return 'Couldn’t connect to GitHub. Try again.';
  }
}

const panels = {
  agent: AgentSettings,
  memory: MemorySettings,
  usage: UsageSettings,
};

export default async function SettingsSectionPage({
  params,
  searchParams,
}: PageProps<'/settings/[section]'>) {
  const section = findSection((await params).section);
  if (!section) {
    notFound();
  }
  const { id, name, email, image } = await requireServerUser();
  const { id: key, title } = section;
  let content;
  if (key === 'general') {
    content = <GeneralSettings user={{ name, email, image }} />;
  } else if (key === 'github') {
    content = (
      <GitHubSettings linkError={githubLinkError((await searchParams).error)} />
    );
  } else {
    const Panel = panels[key];
    content = <Panel />;
  }
  return (
    <article className="@container/settings flex min-w-0 flex-col gap-7 sm:gap-8">
      <h1 className="text-2xl font-semibold tracking-tight">{title}</h1>
      <HydrationBoundary
        state={key === 'general' ? undefined : await prefetch[key](id)}
      >
        {content}
      </HydrationBoundary>
    </article>
  );
}
