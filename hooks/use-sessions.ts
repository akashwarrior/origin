"use client";

import { useEffect } from "react";
import { toast } from "sonner";
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import {
  type AgentSettings,
  fetchJson,
  githubQuery,
  keys,
  memoryQuery,
  usageQuery,
  agentSettingsQuery,
  repositoriesQuery,
  sendJson,
  sessionQuery,
  sessionsQuery,
} from "@/lib/queries";
import type { MachineConfig } from "@/lib/sessions/machines";
import type {
  RepoDiff,
  SessionDetails,
  BackgroundProcess,
  SideChatSummary,
  TerminalSummary,
} from "@/lib/sessions/session-types";

/* Sessions */

export const useSessions = (enabled = true, query = "") =>
  useInfiniteQuery({
    ...sessionsQuery(query),
    enabled,
    select: ({ pages }) => pages.flatMap((page) => page.sessions),
  });
export const useSession = (id: string) => useQuery(sessionQuery(id));

/** A prefetch or a hidden tab does not count as reading the session. */
export function useReadReceipt(session: SessionDetails | undefined) {
  const client = useQueryClient();
  const { id, unreadRunId, unreadPulls } = session ?? {};
  useEffect(() => {
    if (!id || (!unreadRunId && !unreadPulls?.length)) {
      return;
    }
    let timer: ReturnType<typeof setTimeout>;
    const markVisible = () => {
      clearTimeout(timer);
      if (document.visibilityState !== "visible" || !document.hasFocus()) {
        return;
      }
      timer = setTimeout(() => {
        const body = { runId: unreadRunId, pulls: unreadPulls?.slice(0, 100) };
        void sendJson(`/api/projects/${id}/read`, "POST", body, "Could not mark session read")
          .then(() =>
            Promise.all([
              client.invalidateQueries({ queryKey: sessionQuery(id).queryKey }),
              client.invalidateQueries({ queryKey: keys.sessions() }),
            ]),
          )
          .catch(() => {
            /* Keep the result unread until the next focus or refresh. */
          });
      }, 600);
    };
    markVisible();
    document.addEventListener("visibilitychange", markVisible);
    window.addEventListener("focus", markVisible);
    window.addEventListener("blur", markVisible);
    return () => {
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", markVisible);
      window.removeEventListener("focus", markVisible);
      window.removeEventListener("blur", markVisible);
    };
  }, [client, id, unreadRunId, unreadPulls]);
}

export function useCreateSession() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (input: {
      machine: MachineConfig;
      prompt?: string;
      repository?: { fullName: string; branch: string };
    }) => sendJson<{ id: string }>("/api/projects", "POST", input, "Failed to start a session"),
    onSuccess: () => {
      // Opening the session doesn't depend on the sidebar having refreshed.
      void client.invalidateQueries({ queryKey: keys.sessions() });
    },
  });
}

export function useUpdateSession(id: string) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (input: { title?: string; pinned?: boolean; compactAt?: number | null }) =>
      sendJson<SessionDetails>(`/api/projects/${id}`, "PATCH", input, "Failed to update the session"),
    onSuccess: (data) => {
      client.setQueryData(sessionQuery(id).queryKey, data);
      void client.invalidateQueries({ queryKey: keys.sessions() });
    },
  });
}

export function useDeleteSession() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (id: string) =>
      sendJson<{ cleanupPending: true } | undefined>(
        `/api/projects/${id}`,
        "DELETE",
        undefined,
        "Failed to delete the session",
      ),
    onSuccess: (result) => {
      if (result?.cleanupPending) {
        toast.info("Session deleted. Machine and file cleanup will retry automatically.");
      }
      return client.invalidateQueries({ queryKey: keys.sessions() });
    },
  });
}

export function useMachineAction(id: string) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (action: "resume" | "stop" | "restore") =>
      sendJson(
        `/api/projects/${id}/machine`,
        "POST",
        { action },
        action === "restore"
          ? "Could not restore the backup"
          : action === "resume"
            ? "Could not resume the session"
            : "Could not stop the session",
      ),
    onSettled: () =>
      Promise.all([
        client.invalidateQueries({ queryKey: keys.session(id) }),
        client.invalidateQueries({ queryKey: keys.sessions() }),
      ]),
  });
}

/* What the session has open besides its chat: side chats, terminals and the agent's background processes */

export const useSideChats = (id: string, enabled: boolean) =>
  useQuery({
    queryKey: keys.session(id, "side-chats"),
    queryFn: ({ signal }) =>
      fetchJson<{ sideChats: SideChatSummary[] }>(
        `/api/projects/${id}/side-chats`,
        "Failed to load side chats",
        signal,
      ),
    select: (data) => data.sideChats,
    enabled,
    staleTime: 0,
  });

export function listTerminals(id: string, signal?: AbortSignal) {
  return fetchJson<{ terminals: TerminalSummary[] }>(
    `/api/projects/${id}/terminals`,
    "Failed to load terminals",
    signal,
  );
}

export const useTerminals = (id: string, enabled: boolean) =>
  useQuery({
    queryKey: keys.session(id, "terminals"),
    queryFn: ({ signal }) => listTerminals(id, signal),
    select: (data) => data.terminals,
    enabled,
    staleTime: 0,
  });

export const useBackgroundProcesses = (id: string, enabled: boolean) =>
  useQuery({
    queryKey: keys.session(id, "processes"),
    queryFn: ({ signal }) =>
      fetchJson<{ processes: BackgroundProcess[] }>(
        `/api/projects/${id}/processes`,
        "Failed to load processes",
        signal,
      ),
    select: (data) => (enabled ? data.processes : []),
    refetchOnWindowFocus: true,
    refetchInterval: 10_000,
    enabled,
    staleTime: 0,
  });

/* The session's machine: changes and files (refreshed by SSE tool events in use-thread-chat.ts) */

export function useSessionDiff(id: string, enabled: boolean) {
  return useQuery({
    queryKey: keys.session(id, "diff"),
    queryFn: ({ signal }) =>
      fetchJson<{ available: boolean; repos: RepoDiff[]; truncated: boolean }>(
        `/api/projects/${id}/diff`,
        "Failed to load changes",
        signal,
      ),
    enabled,
  });
}

export function useFileDiff(id: string, repo: string, path: string, enabled: boolean) {
  return useQuery({
    queryKey: keys.session(id, "diff", repo, path),
    queryFn: ({ signal }) =>
      fetchJson<{ chunk: string; truncated: boolean }>(
        `/api/projects/${id}/diff?${new URLSearchParams({ repo, path })}`,
        "Could not load the file diff",
        signal,
      ),
    enabled,
  });
}

export function useSessionFiles(id: string, enabled: boolean) {
  return useQuery({
    queryKey: keys.session(id, "files"),
    queryFn: ({ signal }) =>
      fetchJson<{ available: boolean; files: string[]; status: Record<string, string> }>(
        `/api/projects/${id}/files`,
        "Failed to load files",
        signal,
      ),
    enabled,
  });
}

export type SessionFile = { path: string; content: string; revision: string };

export function useSessionFile(id: string, path: string, enabled: boolean) {
  return useQuery({
    queryKey: keys.session(id, "file", path),
    queryFn: ({ signal }) =>
      fetchJson<SessionFile>(
        `/api/projects/${id}/files?path=${encodeURIComponent(path)}`,
        "Failed to open the file",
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
        "PUT",
        file,
        "Could not save the file",
      );
      return { ...file, revision: saved.revision };
    },
    onError: (_, file) => client.invalidateQueries({ queryKey: keys.session(id, "file", file.path) }),
    onSuccess: async (file) => {
      const queryKey = keys.session(id, "file", file.path);
      await client.cancelQueries({ queryKey });
      client.setQueryData(queryKey, file);
      void client.invalidateQueries({ queryKey: keys.session(id, "files") });
      void client.invalidateQueries({ queryKey: keys.session(id, "diff") });
      void client.invalidateQueries({ queryKey: keys.session(id, "search") });
    },
  });
}

export function useFileSearch(id: string, query: string, enabled: boolean) {
  return useQuery({
    queryKey: keys.session(id, "search", query),
    queryFn: ({ signal }) =>
      fetchJson<{ matches: Array<{ path: string; line: number; text: string }>; truncated: boolean }>(
        `/api/projects/${id}/files?q=${encodeURIComponent(query)}`,
        "Search failed",
        signal,
      ),
    enabled: enabled && query.trim().length >= 2,
    staleTime: 10_000,
  });
}

/* GitHub and repositories */

export const useGitHubAccount = () => useQuery(githubQuery());
export const useRepositories = (enabled = true) => useQuery({ ...repositoriesQuery(), enabled });

/** A repository's branches, default first; loaded when `enabled` (the branch picker is open). */
export function useBranches(fullName: string, enabled: boolean) {
  return useInfiniteQuery({
    queryKey: ["github", "branches", fullName],
    initialPageParam: 1,
    queryFn: ({ pageParam, signal }) =>
      fetchJson<{ branches: string[]; nextPage: number | null }>(
        `/api/github/repos/${fullName}/branches?page=${pageParam}`,
        "Failed to load branches",
        signal,
      ),
    getNextPageParam: (page) => page.nextPage,
    select: ({ pages }) => [...new Set(pages.flatMap((page) => page.branches))],
    enabled,
    staleTime: 60_000,
  });
}

export const useMemoryNotes = () => useQuery(memoryQuery());

export function useMemoryMutations() {
  const client = useQueryClient();
  const onSuccess = () => client.invalidateQueries({ queryKey: keys.memory });
  const add = useMutation({
    mutationFn: (note: { repository: string | null; content: string }) =>
      sendJson("/api/memory", "POST", note, "Could not save the note"),
    onSuccess,
  });
  const update = useMutation({
    mutationFn: ({ id, ...note }: { id: string; repository: string | null; content: string }) =>
      sendJson(`/api/memory/${id}`, "PATCH", note, "Could not save the note"),
    onSuccess,
  });
  const remove = useMutation({
    mutationFn: (id: string) =>
      sendJson(`/api/memory/${id}`, "DELETE", undefined, "Could not delete the note"),
    onSuccess,
  });
  return { add, update, remove };
}

export const useUsage = () => useQuery(usageQuery());

export const useAgentSettings = () => useQuery(agentSettingsQuery());

export function useUpdateAgentSettings() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (input: { compactAt?: number | null; subagentDepth?: number | null }) =>
      sendJson<AgentSettings>("/api/agent-settings", "PATCH", input, "Could not save the setting"),
    onSuccess: (data) => {
      client.setQueryData(keys.agentSettings, data);
      // Open sessions show the default next to their own setting.
      void client.invalidateQueries({ queryKey: ["session"] });
    },
  });
}
