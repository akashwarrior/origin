'use client';

import {
  useCallback,
  useEffect,
  useEffectEvent,
  useMemo,
  useRef,
  useState,
} from 'react';
import { useChat } from '@ai-sdk/react';
import {
  type InfiniteData,
  useInfiniteQuery,
  useQueryClient,
} from '@tanstack/react-query';
import {
  APICallError,
  DefaultChatTransport,
  lastAssistantMessageIsCompleteWithToolCalls,
  type UIMessage,
} from 'ai';
import { toast } from 'sonner';

import { acceptFirstPrompt } from '@/lib/sessions/first-prompt';
import type { ReplyTo } from '@/ai/message/metadata';
import type { UserInputResponse } from '@/ai/tools/request-user-input';
import type { ChatFilePart } from '@/lib/assets';
import { chatSubmission } from '@/lib/project-chat/message';
import type {
  ChatPage,
  ChatRun,
  ChatThread,
  FailedChatRun,
  ProjectChatMessage,
  ProjectChatSnapshot,
} from '@/lib/project-chat/protocol';
import {
  agentSessionsQuery,
  fetchJson,
  keys,
  refreshAfterTools,
  refreshAgentSession,
  sendJson,
} from '@/lib/queries';
import { randomUuid } from '@/lib/utils';

interface Receipt {
  id: string;
  accepted: boolean;
  error?: Error;
  onAccepted?: () => void;
}

function answeredUserInput(messages: UIMessage[]) {
  const parts = messages.at(-1)?.parts ?? [];
  return (
    parts.findLastIndex(part => part.type === 'tool-requestUserInput') >
      parts.findLastIndex(part => part.type === 'step-start') &&
    lastAssistantMessageIsCompleteWithToolCalls({ messages })
  );
}

function chatError(error: Error) {
  const message = error.message || 'Chat request failed';
  if (!APICallError.isInstance(error) || !error.responseBody) {
    return { message };
  }
  try {
    const body: { error?: unknown; runId?: unknown } = JSON.parse(
      error.responseBody,
    );
    return {
      alreadyAccepted:
        error.statusCode === 409 && typeof body?.runId === 'string',
      message: typeof body?.error === 'string' ? body.error : message,
    };
  } catch {
    return { message };
  }
}

function selectHistory({ pages }: InfiniteData<ChatPage>) {
  const oldestFirst = pages.toReversed();
  return {
    messages: oldestFirst.flatMap(page => page.messages),
    failedRuns: oldestFirst.flatMap(page => page.failedRuns),
  };
}

function createConnection(projectId: string, threadId?: string) {
  const base = `/api/projects/${projectId}/chat`;
  const query = threadId ? `?thread=${threadId}` : '';
  let receipt: Receipt | undefined;
  let stopped = false;
  const transport = new DefaultChatTransport<ProjectChatMessage>({
    api: `${base}${query}`,
    prepareReconnectToStreamRequest: () => ({ api: `${base}/stream${query}` }),
    prepareSendMessagesRequest: ({ messages, body }) => {
      const requestId =
        typeof body?.requestId === 'string' ? body.requestId : randomUuid();
      if (receipt?.id !== requestId) {
        receipt = { id: requestId, accepted: false };
      }
      stopped = false;
      return {
        body: body?.retryRunId
          ? { requestId, retryRunId: body.retryRunId }
          : {
              requestId,
              submission: chatSubmission(body?.messages ?? messages.slice(-1)),
            },
      };
    },
  });
  return {
    base,
    query,
    transport,
    receipt: () => receipt,
    begin(request: Receipt) {
      receipt = request;
    },
    continues: () => !stopped,
    setStopped(value: boolean) {
      stopped = value;
    },
    accept(requestId: string) {
      if (receipt?.id === requestId && !receipt.accepted) {
        receipt.accepted = true;
        receipt.onAccepted?.();
      }
      if (!threadId) {
        acceptFirstPrompt(projectId, requestId);
      }
    },
  };
}

interface ThreadState {
  run: ChatRun | null;
  failedRuns: FailedChatRun[];
  before: string | null;
  thread: ChatThread | null;
}

function mergeFailures(previous: FailedChatRun[], incoming: FailedChatRun[]) {
  if (!incoming.length) {
    return previous;
  }
  const attempts = new Map(previous.map(run => [run.id, run]));
  for (const run of incoming) {
    attempts.set(run.id, run);
  }
  return [...attempts.values()];
}

export function useThreadChat({
  projectId,
  threadId,
  initialSnapshot,
  latestRuns,
  onFinished,
}: {
  projectId: string;
  threadId?: string;
  /** Only the main chat streams with its page. */
  initialSnapshot?: Promise<ProjectChatSnapshot>;
  latestRuns: Record<string, string>;
  onFinished?: () => void;
}) {
  const client = useQueryClient();
  const connection = useMemo(
    () => createConnection(projectId, threadId),
    [projectId, threadId],
  );
  const { base, query } = connection;
  const [snapshot, setSnapshot] = useState<ThreadState>({
    run: null,
    failedRuns: [],
    before: null,
    thread: null,
  });
  const knownThreadId = threadId ?? snapshot.thread?.id;
  const latestRunId = knownThreadId ? latestRuns[knownThreadId] : undefined;
  const [loadError, setLoadError] = useState(false);
  const loaded = snapshot.thread !== null;
  const confirmed = useRef<Pick<
    ProjectChatSnapshot,
    'messages' | 'run'
  > | null>(null);
  const [settling, setSettling] = useState(false);
  const [startupLabel, setStartupLabel] = useState<string | null>(null);
  const activeRunId = useRef<string | null>(null);
  const pendingStop = useRef<string | null>(null);
  const order = useRef({ requested: 0, applied: 0 });

  const requestStop = useCallback(
    (runId: string) =>
      sendJson(
        `${base}/stop${query}`,
        'POST',
        { runId },
        'Failed to stop run',
      ).catch((error: Error & { status?: number }) => {
        // 409: it had already ended.
        if (error.status !== 409) {
          toast.error(error.message);
        }
      }),
    [base, query],
  );

  const pendingRevoke = useRef<string | null>(null);
  const revoke = useCallback(
    (runId: string) => {
      void sendJson(
        base,
        'PATCH',
        { runId },
        'Could not revoke publishing.',
      ).catch(() => {
        toast.error(
          'Could not confirm cancellation of publishing. Requesting a stop.',
        );
        void requestStop(runId);
      });
    },
    [base, requestStop],
  );

  const recordRun = useCallback(
    (run: Pick<ChatRun, 'id' | 'requestId'> | null, running: boolean) => {
      activeRunId.current = running && run ? run.id : null;
      if (!run) {
        return;
      }
      connection.accept(run.requestId);
      if (pendingRevoke.current === run.requestId) {
        pendingRevoke.current = null;
        if (running) {
          revoke(run.id);
        }
      }
      // Stop may be pressed before the stream supplies a run ID.
      if (pendingStop.current === run.requestId) {
        pendingStop.current = null;
        if (running) {
          void requestStop(run.id);
        }
      }
    },
    [connection, requestStop, revoke],
  );

  const chat = useChat<ProjectChatMessage>({
    id: threadId ?? projectId,
    transport: connection.transport,
    sendAutomaticallyWhen: ({ messages }) =>
      connection.continues() && answeredUserInput(messages),
    onData(part) {
      if (part.type === 'data-startup') {
        setStartupLabel(part.data);
      } else if (part.type === 'data-run') {
        recordRun(part.data, true);
      }
    },
    onError(error) {
      const receipt = connection.receipt();
      const failure = chatError(error);
      if (receipt && !receipt.accepted) {
        if (failure.alreadyAccepted) {
          connection.accept(receipt.id);
          return;
        }
        // Busy conflicts are transient. A rejected first prompt must not replay on each reload.
        if (
          !threadId &&
          APICallError.isInstance(error) &&
          (error.statusCode === 400 || error.statusCode === 429)
        ) {
          acceptFirstPrompt(projectId, receipt.id);
        }
        receipt.error = new Error(failure.message, { cause: error });
        if (receipt.onAccepted) {
          return;
        }
      }
      toast.error(failure.message);
    },
    onFinish({ isAbort, isDisconnect, isError, finishReason }) {
      setStartupLabel(null);
      if (
        !isAbort &&
        !isDisconnect &&
        !isError &&
        (finishReason === 'stop' || finishReason === 'tool-calls')
      ) {
        onFinished?.();
      }
      activeRunId.current = null;
      setSettling(true);
      void reconcile().finally(() => setSettling(false));
    },
  });
  const { setMessages, resumeStream } = chat;
  const streaming = chat.status === 'streaming' || chat.status === 'submitted';

  useEffect(() => {
    if (chat.status !== 'streaming') {
      return;
    }
    const list = client.getQueryData(agentSessionsQuery().queryKey);
    const working = list?.pages.some(page =>
      page.sessions.some(
        row => row.id === projectId && row.status === 'RUNNING',
      ),
    );
    if (!working) {
      void client.invalidateQueries({ queryKey: keys.agentSessions() });
    }
  }, [chat.status, client, projectId]);

  const seenToolResults = useRef(new Set<string>());
  useEffect(() => {
    if (!streaming) {
      return;
    }
    const last = chat.messages.at(-1);
    if (!last || last.role !== 'assistant') {
      return;
    }
    refreshAfterTools(client, projectId, last.parts, seenToolResults.current);
  }, [chat.messages, client, projectId, streaming]);

  // A late read must never overwrite a newer snapshot or an optimistic send.
  const reconcile = useCallback(
    async (signal?: AbortSignal, opening?: Promise<ProjectChatSnapshot>) => {
      const sequence = ++order.current.requested;
      const receipt = connection.receipt();
      const lastSnapshot = confirmed.current;
      const previous = lastSnapshot?.messages ?? [];
      // Undo the SDK's optimistic message or answer even if the refresh fails.
      if (receipt?.error && !receipt.accepted) {
        setMessages(previous);
      }
      const last = previous.at(-1);
      const params = new URLSearchParams(query);
      if (last?.metadata?.updatedAt) {
        params.set('after', last.id);
        params.set('updatedAt', String(last.metadata.updatedAt));
      }
      const url = `${base}?${params}`;
      // Share the opening read across remounts. A finished turn needs a fresh snapshot.
      const read = (signal?: AbortSignal) =>
        fetchJson<ProjectChatSnapshot>(url, 'Failed to load the chat', signal);
      const request =
        opening ??
        (lastSnapshot
          ? read(signal)
          : client.query({
              queryKey: ['chat', url],
              queryFn: () => read(),
              gcTime: 0,
            }));
      // The opening snapshot can be a thenable streamed by React.
      const result = await Promise.resolve(request).catch(() => null);
      if (
        signal?.aborted ||
        sequence < order.current.applied ||
        receipt !== connection.receipt()
      ) {
        return null;
      }
      if (!result) {
        if (!lastSnapshot) {
          setLoadError(true);
        }
        return null;
      }
      order.current.applied = sequence;
      const { run, thread, failedRuns, before, messages } = result;
      const running = run?.status === 'RUNNING';
      recordRun(run, running);
      // A rewritten reply replaces the overlapping tail. Keep earlier messages and their cursor.
      const keep = result.after
        ? previous.length
        : Math.max(
            0,
            previous.findIndex(message => message.id === messages[0]?.id),
          );
      const live = lastSnapshot !== null && running;
      setSnapshot(current => ({
        run,
        thread,
        before: keep || live ? current.before : before,
        failedRuns:
          keep || live
            ? mergeFailures(current.failedRuns, failedRuns)
            : failedRuns,
      }));
      if (!live) {
        const next = keep ? previous.slice(0, keep).concat(messages) : messages;
        confirmed.current = { messages: next, run };
        setMessages(next);
        if (
          lastSnapshot &&
          (messages.length ||
            run?.id !== lastSnapshot.run?.id ||
            run?.status !== lastSnapshot.run?.status)
        ) {
          void refreshAgentSession(client, projectId);
        }
      }
      return run;
    },
    [base, client, connection, projectId, query, recordRun, setMessages],
  );

  useEffect(() => {
    const controller = new AbortController();
    void reconcile(controller.signal, initialSnapshot);
    return () => controller.abort();
  }, [initialSnapshot, reconcile]);

  // Only this effect joins a running turn, regardless of how we discovered it.
  const running = snapshot.run?.status === 'RUNNING';
  useEffect(() => {
    if (!running || streaming || settling) {
      return;
    }
    const controller = new AbortController();
    const { signal } = controller;
    let timer: number;
    async function join() {
      await resumeStream();
      // A stream can disappear between the snapshot and the reconnect request.
      if (!signal.aborted) {
        timer = window.setTimeout(check, 2_000);
      }
    }
    async function check() {
      const run = await reconcile(signal);
      if (!signal.aborted && run?.status === 'RUNNING') {
        void join();
      } else if (!signal.aborted && !run) {
        timer = window.setTimeout(check, 2_000);
      }
    }
    void join();
    return () => {
      controller.abort();
      window.clearTimeout(timer);
    };
  }, [reconcile, resumeStream, running, settling, streaming]);

  const checkForRun = useEffectEvent(
    (signal: AbortSignal, reportedRunId?: string) => {
      if (reportedRunId && reportedRunId === snapshot.run?.id) {
        return;
      }
      if (!streaming && !settling && !running) {
        void reconcile(signal);
      }
    },
  );

  // Check only when the reported ID changes. Session data can lag behind the stream.
  useEffect(() => {
    if (!loaded) {
      return;
    }
    const controller = new AbortController();
    if (latestRunId) {
      checkForRun(controller.signal, latestRunId);
    }
    function onVisible() {
      if (document.visibilityState === 'visible') {
        checkForRun(controller.signal);
      }
    }
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      controller.abort();
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [latestRunId, loaded]);

  const stop = useCallback(async () => {
    connection.setStopped(true);
    if (activeRunId.current) {
      return requestStop(activeRunId.current);
    }
    const receipt = connection.receipt();
    if (receipt && !receipt.accepted && !receipt.error) {
      pendingStop.current = receipt.id;
      return;
    }
    const current = await reconcile();
    if (current?.status === 'RUNNING') {
      await requestStop(current.id);
    }
  }, [connection, reconcile, requestStop]);

  const busy = streaming || settling || running;
  const sending = useRef(false);
  const { sendMessage } = chat;
  const send = useCallback(
    async (
      prompts: { text: string; files?: ChatFilePart[]; replyTo?: ReplyTo }[],
      requestId = randomUuid(),
    ) => {
      if (
        !confirmed.current ||
        busy ||
        sending.current ||
        activeRunId.current
      ) {
        throw new Error('Wait for the current run to finish.');
      }
      const messages = prompts.map<ProjectChatMessage>(
        ({ text, files = [], replyTo }) => ({
          id: randomUuid(),
          role: 'user',
          parts: [...files, { type: 'text', text }],
          metadata: { createdAt: Date.now(), replyTo },
        }),
      );
      const last = messages.at(-1);
      if (!last) {
        return;
      }
      sending.current = true;
      const accepted = Promise.withResolvers<void>();
      const receipt: Receipt = {
        id: requestId,
        accepted: false,
        onAccepted: accepted.resolve,
      };
      connection.begin(receipt);
      // The SDK appends the last message when it starts the stream.
      if (messages.length > 1) {
        setMessages(history => history.concat(messages.slice(0, -1)));
      }
      const finished = sendMessage(last, {
        body: { requestId, messages },
      }).finally(() => {
        sending.current = false;
      });
      await Promise.race([accepted.promise, finished]);
      if (!receipt.accepted) {
        throw (
          receipt.error ?? new Error('Could not confirm your message was sent')
        );
      }
    },
    [busy, connection, sendMessage, setMessages],
  );

  const retry = useCallback(async () => {
    if (snapshot.run?.canRetry) {
      await sendMessage(undefined, {
        body: { retryRunId: snapshot.run.id },
      });
    }
  }, [sendMessage, snapshot.run]);

  const { addToolOutput } = chat;
  const answer = useCallback(
    (toolCallId: string, output: UserInputResponse) => {
      connection.setStopped(false);
      return addToolOutput({ tool: 'requestUserInput', toolCallId, output });
    },
    [addToolOutput, connection],
  );

  // Keep scrollback separate from the SDK's live turn so streaming cannot overwrite older pages.
  const history = useInfiniteQuery({
    queryKey: ['chat-history', projectId, knownThreadId, snapshot.before],
    enabled: false,
    gcTime: 0,
    retry: false,
    initialPageParam: snapshot.before ?? '',
    getNextPageParam: (page: ChatPage) => page.before,
    select: selectHistory,
    queryFn: ({ pageParam, signal }) => {
      const params = new URLSearchParams(query);
      params.set('before', pageParam);
      return fetchJson<ChatPage>(
        `${base}?${params}`,
        'Could not load earlier messages',
        signal,
      );
    },
  });
  const { data: older, fetchNextPage } = history;
  const loadOlder = useCallback(() => {
    void fetchNextPage({ cancelRefetch: false });
  }, [fetchNextPage]);
  const messages = useMemo(
    () => (older ? older.messages.concat(chat.messages) : chat.messages),
    [older, chat.messages],
  );
  const failedRuns = useMemo(
    () =>
      older
        ? older.failedRuns.concat(snapshot.failedRuns)
        : snapshot.failedRuns,
    [older, snapshot.failedRuns],
  );

  return {
    messages,
    loadOlder: (older ? history.hasNextPage : snapshot.before)
      ? loadOlder
      : undefined,
    loadingOlder: history.isFetching,
    olderError: history.isError,
    status: chat.status,
    loaded,
    loadError,
    retryLoad() {
      setLoadError(false);
      void reconcile();
    },
    streaming,
    startupLabel,
    settling,
    busy,
    run: snapshot.run,
    failedRuns,
    thread: snapshot.thread,
    send,
    stop,
    revokePublishing() {
      const current =
        activeRunId.current ?? (running ? snapshot.run?.id : null);
      if (current) {
        revoke(current);
      } else {
        pendingRevoke.current = connection.receipt()?.id ?? null;
      }
    },
    retry,
    answer,
  };
}
