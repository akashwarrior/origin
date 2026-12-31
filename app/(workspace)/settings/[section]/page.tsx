import { HydrationBoundary } from '@tanstack/react-query';
import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import type { ReactNode } from 'react';

import { GeneralSettings } from '@/components/settings/general-settings';
import { AgentSettings } from '@/components/settings/agent-settings';
import { GitHubSettings } from '@/components/settings/github-settings';
import { MemorySettings } from '@/components/settings/memory-settings';
import { UsageSettings } from '@/components/settings/usage-settings';
import { requireServerUser } from '@/lib/auth';
import { prefetch } from '@/lib/queries.server';
import { SETTINGS_SECTIONS } from '@/lib/settings-sections';

type Props = PageProps<'/settings/[section]'>;

async function getSection(params: Props['params']) {
  const { section } = await params;
  const match = SETTINGS_SECTIONS.find(item => item.id === section);
  if (!match) {
    notFound();
  }
  return match;
}

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { title } = await getSection(params);
  return { title: `${title} settings` };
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
}: Props) {
  const [{ id: section, title }, user] = await Promise.all([
    getSection(params),
    requireServerUser(),
  ]);

  const state = section === 'general' ? null : prefetch[section](user.id);
  let panel: ReactNode;
  if (section === 'general') {
    const { name, email, image } = user;
    panel = <GeneralSettings user={{ name, email, image }} />;
  } else if (section === 'github') {
    const { error } = await searchParams;
    panel = <GitHubSettings linkError={githubLinkError(error)} />;
  } else {
    const Panel = panels[section];
    panel = <Panel />;
  }

  return (
    <article className="@container/settings flex min-w-0 flex-col gap-7 sm:gap-8">
      <h1 className="text-2xl font-semibold tracking-tight">{title}</h1>
      {state ? (
        <HydrationBoundary state={await state}>{panel}</HydrationBoundary>
      ) : (
        panel
      )}
    </article>
  );
}
