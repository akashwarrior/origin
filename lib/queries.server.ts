import "server-only";

import { cache } from "react";
import { dehydrate } from "@tanstack/react-query";

import { getGitHubAccount } from "@/lib/github/app.server";
import { listMemoryNotes } from "@/lib/sessions/memory.server";
import { monthlyUsage } from "@/lib/sessions/usage.server";
import { getSessionDetails, listSessions } from "@/lib/sessions/sessions.server";
import {
  githubQuery,
  makeQueryClient,
  memoryQuery,
  usageQuery,
  sessionQuery,
  sessionsQuery,
} from "@/lib/queries";

/**
 * Server-side prefetching: each helper fills the same key a client hook reads, from the database
 * directly, so pages render with data and the client cache starts warm.
 */

/** One QueryClient per request, shared by every server component that renders in it. */
const getServerQueryClient = cache(makeQueryClient);

export const prefetch = {
  sessions: (userId: string) =>
    getServerQueryClient().prefetchInfiniteQuery({
      ...sessionsQuery(),
      queryFn: ({ pageParam }) => listSessions(userId, { cursor: pageParam ?? undefined }),
    }),
  session: (id: string) =>
    getServerQueryClient().prefetchQuery({ ...sessionQuery(id), queryFn: () => getSessionDetails(id) }),
  memory: (userId: string) =>
    getServerQueryClient().prefetchQuery({ ...memoryQuery(), queryFn: () => listMemoryNotes(userId) }),
  usage: (userId: string) =>
    getServerQueryClient().prefetchQuery({ ...usageQuery(), queryFn: () => monthlyUsage(userId) }),
  github: (userId: string) =>
    getServerQueryClient().prefetchQuery({ ...githubQuery(), queryFn: () => getGitHubAccount(userId) }),
};

/** The request's prefetched data, for a `HydrationBoundary`. */
export function dehydratedState() {
  return dehydrate(getServerQueryClient());
}
