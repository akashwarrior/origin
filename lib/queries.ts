import {
  environmentManager,
  type InfiniteData,
  infiniteQueryOptions,
  MutationCache,
  QueryClient,
  queryOptions,
} from '@tanstack/react-query';
import { toast } from 'sonner';

import {
  REVIEW_REPO_LIMIT,
  type PullRequestListPage,
} from '@/lib/github/pull-request-review';
import { publishedPull, type ChatPart } from '@/lib/project-chat/activity';
import type {
  GitHubAccount,
  GitHubRepository,
  MemoryNoteView,
  UsageSummary,
  SessionDetails,
  SessionSummary,
} from '@/lib/sessions/session-types';
import { errorMessage } from '@/lib/utils';

export const keys = {
  agentSessions: () => ['sessions'],
  agentSession: (id: string, ...scope: string[]) => ['session', id, ...scope],
  repositories: ['repositories'],
  memory: ['memory'],
  usage: ['usage'],
  agentSettings: ['agent-settings'],
  github: ['github'],
  pulls: (repos: string[], state: 'open' | 'closed') => [
    'github',
    'pulls',
    repos,
    state,
  ],
  pull: (owner: string, repo: string, number: number, ...scope: string[]) => [
    'github',
    'pull',
    owner,
    repo,
    number,
    ...scope,
  ],
} as const;

async function requestJson<T>(
  url: string,
  options: RequestInit,
  fallback: string,
): Promise<T> {
  const response = await fetch(url, options);
  if (!response.ok) {
    const body: unknown = await response.json().catch(() => null);
    const error =
      body && typeof body === 'object' && 'error' in body
        ? body.error
        : undefined;
    const message =
      typeof error === 'string' && error.trim() ? error : fallback;
    throw Object.assign(new Error(message), { status: response.status });
  }
  return (response.status === 204 ? undefined : await response.json()) as T;
}

export function fetchJson<T>(
  url: string,
  fallback: string,
  signal?: AbortSignal,
) {
  return requestJson<T>(url, { signal, cache: 'no-store' }, fallback);
}

export function sendJson<T = void>(
  url: string,
  method: string,
  body: unknown,
  fallback: string,
  signal?: AbortSignal,
) {
  return requestJson<T>(
    url,
    {
      method,
      signal,
      headers:
        body === undefined ? undefined : { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    },
    fallback,
  );
}

type AgentSessionsPage = {
  sessions: SessionSummary[];
  nextCursor: string | null;
};

export const agentSessionsQuery = (query = '') =>
  infiniteQueryOptions({
    queryKey: [...keys.agentSessions(), query],
    initialPageParam: null as string | null,
    queryFn: ({ signal, pageParam }) => {
      const params = new URLSearchParams({ query });
      if (pageParam) {
        params.set('cursor', pageParam);
      }
      return fetchJson<AgentSessionsPage>(
        `/api/projects?${params}`,
        'Failed to load sessions',
        signal,
      );
    },
    getNextPageParam: page => page.nextCursor,
    select: ({ pages }) => pages.flatMap(page => page.sessions),
    refetchOnWindowFocus: true,
    refetchInterval: ({ state }) => {
      if (state.error || !state.data) {
        return false;
      }
      let interval: number | false = false;
      for (const { sessions } of state.data.pages) {
        for (const { status, machineState } of sessions) {
          if (status === 'RUNNING' || status === 'QUEUED') {
            return 15_000;
          }
          if (status === 'PR_OPEN') {
            interval = 30_000;
          } else if (
            !interval &&
            ['RUNNING', 'BOOTING', 'STOPPING'].includes(machineState)
          ) {
            interval = 60_000;
          }
        }
      }
      return interval;
    },
  });

export const agentSessionQuery = (id: string) =>
  queryOptions({
    queryKey: keys.agentSession(id, 'details'),
    refetchOnWindowFocus: true,
    queryFn: ({ signal }) =>
      fetchJson<SessionDetails>(
        `/api/projects/${id}`,
        'Failed to load the session',
        signal,
      ),
    refetchInterval: ({ state: { data, error } }) => {
      if (error || !data) {
        return false;
      }
      if (['BOOTING', 'STOPPING'].includes(data.machineState)) {
        return 4_000;
      }
      if (data.status === 'RUNNING' || data.status === 'QUEUED') {
        return 15_000;
      }
      if (data.status === 'PR_OPEN' || data.machineState === 'RUNNING') {
        return 30_000;
      }
      return data.machineState === 'NONE' ? false : 60_000;
    },
  });

export async function acknowledgeSession(
  client: QueryClient,
  id: string,
  runId: string,
) {
  await sendJson(
    `/api/projects/${id}/read`,
    'POST',
    { runId },
    'Could not mark session read',
  );
  const key = agentSessionQuery(id).queryKey;
  const current = client.getQueryData(key);
  if (current?.unreadRunId === runId) {
    client.setQueryData(key, { ...current, unreadRunId: null });
  }
  client.setQueriesData<InfiniteData<AgentSessionsPage>>(
    { queryKey: keys.agentSessions() },
    data => {
      if (!data) {
        return;
      }
      return {
        ...data,
        pages: data.pages.map(page => ({
          ...page,
          sessions: page.sessions.map(row =>
            row.id === id && row.unreadRunId === runId
              ? { ...row, unreadRunId: null }
              : row,
          ),
        })),
      };
    },
  );
}

export function repositoryPage(page: number, signal: AbortSignal) {
  return fetchJson<{
    repositories: GitHubRepository[];
    nextPage: number | null;
  }>(`/api/github/repos?page=${page}`, 'Failed to load repositories', signal);
}

// Keep the first page independent of any extra pages loaded while searching the picker.
export const repositoriesQuery = () =>
  queryOptions({
    queryKey: keys.repositories,
    queryFn: ({ signal }) => repositoryPage(1, signal),
    retry: 1,
    staleTime: 60_000,
  });

export function reviewScope(repositories: GitHubRepository[]) {
  return repositories.slice(0, REVIEW_REPO_LIMIT).map(repo => repo.fullName);
}

export const pullsQuery = (repos: string[], state: 'open' | 'closed') =>
  infiniteQueryOptions({
    queryKey: keys.pulls(repos, state),
    initialPageParam: null as string | null,
    queryFn: ({ signal, pageParam }) => {
      const params = new URLSearchParams({ state, repos: repos.join(',') });
      if (pageParam) {
        params.set('cursor', pageParam);
      }
      return fetchJson<PullRequestListPage>(
        `/api/github/pulls?${params}`,
        'Failed to load pull requests',
        signal,
      );
    },
    getNextPageParam: page => page.nextCursor,
    retry: false,
  });

export const memoryQuery = () =>
  queryOptions({
    queryKey: keys.memory,
    queryFn: ({ signal }) =>
      fetchJson<{ notes: MemoryNoteView[] }>(
        '/api/memory',
        'Could not load memory notes',
        signal,
      ).then(data => data.notes),
  });

export const usageQuery = () =>
  queryOptions({
    queryKey: keys.usage,
    refetchInterval: 60_000,
    queryFn: ({ signal }) =>
      fetchJson<{ usage: UsageSummary }>(
        '/api/usage',
        'Could not load usage',
        signal,
      ).then(data => data.usage),
  });

export type AgentSettings = { compactAt: number; subagentDepth: number };

export const agentSettingsQuery = () =>
  queryOptions({
    queryKey: keys.agentSettings,
    queryFn: ({ signal }) =>
      fetchJson<AgentSettings>(
        '/api/agent-settings',
        'Could not load agent settings',
        signal,
      ),
  });

export const githubQuery = () =>
  queryOptions({
    queryKey: keys.github,
    // Let the shared account lookup finish across picker remounts.
    queryFn: () =>
      fetchJson<{ account: GitHubAccount | null }>(
        '/api/github',
        'Failed to load GitHub',
      ).then(data => data.account),
  });

/** Shell commands have no reliable list of changed files. Reconcile those when the turn ends. */
export function refreshAfterTools(
  client: QueryClient,
  id: string,
  parts: ChatPart[],
  seen: Set<string>,
) {
  const scopes = new Set<string>();
  const paths = new Set<string>();
  for (const part of parts) {
    if (
      !('toolCallId' in part) ||
      part.state !== 'output-available' ||
      seen.has(part.toolCallId)
    ) {
      continue;
    }
    seen.add(part.toolCallId);
    if (part.type === 'tool-editFile' || part.type === 'tool-writeFile') {
      if (
        part.output?.status !== 'success' ||
        !part.output.path.startsWith('/workspace/')
      ) {
        continue;
      }
      paths.add(part.output.path.slice('/workspace/'.length));
      scopes.add('diff');
      scopes.add('files');
      scopes.add('search');
    } else if (
      part.type === 'tool-updatePlan' ||
      part.type === 'tool-subagent' ||
      part.type === 'tool-messageSubagent' ||
      part.type === 'tool-stopSubagent'
    ) {
      scopes.add('details');
    } else if (part.type === 'tool-openPullRequest') {
      const pull = publishedPull(part);
      if (pull) {
        void client.invalidateQueries({
          queryKey: keys.pull(pull.owner, pull.repo, pull.number),
        });
      }
    }
  }
  for (const scope of scopes) {
    void client.invalidateQueries({ queryKey: keys.agentSession(id, scope) });
  }
  for (const path of paths) {
    void client.invalidateQueries({
      queryKey: keys.agentSession(id, 'file', path),
    });
  }
}

// Saved activity is immutable. Agent processes run separately from user terminals.
export function refreshAgentSession(client: QueryClient, id: string) {
  return Promise.all([
    client.invalidateQueries({
      queryKey: keys.agentSession(id),
      predicate: ({ queryKey }) =>
        queryKey[2] !== 'run' && queryKey[2] !== 'terminals',
    }),
    client.invalidateQueries({ queryKey: keys.agentSessions() }),
  ]);
}

function makeQueryClient() {
  return new QueryClient({
    defaultOptions: {
      queries: { staleTime: 30_000, refetchOnWindowFocus: false },
    },
    // Every failed change tells the person why; call sites only add what else should happen.
    mutationCache: new MutationCache({
      onError: error => {
        if (!environmentManager.isServer()) {
          toast.error(errorMessage(error, 'Something went wrong. Try again.'));
        }
      },
    }),
  });
}

let browserClient: QueryClient | undefined;

/** Only the browser reuses the provider's client across renders. */
export function getQueryClient() {
  if (environmentManager.isServer()) {
    return makeQueryClient();
  }
  return (browserClient ??= makeQueryClient());
}
