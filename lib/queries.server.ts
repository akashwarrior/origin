import 'server-only';

import {
  defaultShouldDehydrateQuery,
  dehydrate,
  noop,
  QueryClient,
  type QueryKey,
} from '@tanstack/react-query';

import { getGitHubAccount } from '@/lib/github/app.server';
import { agentSessionQuery, agentSessionsQuery, keys } from '@/lib/queries';
import { getAgentSettings } from '@/lib/sessions/agent-settings.server';
import { listMemoryNotes } from '@/lib/sessions/memory.server';
import {
  getAgentSessionDetails,
  listAgentSessions,
} from '@/lib/sessions/sessions.server';
import { monthlyUsage } from '@/lib/sessions/usage.server';

async function queryState(queryKey: QueryKey, queryFn: () => Promise<unknown>) {
  const client = new QueryClient();
  await client.query({ queryKey, queryFn }).catch(noop);
  return dehydrate(client);
}

function streamingState(client: QueryClient) {
  return dehydrate(client, {
    shouldDehydrateQuery: query =>
      defaultShouldDehydrateQuery(query) || query.state.status === 'pending',
  });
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
    return streamingState(client);
  },
  agentSession(userId: string, id: string) {
    const client = new QueryClient();
    void client
      .query({
        queryKey: agentSessionQuery(id).queryKey,
        queryFn: () => getAgentSessionDetails(userId, id, { opening: true }),
      })
      .catch(noop);
    return streamingState(client);
  },
  agent: (userId: string) =>
    queryState(keys.agentSettings, () => getAgentSettings(userId)),
  memory: (userId: string) =>
    queryState(keys.memory, () => listMemoryNotes(userId)),
  usage: (userId: string) => queryState(keys.usage, () => monthlyUsage(userId)),
  github: (userId: string) =>
    queryState(keys.github, () => getGitHubAccount(userId)),
};
