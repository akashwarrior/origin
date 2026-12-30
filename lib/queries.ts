import {
  infiniteQueryOptions,
  isServer,
  MutationCache,
  QueryClient,
  queryOptions,
} from "@tanstack/react-query";
import { toast } from "sonner";

import { REVIEW_REPO_LIMIT, type PullRequestListPage } from "@/lib/github/pull-request-review";
import { errorMessage } from "@/lib/utils";
import type { ChatPart } from "@/lib/project-chat/activity";

import type {
  GitHubAccount,
  GitHubRepository,
  MemoryNoteView,
  UsageSummary,
  SessionDetails,
  SessionSummary,
} from "@/lib/sessions/session-types";

/**
 * Query keys and fetchers for the app's data, shared by client hooks and by server components that
 * prefetch the same keys (see `lib/queries.server.ts`), so a server-rendered page hydrates the cache.
 */

export const keys = {
  sessions: () => ["sessions"],
  session: (id: string, ...scope: string[]) => ["session", id, ...scope],
  repositories: ["repositories"],
  memory: ["memory"],
  usage: ["usage"],
  agentSettings: ["agent-settings"],
  github: ["github"],
  pulls: (repos: string[], state: "open" | "closed") => ["github", "pulls", repos, state],
  pull: (owner: string, repo: string, number: number, ...scope: string[]) => [
    "github",
    "pull",
    owner,
    repo,
    number,
    ...scope,
  ],
} as const;

/** Throws the API's `{ error }` message, or `fallback`, when the response is not ok. */
async function ensureResponseOk(response: Response, fallback: string) {
  if (response.ok) {
    return;
  }
  const body: unknown = await response.json().catch(() => null);
  const message =
    body && typeof body === "object" && "error" in body && typeof body.error === "string" && body.error.trim()
      ? body.error
      : fallback;
  throw Object.assign(new Error(message), { status: response.status });
}

export async function fetchJson<T>(url: string, fallback: string, signal?: AbortSignal) {
  const response = await fetch(url, { signal, cache: "no-store" });
  await ensureResponseOk(response, fallback);
  return (await response.json()) as T;
}

/** Sends a JSON body (or none) and returns the parsed reply, if any. */
export async function sendJson<T = void>(
  url: string,
  method: string,
  body: unknown,
  fallback: string,
  signal?: AbortSignal,
) {
  const response = await fetch(url, {
    method,
    signal,
    ...(body === undefined
      ? {}
      : { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }),
  });
  await ensureResponseOk(response, fallback);
  return (response.status === 204 ? undefined : await response.json()) as T;
}

export const sessionsQuery = (query = "") =>
  infiniteQueryOptions({
    queryKey: [...keys.sessions(), query],
    initialPageParam: null as string | null,
    queryFn: ({ signal, pageParam }) => {
      const params = new URLSearchParams({ query, limit: "50" });
      if (pageParam) {
        params.set("cursor", pageParam);
      }
      return fetchJson<{ sessions: SessionSummary[]; nextCursor: string | null }>(
        `/api/projects?${params}`,
        "Failed to load sessions",
        signal,
      );
    },
    getNextPageParam: (page) => page.nextCursor,
    refetchOnWindowFocus: true,
    // Statuses change on the server too: a turn ends, a subagent finishes, an idle machine sleeps.
    refetchInterval: ({ state }) => {
      if (state.error) {
        return false;
      }
      const sessions = state.data?.pages.flatMap((page) => page.sessions) ?? [];
      if (sessions.some((session) => session.status === "working" || session.status === "queued")) {
        return 15_000;
      }
      if (sessions.some((session) => session.pullRequestCount)) {
        return 30_000;
      }
      return sessions.some((session) =>
        ["RUNNING", "BOOTING", "STOPPING", "ARCHIVING"].includes(session.machineState),
      )
        ? 60_000
        : false;
    },
  });

export const sessionQuery = (id: string) =>
  queryOptions({
    queryKey: keys.session(id, "details"),
    refetchOnWindowFocus: true,
    queryFn: ({ signal }) =>
      fetchJson<SessionDetails>(`/api/projects/${id}`, "Failed to load the session", signal),
    refetchInterval: (query) => {
      if (query.state.error) {
        return false;
      }
      const data = query.state.data;
      if (!data) {
        return false;
      }
      if (["BOOTING", "STOPPING", "ARCHIVING"].includes(data.machineState)) {
        return 4_000;
      }
      if (data.status === "working" || data.status === "queued") {
        return 15_000;
      }
      if (data.pullRequests.some((pr) => !pr.syncedAt || pr.ci === "PENDING" || pr.ci === "EXPECTED")) {
        return 15_000;
      }
      return data.pullRequestCount || data.machineState === "RUNNING"
        ? 30_000
        : data.machineState === "NONE"
          ? false
          : 60_000;
    },
  });

export function repositoryPage(page: number, signal: AbortSignal) {
  return fetchJson<{ repositories: GitHubRepository[]; nextPage: number | null }>(
    `/api/github/repos?page=${page}`,
    "Failed to load repositories",
    signal,
  );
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
  return repositories.slice(0, REVIEW_REPO_LIMIT).map((repo) => repo.fullName);
}

export const pullsQuery = (repos: string[], state: "open" | "closed") =>
  infiniteQueryOptions({
    queryKey: keys.pulls(repos, state),
    initialPageParam: null as string | null,
    queryFn: ({ signal, pageParam }) => {
      const params = new URLSearchParams({ state, repos: repos.join(",") });
      if (pageParam) {
        params.set("cursor", pageParam);
      }
      return fetchJson<PullRequestListPage>(
        `/api/github/pulls?${params}`,
        "Failed to load pull requests",
        signal,
      );
    },
    getNextPageParam: (page) => page.nextCursor,
    retry: false,
  });

export async function prefetchReview(client: QueryClient) {
  void client.prefetchQuery(githubQuery());
  const page = await client.ensureQueryData(repositoriesQuery()).catch(() => null);
  if (page?.repositories.length) {
    await client.prefetchInfiniteQuery(pullsQuery(reviewScope(page.repositories), "open"));
  }
}

export const memoryQuery = () =>
  queryOptions({
    queryKey: keys.memory,
    queryFn: ({ signal }) =>
      fetchJson<{ notes: MemoryNoteView[] }>("/api/memory", "Could not load memory notes", signal).then(
        (data) => data.notes,
      ),
  });

export const usageQuery = () =>
  queryOptions({
    queryKey: keys.usage,
    refetchInterval: 60_000,
    queryFn: ({ signal }) =>
      fetchJson<{ usage: UsageSummary }>("/api/usage", "Could not load usage", signal).then(
        (data) => data.usage,
      ),
  });

export type AgentSettings = { compactAt: number; subagentDepth: number };

export const agentSettingsQuery = () =>
  queryOptions({
    queryKey: keys.agentSettings,
    queryFn: ({ signal }) =>
      fetchJson<AgentSettings>("/api/agent-settings", "Could not load agent settings", signal),
  });

export const githubQuery = () =>
  queryOptions({
    queryKey: keys.github,
    queryFn: ({ signal }) =>
      fetchJson<{ account: GitHubAccount | null }>("/api/github", "Failed to load GitHub", signal).then(
        (data) => data.account,
      ),
  });

/** Shell commands have no reliable list of changed files. Reconcile those when the turn ends. */
export function refreshAfterTools(client: QueryClient, id: string, parts: ChatPart[], seen: Set<string>) {
  const scopes = new Set<string>();
  const paths = new Set<string>();
  for (const part of parts) {
    if (!("toolCallId" in part) || !("state" in part)) {
      continue;
    }
    if (part.state !== "output-available" && part.state !== "output-error") {
      continue;
    }
    if (seen.has(part.toolCallId)) {
      continue;
    }
    seen.add(part.toolCallId);
    if (part.type === "tool-shell") {
      // A shell call may have started or restarted a background process.
      scopes.add("processes");
    } else if (part.type === "tool-editFile" || part.type === "tool-writeFile") {
      if (part.output?.status !== "success" || !part.output.path.startsWith("/workspace/")) {
        continue;
      }
      paths.add(part.output.path.slice("/workspace/".length));
      scopes.add("diff");
      scopes.add("files");
      scopes.add("search");
    } else if (
      part.type === "tool-updatePlan" ||
      part.type === "tool-subagent" ||
      part.type === "tool-stopSubagent" ||
      part.type === "tool-openPullRequest"
    ) {
      scopes.add("details");
    }
  }
  for (const scope of scopes) {
    void client.invalidateQueries({ queryKey: keys.session(id, scope) });
  }
  for (const path of paths) {
    void client.invalidateQueries({ queryKey: keys.session(id, "file", path) });
  }
}

/**
 * After a turn: what it may have changed (details, plan, processes, diff, files), and its status in
 * the session list. Finished runs' steps don't change.
 */
export function refreshSession(client: QueryClient, id: string) {
  return Promise.all([
    client.invalidateQueries({
      queryKey: keys.session(id),
      predicate: ({ queryKey }) => queryKey[2] !== "run",
    }),
    client.invalidateQueries({ queryKey: keys.sessions() }),
  ]);
}

export function makeQueryClient() {
  return new QueryClient({
    defaultOptions: {
      queries: { staleTime: 30_000, refetchOnWindowFocus: false },
    },
    // Every failed change tells the person why; call sites only add what else should happen.
    mutationCache: new MutationCache({
      onError: (error) => {
        if (!isServer) {
          toast.error(errorMessage(error, "Something went wrong. Try again."));
        }
      },
    }),
  });
}

let browserClient: QueryClient | undefined;

/** One client for the browser session; the server makes one per request (see `queries.server.ts`). */
export function getQueryClient() {
  if (isServer) {
    return makeQueryClient();
  }
  return (browserClient ??= makeQueryClient());
}
