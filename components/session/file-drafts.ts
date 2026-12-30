"use client";

import { skipToken, useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";
import { useEffect } from "react";

import type { SessionFile } from "@/hooks/use-sessions";

type Draft = { base: SessionFile; content: string };
type Drafts = Map<string, Draft>;

// Keep unsaved source and its original revision across client navigation, only in this browser tab.
const drafts = { queryKey: ["file-drafts"], queryFn: skipToken, gcTime: Infinity } as const;

export function useDraftWarning() {
  const { data: dirty } = useQuery<Drafts, Error, boolean>({ ...drafts, select: (files) => files.size > 0 });
  useEffect(() => {
    if (!dirty) {
      return;
    }
    const warn = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = true;
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty]);
}

export function draftPaths(client: QueryClient, sessionId: string) {
  const files = client.getQueryData<Drafts>(drafts.queryKey);
  return [...(files ?? [])].flatMap(([key, draft]) =>
    key.startsWith(`${sessionId}:`) ? [draft.base.path] : [],
  );
}

export function discardDrafts(client: QueryClient, sessionId: string, path?: string) {
  client.setQueryData<Drafts>(drafts.queryKey, (files) => {
    if (!files) {
      return;
    }
    const next = new Map(files);
    if (path) {
      next.delete(`${sessionId}:${path}`);
    } else {
      for (const key of files.keys()) {
        if (key.startsWith(`${sessionId}:`)) {
          next.delete(key);
        }
      }
    }
    return next;
  });
}

export function useFileDraft(sessionId: string, path: string) {
  const key = `${sessionId}:${path}`;
  const client = useQueryClient();
  const { data: draft } = useQuery<Drafts, Error, Draft | undefined>({
    ...drafts,
    select: (files) => files.get(key),
  });

  const setDraft = (value: Draft | null | ((current?: Draft) => Draft | null)) => {
    client.setQueryData<Drafts>(drafts.queryKey, (files) => {
      const next = new Map(files);
      const updated = typeof value === "function" ? value(next.get(key)) : value;
      if (updated) {
        next.set(key, updated);
      } else {
        next.delete(key);
      }
      return next;
    });
  };
  return [draft, setDraft] as const;
}
