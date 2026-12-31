'use client';

import { useEffect } from 'react';
import { toast } from 'sonner';
import {
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient,
  useSuspenseInfiniteQuery,
  useSuspenseQuery,
} from '@tanstack/react-query';

import {
  type AgentSettings,
  acknowledgeSession,
  fetchJson,
  githubQuery,
  keys,
  memoryQuery,
  usageQuery,
  agentSettingsQuery,
  repositoriesQuery,
  sendJson,
  agentSessionQuery,
  agentSessionsQuery,
} from '@/lib/queries';
import type { MachineConfig } from '@/lib/sessions/machines';
import type {
  RepoDiff,
  SessionDetails,
  SideChatSummary,
  TerminalSummary,
} from '@/lib/sessions/session-types';

export const useAgentSessions = () =>
  useSuspenseInfiniteQuery(agentSessionsQuery());

export const useAgentSessionSearch = (query: string, enabled: boolean) =>
  useInfiniteQuery({ ...agentSessionsQuery(query), enabled });

export const useAgentSession = (id: string) =>
  useSuspenseQuery(agentSessionQuery(id));

/** A prefetch or a hidden tab does not count as reading the session. */
export function useReadReceipt({ id, unreadRunId }: SessionDetails) {
  const client = useQueryClient();
  useEffect(() => {
    if (!unreadRunId) {
      return;
    }
    let timer: ReturnType<typeof setTimeout>;
    const markVisible = () => {
      clearTimeout(timer);
      if (document.visibilityState !== 'visible' || !document.hasFocus()) {
        return;
      }
      timer = setTimeout(() => {
        void acknowledgeSession(client, id, unreadRunId).catch(() => {
          /* Keep the result unread until the next focus or refresh. */
        });
      }, 600);
    };
    markVisible();
    document.addEventListener('visibilitychange', markVisible);
    window.addEventListener('focus', markVisible);
    window.addEventListener('blur', markVisible);
    return () => {
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', markVisible);
      window.removeEventListener('focus', markVisible);
      window.removeEventListener('blur', markVisible);
    };
  }, [client, id, unreadRunId]);
}

export function useCreateAgentSession() {
  return useMutation({
    mutationFn: (input: {
      machine: MachineConfig;
      prompt?: string;
      repository?: { fullName: string; branch: string };
    }) =>
      sendJson<{ id: string }>(
        '/api/projects',
        'POST',
        input,
        'Failed to start a session',
      ),
  });
}

export function useUpdateAgentSession(id: string) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (input: {
      title?: string;
      pinned?: boolean;
      compactAt?: number | null;
    }) =>
      sendJson<SessionDetails>(
        `/api/projects/${id}`,
        'PATCH',
        input,
        'Failed to update the session',
      ),
    onSuccess: async data => {
      const queryKey = agentSessionQuery(id).queryKey;
      await client.cancelQueries({ queryKey });
      client.setQueryData(queryKey, data);
      void client.invalidateQueries({ queryKey: keys.agentSessions() });
    },
  });
}

export function useDeleteAgentSession() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (id: string) =>
      sendJson<{ cleanupPending: true } | undefined>(
        `/api/projects/${id}`,
        'DELETE',
        undefined,
        'Failed to delete the session',
      ),
    onSuccess: result => {
      if (result?.cleanupPending) {
        toast.info(
          'Session deleted. Machine and file cleanup will retry automatically.',
        );
      }
      return client.invalidateQueries({ queryKey: keys.agentSessions() });
    },
  });
}

export function useMachineAction(id: string) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (action: 'resume' | 'stop' | 'restore') =>
      sendJson(
        `/api/projects/${id}/machine`,
        'POST',
        { action },
        action === 'restore'
          ? 'Could not restore the backup'
          : `Could not ${action} the session`,
      ),
    onSettled: () =>
      Promise.all([
        client.invalidateQueries({ queryKey: keys.agentSession(id) }),
        client.invalidateQueries({ queryKey: keys.agentSessions() }),
      ]),
  });
}

export const useSideChats = (id: string, enabled: boolean) =>
  useQuery({
    queryKey: keys.agentSession(id, 'side-chats'),
    queryFn: ({ signal }) =>
      fetchJson<{ sideChats: SideChatSummary[] }>(
        `/api/projects/${id}/side-chats`,
        'Failed to load side chats',
        signal,
      ),
    select: data => data.sideChats,
    enabled,
    staleTime: 0,
  });

export function listTerminals(id: string, signal?: AbortSignal) {
  return fetchJson<{ terminals: TerminalSummary[] }>(
    `/api/projects/${id}/terminals`,
    'Failed to load terminals',
    signal,
  );
}

export const useTerminals = (id: string, enabled: boolean) =>
  useQuery({
    queryKey: keys.agentSession(id, 'terminals'),
    queryFn: ({ signal }) => listTerminals(id, signal),
    select: data => (enabled ? data.terminals : []),
    enabled,
    staleTime: 0,
  });

export function useSessionDiff(id: string, enabled: boolean) {
  return useQuery({
    queryKey: keys.agentSession(id, 'diff'),
    queryFn: ({ signal }) =>
      fetchJson<{ available: boolean; repos: RepoDiff[]; truncated: boolean }>(
        `/api/projects/${id}/diff`,
        'Failed to load changes',
        signal,
      ),
    enabled,
  });
}

export function useFileDiff(
  id: string,
  repo: string,
  path: string,
  enabled: boolean,
) {
  return useQuery({
    queryKey: keys.agentSession(id, 'diff', repo, path),
    queryFn: ({ signal }) =>
      fetchJson<{ chunk: string; truncated: boolean }>(
        `/api/projects/${id}/diff?${new URLSearchParams({ repo, path })}`,
        'Could not load the file diff',
        signal,
      ),
    enabled,
  });
}

export function useSessionFiles(id: string, enabled: boolean) {
  return useQuery({
    queryKey: keys.agentSession(id, 'files'),
    queryFn: ({ signal }) =>
      fetchJson<{
        available: boolean;
        files: string[];
        status: Record<string, string>;
      }>(`/api/projects/${id}/files`, 'Failed to load files', signal),
    enabled,
  });
}

export interface SessionFile {
  path: string;
  content: string;
  revision: string;
}

export function useSessionFile(id: string, path: string, enabled: boolean) {
  return useQuery({
    queryKey: keys.agentSession(id, 'file', path),
    queryFn: ({ signal }) =>
      fetchJson<SessionFile>(
        `/api/projects/${id}/files?path=${encodeURIComponent(path)}`,
        'Failed to open the file',
        signal,
      ),
    enabled,
  });
}

export function useSaveFile(id: string) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: async (file: SessionFile) => {
      const saved = await sendJson<{ revision: string }>(
        `/api/projects/${id}/files`,
        'PUT',
        file,
        'Could not save the file',
      );
      return { ...file, revision: saved.revision };
    },
    onError: (_, file) =>
      client.invalidateQueries({
        queryKey: keys.agentSession(id, 'file', file.path),
      }),
    onSuccess: async file => {
      const queryKey = keys.agentSession(id, 'file', file.path);
      await client.cancelQueries({ queryKey });
      client.setQueryData(queryKey, file);
      for (const scope of ['files', 'diff', 'search']) {
        void client.invalidateQueries({
          queryKey: keys.agentSession(id, scope),
        });
      }
    },
  });
}

export function useFileSearch(id: string, query: string, enabled: boolean) {
  return useQuery({
    queryKey: keys.agentSession(id, 'search', query),
    queryFn: ({ signal }) =>
      fetchJson<{
        matches: Array<{ path: string; line: number; text: string }>;
        truncated: boolean;
      }>(
        `/api/projects/${id}/files?q=${encodeURIComponent(query)}`,
        'Search failed',
        signal,
      ),
    enabled: enabled && query.trim().length >= 2,
    staleTime: 10_000,
  });
}

export const useGitHubAccount = () => useQuery(githubQuery());
export const useRepositories = (enabled = true) =>
  useQuery({ ...repositoriesQuery(), enabled });

export function useGitHubRepositories() {
  const account = useGitHubAccount();
  const installed = Boolean(account.data?.installations.length);
  const repositories = useRepositories(installed);
  return { account, installed, repositories };
}

interface BranchPage {
  branches: string[];
  nextPage: number | null;
}

function selectBranches({ pages }: { pages: BranchPage[] }) {
  return [...new Set(pages.flatMap(page => page.branches))];
}

export function useBranches(fullName: string, enabled: boolean) {
  return useInfiniteQuery({
    queryKey: ['github', 'branches', fullName],
    initialPageParam: 1,
    queryFn: ({ pageParam, signal }) =>
      fetchJson<BranchPage>(
        `/api/github/repos/${fullName}/branches?page=${pageParam}`,
        'Failed to load branches',
        signal,
      ),
    getNextPageParam: page => page.nextPage,
    select: selectBranches,
    enabled,
    staleTime: 60_000,
  });
}

export const useMemoryNotes = () => useQuery(memoryQuery());

export function useSaveMemoryNote() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: ({
      id,
      ...note
    }: {
      id?: string;
      repository: string | null;
      content: string;
    }) =>
      sendJson(
        id ? `/api/memory/${id}` : '/api/memory',
        id ? 'PATCH' : 'POST',
        note,
        'Could not save the note',
      ),
    onSuccess: () => client.invalidateQueries({ queryKey: keys.memory }),
  });
}

export function useDeleteMemoryNote() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (id: string) =>
      sendJson(
        `/api/memory/${id}`,
        'DELETE',
        undefined,
        'Could not delete the note',
      ),
    onSuccess: () => client.invalidateQueries({ queryKey: keys.memory }),
  });
}

export const useUsage = () => useQuery(usageQuery());

export const useAgentSettings = () => useQuery(agentSettingsQuery());

export function useUpdateAgentSettings() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (input: {
      compactAt?: number | null;
      subagentDepth?: number | null;
    }) =>
      sendJson<AgentSettings>(
        '/api/agent-settings',
        'PATCH',
        input,
        'Could not save the setting',
      ),
    onSuccess: (data, input) => {
      client.setQueryData(keys.agentSettings, data);
      if (input.compactAt !== undefined) {
        client.setQueriesData<SessionDetails>(
          {
            queryKey: ['session'],
            predicate: ({ queryKey }) => queryKey[2] === 'details',
          },
          session =>
            session && { ...session, defaultCompactAt: data.compactAt },
        );
      }
    },
  });
}
