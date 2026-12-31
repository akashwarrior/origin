import 'server-only';

import {
  defaultShouldDehydrateQuery,
  dehydrate,
  noop,
  QueryClient,
  type QueryKey,
} from '@tanstack/react-query';

import { getGitHubAccount } from '@/lib/github/app.server';
import { getAgentSettings } from '@/lib/sessions/agent-settings.server';
import { listMemoryNotes } from '@/lib/sessions/memory.server';
import { monthlyUsage } from '@/lib/sessions/usage.server';
import {
  getAgentSessionDetails,
  listAgentSessions,
} from '@/lib/sessions/sessions.server';
import { keys, agentSessionQuery, agentSessionsQuery } from '@/lib/queries';

async function queryState(queryKey: QueryKey, queryFn: () => Promise<unknown>) {
  const client = new QueryClient();
  await client.query({ queryKey, queryFn }).catch(noop);
  return dehydrate(client);
}

export const prefetch = {
  agentSessions(userId: string) {
    const client = new QueryClient();
    void client
      .infiniteQuery({
        ...agentSessionsQuery(),
        queryFn: ({ pageParam }) =>
          listAgentSessions(userId, { cursor: pageParam ?? undefined }),
      })
      .catch(noop);
    // Both the sidebar and command menu can subscribe before the database responds.
    return dehydrate(client, {
      shouldDehydrateQuery: query =>
        defaultShouldDehydrateQuery(query) || query.state.status === 'pending',
    });
  },
  agentSession: (id: string) =>
    queryState(agentSessionQuery(id).queryKey, () =>
      getAgentSessionDetails(id, { opening: true }),
    ),
  agent: (userId: string) =>
    queryState(keys.agentSettings, () => getAgentSettings(userId)),
  memory: (userId: string) =>
    queryState(keys.memory, () => listMemoryNotes(userId)),
  usage: (userId: string) => queryState(keys.usage, () => monthlyUsage(userId)),
  github: (userId: string) =>
    queryState(keys.github, () => getGitHubAccount(userId)),
};
