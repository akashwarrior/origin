'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useChat } from '@ai-sdk/react';
import { useQueryClient } from '@tanstack/react-query';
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
import type {
  ChatRun,
  ChatThread,
  FailedChatRun,
  ProjectChatMessage,
  ProjectChatSnapshot,
} from '@/lib/project-chat/protocol';
import {
  agentSessionQuery,
  agentSessionsQuery,
  fetchJson,
  keys,
  refreshAfterTools,
  refreshAgentSession,
  sendJson,
} from '@/lib/queries';
import { randomUuid } from '@/lib/utils';

/**
 * A conversation in a session, live: the session's chat, a side chat or a subagent's thread. It
 * loads the thread, follows its running turn (rejoining after a reload), and sends, stops, retries
 * and answers the agent's questions. Every chat view is built on this.
 */

type Receipt = {
  id: string;
  accepted: boolean;
  error?: Error;
  onAccepted?: () => void;
};

/** True when the latest reply ends on a questionnaire the person answered: the one request the chat sends by itself. */
function answeredUserInput(messages: UIMessage[]) {
  const parts = messages.at(-1)?.parts ?? [];
  const lastStep = parts.slice(
    parts.findLastIndex(part => part.type === 'step-start') + 1,
  );
  return (
    lastStep.some(part => part.type === 'tool-requestUserInput') &&
    lastAssistantMessageIsCompleteWithToolCalls({ messages })
  );
}

/** The transport reports a rejected request with its raw response body as the message. */
function chatError(error: Error) {
  try {
    const body = JSON.parse(error.message) as {
      error?: unknown;
      runId?: unknown;
    };
    if (
      APICallError.isInstance(error) &&
      error.statusCode === 409 &&
      typeof body.runId === 'string'
    ) {
      return { alreadyAccepted: true, message: error.message };
    }
    if (typeof body.error === 'string') {
      return { message: body.error };
    }
  } catch {
    // Not a JSON body.
  }
  return { message: error.message || 'Chat request failed' };
}

/** Sends only the newest message (the server holds the conversation) and tracks which request was accepted. */
function connect(url: string, streamUrl: string) {
  let receipt: Receipt | undefined;
  let stopped = false;
  const transport = new DefaultChatTransport<ProjectChatMessage>({
    api: url,
    prepareReconnectToStreamRequest: () => ({ api: streamUrl }),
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
          : { requestId, submission: { message: messages.at(-1) } },
      };
    },
  });
  return {
    transport,
    receipt: () => receipt,
    begin(request: Receipt) {
      receipt = request;
    },
    /** A stopped run is not continued by the chat itself; the person's next request clears this. */
    continues: () => !stopped,
    setStopped: (value: boolean) => void (stopped = value),
    accept(requestId: string | undefined) {
      if (receipt && receipt.id === requestId) {
        receipt.accepted = true;
        receipt.onAccepted?.();
      }
    },
  };
}

export function useThreadChat({
  projectId,
  threadId,
  initialMessages,
  latestRuns,
  onFinished,
}: {
  projectId: string;
  /** The session's chat when left out. */
  threadId?: string;
  /** Messages the page already has; otherwise they load with the thread. */
  initialMessages?: ProjectChatMessage[];
  /** The thread's latest run as the session last reported it: a newer one means a turn started elsewhere. */
  latestRuns?: Record<string, string>;
  /** After a turn completes normally. */
  onFinished?: () => void;
}) {
  const client = useQueryClient();
  const base = `/api/projects/${projectId}/chat`;
  const query = threadId ? `?thread=${threadId}` : '';
  const connection = useMemo(
    () => connect(`${base}${query}`, `${base}/stream${query}`),
    [base, query],
  );
  const [snapshot, setSnapshot] = useState<{
    run: ChatRun | null;
    failedRuns: FailedChatRun[];
    thread: ChatThread | null;
  }>({
    run: null,
    failedRuns: [],
    thread: null,
  });
  const knownThreadId = threadId ?? snapshot.thread?.id;
  const latestRunId = knownThreadId ? latestRuns?.[knownThreadId] : undefined;
  const [loadError, setLoadError] = useState(false);
  const [loaded, setLoaded] = useState(initialMessages !== undefined);
  const loadedRef = useRef(loaded);
  const confirmed = useRef(initialMessages ?? []);
  const [settling, setSettling] = useState(false);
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

  const chat = useChat<ProjectChatMessage>({
    id: threadId ?? projectId,
    messages: initialMessages,
    transport: connection.transport,
    resume: initialMessages?.length !== 0,
    sendAutomaticallyWhen: ({ messages }) =>
      connection.continues() && answeredUserInput(messages),
    onData(part) {
      if (part.type !== 'data-run') {
        return;
      }
      activeRunId.current = part.data.id;
      connection.accept(part.data.requestId);
      if (!threadId) {
        acceptFirstPrompt(projectId, part.data.requestId);
      }
      if (pendingStop.current === part.data.requestId) {
        pendingStop.current = null;
        void requestStop(part.data.id);
      }
    },
    onError(error) {
      const receipt = connection.receipt();
      const failure = chatError(error);
      if (receipt && !receipt.accepted) {
        if (failure.alreadyAccepted) {
          connection.accept(receipt.id);
          if (!threadId) {
            acceptFirstPrompt(projectId, receipt.id);
          }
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

  // A turn has started: the session list shows it working (and polls until it isn't).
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

  // Refresh relevant workspace caches as tool calls complete on the live SSE stream (no blind polling).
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

  /** The thread as the server has it; later answers win over earlier ones that arrive late. */
  const reconcile = useCallback(
    async (signal?: AbortSignal) => {
      const sequence = ++order.current.requested;
      const receipt = connection.receipt();
      const previous = confirmed.current;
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
      const read = (signal?: AbortSignal) =>
        fetchJson<ProjectChatSnapshot>(url, 'Failed to check the chat', signal);
      // Share the opening read across remounts. A turn finishing always needs a fresh snapshot.
      const result = await (
        signal && !order.current.applied
          ? client.query({
              queryKey: ['chat', url],
              queryFn: () => read(),
              gcTime: 0,
              retry: false,
            })
          : read(signal)
      ).catch(() => null);
      if (
        signal?.aborted ||
        sequence < order.current.applied ||
        receipt !== connection.receipt()
      ) {
        return null;
      }
      if (!result) {
        if (!loadedRef.current) {
          setLoadError(true);
        }
        return null;
      }
      const firstSnapshot = order.current.applied === 0;
      order.current.applied = sequence;
      connection.accept(result.run?.requestId);
      if (!threadId && result.run) {
        acceptFirstPrompt(projectId, result.run.requestId);
      }
      activeRunId.current =
        result.run?.status === 'RUNNING' ? result.run.id : null;
      if (result.run && pendingStop.current === result.run.requestId) {
        pendingStop.current = null;
        if (result.run.status === 'RUNNING') {
          void requestStop(result.run.id);
        }
      }
      setSnapshot({
        run: result.run,
        failedRuns: result.failedRuns,
        thread: result.thread,
      });
      // A running turn's messages come from its stream; take the stored ones otherwise (and on the first load).
      if (result.run?.status !== 'RUNNING' || !loadedRef.current) {
        confirmed.current = result.after
          ? previous.concat(result.messages)
          : result.messages;
        setMessages(confirmed.current);
        loadedRef.current = true;
        setLoaded(true);
        // Opening an unchanged chat already has fresh session data from the page.
        const session = client.getQueryData(
          agentSessionQuery(projectId).queryKey,
        );
        const unchanged =
          firstSnapshot &&
          result.after &&
          !result.messages.length &&
          session &&
          session.latestRuns[result.thread.id] === result.run?.id &&
          session.status !== 'RUNNING' &&
          session.status !== 'QUEUED';
        if (
          result.run?.status !== 'RUNNING' &&
          (receipt || (!unchanged && (result.run || previous.length)))
        ) {
          void refreshAgentSession(client, projectId);
        }
      }
      return result.run;
    },
    [
      base,
      client,
      connection,
      projectId,
      query,
      requestStop,
      setMessages,
      threadId,
    ],
  );

  useEffect(() => {
    const controller = new AbortController();
    void reconcile(controller.signal);
    return () => controller.abort();
    // Once per thread: later checks happen when a turn ends or while one runs without a stream.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [base, query]);

  // A turn running without a stream here (started elsewhere, or before a reload): check, and join it.
  const running = snapshot.run?.status === 'RUNNING';
  useEffect(() => {
    if (streaming || (!settling && !running)) {
      return;
    }
    const controller = new AbortController();
    let timer = 0;
    const check = async () => {
      const current = await reconcile(controller.signal);
      if (controller.signal.aborted) {
        return;
      }
      setSettling(false);
      if (current?.status === 'RUNNING') {
        await resumeStream();
      }
      if (!controller.signal.aborted) {
        timer = window.setTimeout(check, 2_000);
      }
    };
    timer = window.setTimeout(check, 2_000);
    return () => {
      controller.abort();
      window.clearTimeout(timer);
    };
  }, [reconcile, resumeStream, running, settling, streaming]);

  // Re-sync immediately when a mobile tab wakes from sleep.
  useEffect(() => {
    const onVisible = () => {
      if (document.visibilityState !== 'visible' || streaming) {
        return;
      }
      void reconcile().then(current => {
        if (current?.status === 'RUNNING') {
          return resumeStream();
        }
      });
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => document.removeEventListener('visibilitychange', onVisible);
  }, [reconcile, resumeStream, streaming]);

  // A turn this chat didn't start (a report woke the agent, a subagent took up a follow-up): show it, and join it.
  useEffect(() => {
    if (!latestRunId || streaming || latestRunId === snapshot.run?.id) {
      return;
    }
    const controller = new AbortController();
    void reconcile(controller.signal).then(current => {
      if (!controller.signal.aborted && current?.status === 'RUNNING') {
        return resumeStream();
      }
    });
    return () => controller.abort();
  }, [latestRunId, reconcile, resumeStream, snapshot.run?.id, streaming]);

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
      text: string,
      files: ChatFilePart[] = [],
      replyTo?: ReplyTo,
      requestId = randomUuid(),
    ) => {
      if (busy || sending.current || activeRunId.current) {
        throw new Error('Wait for the current run to finish.');
      }
      sending.current = true;
      const receipt: Receipt = { id: requestId, accepted: false };
      connection.begin(receipt);
      // The composer and inspector can clear as soon as the server acknowledges this request.
      const accepted = new Promise<void>(resolve => {
        receipt.onAccepted = resolve;
      });
      const finished = sendMessage(
        {
          text,
          files,
          metadata: { createdAt: Date.now(), ...(replyTo && { replyTo }) },
        },
        { body: { requestId } },
      ).finally(() => {
        sending.current = false;
      });
      await Promise.race([accepted, finished]);
      if (!receipt.accepted) {
        throw (
          receipt.error ?? new Error('Could not confirm your message was sent')
        );
      }
    },
    [busy, sendMessage, connection],
  );

  const retry = useCallback(async () => {
    if (snapshot.run?.canRetry) {
      await chat.sendMessage(undefined, {
        body: { retryRunId: snapshot.run.id },
      });
    }
  }, [chat, snapshot.run]);

  // Stable, so streaming a reply doesn't re-render every earlier message.
  const { addToolOutput } = chat;
  const answer = useCallback(
    (toolCallId: string, output: UserInputResponse) => {
      connection.setStopped(false);
      return addToolOutput({ tool: 'requestUserInput', toolCallId, output });
    },
    [addToolOutput, connection],
  );

  return {
    messages: chat.messages,
    status: chat.status,
    loaded,
    loadError,
    retryLoad() {
      setLoadError(false);
      void reconcile();
    },
    streaming,
    settling,
    busy,
    run: snapshot.run,
    failedRuns: snapshot.failedRuns,
    thread: snapshot.thread,
    send,
    stop,
    retry,
    answer,
  };
}
