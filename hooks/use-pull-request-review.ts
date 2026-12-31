'use client';

import { useCallback, useMemo } from 'react';
import { useRouter } from 'next/navigation';
import {
  useQueries,
  useMutation,
  useQuery,
  useQueryClient,
  type UseQueryResult,
} from '@tanstack/react-query';
import { toast } from 'sonner';

import { useCreateAgentSession } from '@/hooks/use-sessions';
import {
  MAX_GITHUB_FILE_PAGES,
  PR_FILES_PER_PAGE,
  VIEWED_PATH_LIMIT,
  pullApiBase,
} from '@/lib/github/pull-request-review';
import type {
  InlineCommentInput,
  MergeMethod,
  PullRequestActivity,
  PullRequestFile,
  PullRequestFilesPayload,
  PullRequestRef,
  PullRequestSummary,
  ReviewEvent,
} from '@/lib/github/pull-request-review';
import { fetchJson, keys, sendJson } from '@/lib/queries';
import { DEFAULT_MACHINE } from '@/lib/sessions/machines';

export function usePullRequestSummary(ref: PullRequestRef) {
  return useQuery({
    queryKey: keys.pull(ref.owner, ref.repo, ref.number, 'summary'),
    queryFn: ({ signal }) =>
      fetchJson<PullRequestSummary>(
        pullApiBase(ref),
        'Failed to load pull request',
        signal,
      ),
    staleTime: 15_000,
  });
}

export function usePullRequestActivity(ref: PullRequestRef) {
  return useQuery({
    queryKey: keys.pull(ref.owner, ref.repo, ref.number, 'activity'),
    queryFn: ({ signal }) =>
      fetchJson<PullRequestActivity>(
        `${pullApiBase(ref)}/activity`,
        'Failed to load pull request activity',
        signal,
      ),
    staleTime: 15_000,
  });
}

// Fetch independently so one slow GitHub page cannot block its neighbors.
// Reserve one extra slot for a direct jump while background reads are busy.
const BACKGROUND_REQUESTS = 5;

function createFileLoader(url: string, base: string, head: string) {
  const waiting = new Map<number, () => void>();
  let active = 0;
  let target = 1;

  function drain() {
    while (waiting.size && active < BACKGROUND_REQUESTS) {
      const page = [...waiting.keys()].sort(
        (a, b) => Math.abs(a - target) - Math.abs(b - target),
      )[0];
      waiting.get(page)!();
    }
    if (active === BACKGROUND_REQUESTS) {
      waiting.get(target)?.();
    }
  }

  function load(page: number, signal: AbortSignal) {
    return new Promise<PullRequestFilesPayload>((resolve, reject) => {
      const cancel = () => {
        waiting.delete(page);
        reject(signal.reason);
      };
      if (signal.aborted) {
        return cancel();
      }
      signal.addEventListener('abort', cancel, { once: true });
      waiting.set(page, () => {
        waiting.delete(page);
        signal.removeEventListener('abort', cancel);
        active++;
        fetchJson<PullRequestFilesPayload>(
          `${url}/files?page=${page}&base=${base}&head=${head}`,
          'Failed to load changed files',
          signal,
        )
          .then(resolve, reject)
          .finally(() => {
            active--;
            drain();
          });
      });
      drain();
    });
  }

  function prioritize(index: number) {
    const page = Math.floor(index / PR_FILES_PER_PAGE) + 1;
    if (target === page) {
      return;
    }
    target = page;
    drain();
  }

  return { load, prioritize };
}

type FilePage = { files: PullRequestFile[]; patches: Map<string, string> };

function combineFilePages(results: UseQueryResult<FilePage>[]) {
  return results.map(({ data, isError, refetch }) => ({
    data,
    retry: !data && isError ? refetch : undefined,
  }));
}

export function usePullRequestFiles(
  ref: PullRequestRef,
  summary?: PullRequestSummary,
) {
  const url = pullApiBase(ref);
  const client = useQueryClient();
  const base = summary?.base.sha ?? '';
  const head = summary?.head.sha ?? '';
  const count = Math.min(
    summary?.stats.changedFiles ?? 0,
    MAX_GITHUB_FILE_PAGES * PR_FILES_PER_PAGE,
  );
  const pageCount = Math.ceil(count / PR_FILES_PER_PAGE);
  const { owner, repo, number } = ref;
  const { loader, order, queries } = useMemo(() => {
    const loader = createFileLoader(url, base, head);
    const refresh = () => {
      void client.invalidateQueries(
        { queryKey: keys.pull(owner, repo, number, 'summary') },
        { cancelRefetch: false },
      );
      void client.invalidateQueries(
        { queryKey: keys.pull(owner, repo, number, 'activity') },
        { cancelRefetch: false },
      );
    };
    // Start both ends immediately, then work forward from the first page.
    const order = Array.from({ length: pageCount }, (_, index) => index + 1);
    if (pageCount > 2) {
      order.pop();
      order.splice(1, 0, pageCount);
    }
    const queries = order.map(page => ({
      queryKey: keys.pull(
        owner,
        repo,
        number,
        'files',
        base,
        head,
        String(page),
      ),
      queryFn: async ({ signal }: { signal: AbortSignal }) => {
        const data = await loader.load(page, signal).catch(error => {
          if (error?.status === 409 && !signal.aborted) {
            refresh();
          }
          throw error;
        });
        const expected = Math.min(
          PR_FILES_PER_PAGE,
          count - (page - 1) * PR_FILES_PER_PAGE,
        );
        if (data.files.length !== expected) {
          refresh();
          throw new Error('The pull request changed during loading.');
        }
        // Keep arbitrary filenames out of React Query's plain-object structural sharing.
        return {
          files: data.files,
          patches: new Map(Object.entries(data.patches)),
        };
      },
      staleTime: Infinity,
      gcTime: 2 * 60_000,
    }));
    return { loader, order, queries };
  }, [owner, repo, number, base, head, count, pageCount, url, client]);

  const pages = useQueries({ queries, combine: combineFilePages });
  return useMemo(() => {
    const indexByPath = new Map<string, number>();
    const slots = Array<PullRequestFile | null>(count).fill(null);
    const patches: Record<string, string> = Object.create(null);
    const failed = new Map<number, () => void>();
    let loading = false;
    for (const [i, { data, retry }] of pages.entries()) {
      const page = order[i];
      if (retry) {
        failed.set(page, () => void retry());
      } else if (!data) {
        loading = true;
      } else {
        const start = (page - 1) * PR_FILES_PER_PAGE;
        data.files.forEach((file, offset) => {
          slots[start + offset] = file;
          indexByPath.set(file.path, start + offset);
        });
        for (const [path, patch] of data.patches) {
          patches[path] = patch;
        }
      }
    }
    const files = slots.filter(file => file !== null);
    return {
      slots,
      files,
      indexByPath,
      patches,
      failed,
      loading,
      prioritize: loader.prioritize,
    };
  }, [count, loader, pages, order]);
}

export type ReviewFiles = ReturnType<typeof usePullRequestFiles>;

/** Lazily loads one file's full content at `headSha` only when the user asks to expand context on that file. */
export function usePullRequestFileContent(
  ref: PullRequestRef,
  headSha: string,
  path: string,
) {
  return useQuery({
    queryKey: keys.pull(
      ref.owner,
      ref.repo,
      ref.number,
      'content',
      headSha,
      path,
    ),
    queryFn: ({ signal }) =>
      fetchJson<{ content: string | null }>(
        `${pullApiBase(ref)}/files?path=${encodeURIComponent(path)}&sha=${encodeURIComponent(headSha)}`,
        'Failed to load file context',
        signal,
      ).then(data => data.content),
    enabled: false,
    staleTime: Infinity,
    retry: false,
  });
}

export function usePullRequestMutations(ref: PullRequestRef) {
  const client = useQueryClient();
  const base = pullApiBase(ref);
  const summaryKey = keys.pull(ref.owner, ref.repo, ref.number, 'summary');
  const activityKey = keys.pull(ref.owner, ref.repo, ref.number, 'activity');
  const invalidateActivity = () =>
    client.invalidateQueries({ queryKey: activityKey });
  const invalidateDetails = () =>
    Promise.all([
      client.invalidateQueries({ queryKey: summaryKey }),
      client.invalidateQueries({ queryKey: activityKey }),
    ]);

  const invalidatePull = () => {
    void invalidateDetails();
    void client.invalidateQueries({ queryKey: ['github', 'pulls'] });
  };
  const refreshOnConflict = (error: Error) => {
    if ('status' in error && error.status === 409) {
      void invalidateDetails();
    }
  };

  const setViewed = useMutation({
    mutationFn: async ({
      paths,
      viewed,
    }: {
      paths: string[];
      viewed: boolean;
    }) => {
      for (let i = 0; i < paths.length; i += VIEWED_PATH_LIMIT) {
        const chunk = paths.slice(i, i + VIEWED_PATH_LIMIT);
        await sendJson(
          `${base}/viewed`,
          'PATCH',
          { paths: chunk, viewed },
          'Failed to update viewed state',
        );
      }
    },
    onMutate: async ({ paths, viewed }) => {
      await client.cancelQueries({ queryKey: activityKey });
      const previous = client.getQueryData<PullRequestActivity>(activityKey);
      client.setQueryData<PullRequestActivity>(activityKey, current => {
        if (!current) {
          return current;
        }
        const set = new Set(current.viewedFiles);
        for (const p of paths) {
          if (viewed) {
            set.add(p);
          } else {
            set.delete(p);
          }
        }
        return { ...current, viewedFiles: [...set] };
      });
      return { previous };
    },
    onError: (_error, _vars, ctx) => {
      const previous = ctx?.previous;
      if (previous) {
        client.setQueryData<PullRequestActivity>(
          activityKey,
          current =>
            current && { ...current, viewedFiles: previous.viewedFiles },
        );
      }
    },
    onSettled: (_data, error) => {
      // A failed batch can be partly applied. Reconcile it before another write,
      // but let successful clicks continue while the activity refresh runs.
      const refresh = invalidateActivity();
      if (error) {
        return refresh;
      }
    },
  });

  const addConversationComment = useMutation({
    mutationFn: (body: string) =>
      sendJson(
        `${base}/comments`,
        'POST',
        { kind: 'conversation', body },
        'Failed to post comment',
      ),
    onSuccess: () => {
      toast.success('Comment posted');
      void invalidateDetails();
    },
  });

  const createInlineComment = useMutation({
    mutationFn: (payload: InlineCommentInput) =>
      sendJson(
        `${base}/comments`,
        'POST',
        { kind: 'inline', ...payload },
        'Failed to post review comment',
      ),
    onError: refreshOnConflict,
    onSuccess: (_data, vars) => {
      toast.success(
        vars.pending ? 'Added to pending review' : 'Comment posted',
      );
      if (vars.pending) {
        void invalidateActivity();
      } else {
        void invalidateDetails();
      }
    },
  });

  const replyToComment = useMutation({
    mutationFn: (payload: { commentId: string; body: string }) =>
      sendJson(
        `${base}/comments`,
        'POST',
        { kind: 'reply', ...payload },
        'Failed to post reply',
      ),
    onSuccess: () => void invalidateDetails(),
  });

  const resolveThread = useMutation({
    mutationFn: (payload: { threadId: string; resolved: boolean }) =>
      sendJson(`${base}/threads`, 'PATCH', payload, 'Failed to update thread'),
    onMutate: async ({ threadId, resolved }) => {
      await client.cancelQueries({ queryKey: activityKey });
      const previous = client.getQueryData<PullRequestActivity>(activityKey);
      client.setQueryData<PullRequestActivity>(activityKey, current =>
        current
          ? {
              ...current,
              threads: current.threads.map(t =>
                t.id === threadId ? { ...t, isResolved: resolved } : t,
              ),
            }
          : current,
      );
      return { previous };
    },
    onError: (_error, _vars, ctx) => {
      if (ctx?.previous) {
        client.setQueryData(activityKey, ctx.previous);
      }
    },
    onSettled: () => void invalidateActivity(),
  });

  const submitReview = useMutation({
    mutationFn: (payload: {
      event: ReviewEvent;
      body: string | null;
      commitSha: string;
    }) =>
      sendJson(`${base}/review`, 'POST', payload, 'Failed to submit review'),
    onError: refreshOnConflict,
    onSuccess: (_data, vars) => {
      const label =
        vars.event === 'APPROVE'
          ? 'Approved pull request'
          : vars.event === 'REQUEST_CHANGES'
            ? 'Requested changes'
            : 'Review comment submitted';
      toast.success(label);
      invalidatePull();
    },
  });

  const discardReview = useMutation({
    mutationFn: () =>
      sendJson(
        `${base}/review`,
        'DELETE',
        undefined,
        'Failed to discard review',
      ),
    onSuccess: () => {
      toast.success('Pending review discarded');
      void invalidateActivity();
    },
  });

  const updatePull = useMutation({
    mutationFn: (patch: { title?: string; body?: string; draft?: boolean }) =>
      sendJson(base, 'PATCH', patch, 'Failed to update pull request'),
    onSuccess: (_data, vars) => {
      if (vars.draft === false) {
        toast.success('Marked ready for review');
      } else if (vars.draft === true) {
        toast.success('Converted to draft');
      } else {
        toast.success('Pull request updated');
      }
      invalidatePull();
    },
  });

  const mergePull = useMutation({
    mutationFn: (input: { method: MergeMethod; sha: string }) =>
      sendJson(`${base}/merge`, 'POST', input, 'Failed to merge pull request'),
    onError: refreshOnConflict,
    onSuccess: () => {
      toast.success(`Merged #${ref.number}`);
      invalidatePull();
    },
  });

  return {
    setViewed,
    addConversationComment,
    createInlineComment,
    replyToComment,
    resolveThread,
    submitReview,
    discardReview,
    updatePull,
    mergePull,
  };
}

/** Creates an Origin coding session checked out on this PR's repo & branch and hands it a starting prompt. */
export function useOpenPullRequestInSession() {
  const router = useRouter();
  const client = useQueryClient();
  const { mutate, isPending } = useCreateAgentSession();

  const open = useCallback(
    (pr: PullRequestSummary, prompt?: string) => {
      const fullName = pr.head.repoFullName;
      if (!fullName) {
        toast.error(
          'The source repository for this pull request is unavailable.',
        );
        return;
      }
      const task =
        prompt?.trim() ||
        'Review the changes, inspect open review feedback and failing checks, and wait for my instructions.';
      mutate(
        {
          machine: DEFAULT_MACHINE,
          repository: { fullName, branch: pr.head.ref },
          prompt: `${task}\n\nPR #${pr.number} ("${pr.title}", ${pr.githubUrl}) from ${fullName}:${pr.head.ref} targets ${pr.repository.fullName}:${pr.base.ref}. Use the GitHub PR diff or compare against the merge base with ${pr.base.sha}.`,
        },
        {
          onSuccess: session => {
            // Review and sessions share a mounted sidebar. Home gets a fresh one on navigation.
            void client.invalidateQueries({ queryKey: keys.agentSessions() });
            router.push(`/sessions/${session.id}`);
          },
        },
      );
    },
    [client, mutate, router],
  );

  return { open, isPending };
}
