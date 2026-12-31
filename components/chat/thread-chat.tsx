'use client';

import {
  use,
  useCallback,
  useEffect,
  useEffectEvent,
  useImperativeHandle,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from 'react';
import {
  ListChecksIcon,
  MessageCircleQuestionIcon,
  ReplyIcon,
  RotateCcwIcon,
  SquareIcon,
  TriangleAlertIcon,
  XIcon,
} from 'lucide-react';
import { useAtomValue } from 'jotai';
import { toast } from 'sonner';

import { chatPulls } from '@/lib/project-chat/activity';
import type { PublishedPullRequest } from '@/ai/message/data-part';
import type { ReplyTo } from '@/ai/message/metadata';
import { GitHubMark } from '@/components/common/github-mark';
import { Loading, Placeholder } from '@/components/common/states';
import { TooltipButton } from '@/components/common/tooltip-button';
import {
  isActive,
  SUBAGENT_STATUS_LABEL,
  SubagentChip,
  useSubagents,
} from '@/components/chat/subagents';
import { ChatMessages } from '@/components/chat/chat-messages';
import { ContextMeter } from '@/components/chat/context-meter';
import {
  PromptInputAddMenu,
  PromptInputDictation,
  PromptInputMeta,
  PromptInputMeter,
} from '@/components/prompt-input/prompt-controls';
import {
  PromptInput,
  PromptInputActions,
  PromptInputAttachments,
  PromptInputBody,
  PromptInputQueue,
  PromptInputSubmit,
  PromptInputTextarea,
  PromptInputTools,
  type PromptCommand,
  type PromptMessage,
} from '@/components/prompt-input/prompt-input';
import { Alert, AlertAction, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import {
  useAgentSession,
  useUpdateAgentSession,
  useUpdateAgentSettings,
} from '@/hooks/use-sessions';
import { useThreadChat } from '@/hooks/use-thread-chat';
import {
  MAX_CHAT_ATTACHMENTS,
  MAX_CHAT_ATTACHMENT_SIZE,
  type ChatFilePart,
} from '@/lib/assets';
import { BRAND } from '@/lib/brand';
import { preferencesAtom } from '@/lib/preferences';
import { getMessageText } from '@/lib/project-chat/message';
import {
  readFirstPrompt,
  type PendingMessage,
} from '@/lib/sessions/first-prompt';
import type {
  ChatThread,
  ProjectChatMessage,
} from '@/lib/project-chat/protocol';
import { uploadProjectAsset } from '@/lib/projects/uploads.client';
import { errorMessage } from '@/lib/utils';

function isFilePart(value: unknown): value is ChatFilePart {
  return (
    typeof value === 'object' &&
    value !== null &&
    (value as { type?: unknown }).type === 'file' &&
    typeof (value as { url?: unknown }).url === 'string' &&
    typeof (value as { mediaType?: unknown }).mediaType === 'string'
  );
}

function latestContextUsage(messages: ProjectChatMessage[]) {
  for (let index = messages.length - 1; index >= 0; index--) {
    if (messages[index].role !== 'assistant') {
      continue;
    }
    const part = messages[index].parts.findLast(
      part => part.type === 'data-context-usage',
    );
    if (part) {
      return part.data;
    }
  }
  return undefined;
}

export type ThreadChatHandle = {
  send: (text: string) => Promise<void>;
};

function playChime() {
  const context = new AudioContext();
  const start = context.currentTime;
  for (const [index, frequency] of [660, 880].entries()) {
    const oscillator = context.createOscillator();
    const gain = context.createGain();
    const at = start + index * 0.12;
    oscillator.type = 'sine';
    oscillator.frequency.value = frequency;
    gain.gain.setValueAtTime(0.0001, at);
    gain.gain.exponentialRampToValueAtTime(0.12, at + 0.02);
    gain.gain.exponentialRampToValueAtTime(0.0001, at + 0.4);
    oscillator.connect(gain).connect(context.destination);
    oscillator.start(at);
    oscillator.stop(at + 0.42);
  }
  window.setTimeout(() => void context.close(), 800);
}

/** Tells the user a generation finished: a chime, and a system notification while the tab is hidden. */
function useCompletionAlert() {
  const { completionSound, completionNotification } =
    useAtomValue(preferencesAtom);

  return useCallback(
    (title: string, body: string) => {
      if (completionSound) {
        try {
          playChime();
        } catch {
          // Audio can be blocked until the page has had a user gesture.
        }
      }
      if (
        completionNotification &&
        document.hidden &&
        'Notification' in window &&
        Notification.permission === 'granted'
      ) {
        new Notification(title, { body, icon: '/icon.svg' });
      }
    },
    [completionNotification, completionSound],
  );
}

/** `/plan task`: asks for a plan to approve before any change is made. */
const planCommand: PromptCommand = {
  name: 'plan',
  argument: 'task',
  description: 'Get a plan to approve before any change',
  icon: ListChecksIcon,
  expand: task =>
    `Before changing anything, write a plan for this and wait for my go-ahead:\n\n${task}`,
};

export function ThreadChat({
  projectId,
  threadId,
  initialMessages,
  readOnly = false,
  placeholder,
  empty,
  header,
  takePendingMessage,
  onSideQuestion,
  onPulls,
  onThread,
  chatRef,
}: {
  projectId: string;
  /** The session's chat when left out. */
  threadId?: string;
  initialMessages?: ProjectChatMessage[];
  /** A subagent's thread: watched, not written to. */
  readOnly?: boolean;
  placeholder?: (busy: boolean) => string;
  /** Shown while there are no messages. */
  empty?: ReactNode;
  /** Above the messages, e.g. where a side chat was opened from. */
  header?: (thread: ChatThread | null) => ReactNode;
  /** A message waiting to be sent as soon as the chat opens (a first prompt, a `/btw` question). */
  takePendingMessage?: () => PendingMessage | undefined;
  /** `/btw <question>` in the session's chat opens a side chat instead. */
  onSideQuestion?: (question: string, branchLabel?: string) => void;
  onThread?: (thread: ChatThread) => void;
  onPulls?: (pulls: PublishedPullRequest[]) => void;
  chatRef?: RefObject<ThreadChatHandle | null>;
}) {
  const main = !threadId;
  const alertCompletion = useCompletionAlert();
  const session = useAgentSession(projectId);
  const chat = useThreadChat({
    projectId,
    threadId,
    initialMessages,
    latestRuns: session.data?.latestRuns,
    onFinished: main
      ? () =>
          alertCompletion(
            'Run finished',
            'Open your workspace to see the result.',
          )
      : undefined,
  });
  const { messages, busy, streaming, settling, run, thread } = chat;
  useEffect(() => {
    if (!onPulls || streaming) {
      return;
    }
    onPulls(chatPulls(messages));
  }, [messages, streaming, onPulls]);
  useImperativeHandle(
    chatRef,
    () => ({
      send: async (text: string) => {
        const trimmed = text.trim();
        if (!trimmed) {
          return;
        }
        await chat.send(trimmed);
      },
    }),
    [chat],
  );

  // The message the next one replies to. It goes out with the message as it's submitted, so a queued
  // message keeps its own.
  const [replyTo, setReplyTo] = useState<ReplyTo | null>(null);
  const composer = useRef<HTMLDivElement>(null);
  const replyToMessage = useCallback((message: ProjectChatMessage) => {
    const text = getMessageText(message).trim();
    if (!text) {
      return;
    }
    setReplyTo({
      messageId: message.id,
      role: message.role === 'assistant' ? 'assistant' : 'user',
      text: text.length > 2_000 ? `${text.slice(0, 1_999)}…` : text,
    });
    composer.current?.querySelector('textarea')?.focus();
  }, []);
  const announce = useEffectEvent((next: ChatThread) => onThread?.(next));
  useEffect(() => {
    if (thread) {
      announce(thread);
    }
  }, [thread]);

  const commands: PromptCommand[] = [
    planCommand,
    ...(onSideQuestion
      ? [
          {
            name: 'btw',
            argument: 'question',
            description: 'Ask on the side, without interrupting',
            icon: MessageCircleQuestionIcon,
            run: (question: string) => {
              const latest = messages.at(-1);
              const label = latest
                ? getMessageText(latest).trim().split('\n')[0].slice(0, 200)
                : undefined;
              onSideQuestion(question, label || undefined);
            },
          },
        ]
      : []),
    ...(busy
      ? [
          {
            name: 'stop',
            description: 'Stop the current step',
            icon: SquareIcon,
            run: () => void chat.stop(),
          },
        ]
      : []),
  ];

  const send = async ({ text, files, replyTo }: PromptMessage) => {
    try {
      await chat.send(
        text,
        files.flatMap(file => (isFilePart(file.result) ? [file.result] : [])),
        replyTo,
      );
    } catch (error) {
      toast.error(errorMessage(error, 'Could not send your message'));
      throw error;
    }
  };

  // A message waiting for this chat goes out once it has opened. Scheduled, so React's development
  // double mount (which stops the chat) can't swallow it.
  const attempted = useRef(false);
  const sendPending = useEffectEvent(() => {
    if (attempted.current) {
      return;
    }
    attempted.current = true;
    const pending = takePendingMessage?.();
    if (!pending?.text && !pending?.files?.length) {
      return;
    }
    const attempt = async () => {
      try {
        await chat.send(
          pending.text,
          pending.files,
          undefined,
          pending.requestId,
        );
      } catch (error) {
        toast.error(errorMessage(error, 'Could not send your message'), {
          action: { label: 'Retry', onClick: () => void attempt() },
        });
      }
    };
    void attempt();
  });
  useEffect(() => {
    if (!chat.loaded || busy) {
      return;
    }
    const timer = window.setTimeout(sendPending, 0);
    return () => window.clearTimeout(timer);
  }, [chat.loaded, busy]);

  // A subagent's thread says what became of it once it is idle.
  const subagents = useSubagents();
  const summary = threadId ? subagents?.byThread.get(threadId) : undefined;
  const idleLabel =
    summary && !isActive(summary)
      ? SUBAGENT_STATUS_LABEL[summary.status]
      : summary
        ? 'Waiting'
        : undefined;

  if (!chat.loaded && chat.loadError) {
    return (
      <Placeholder description="Couldn’t load the conversation.">
        <Button variant="outline" onClick={chat.retryLoad}>
          Retry
        </Button>
      </Placeholder>
    );
  }
  if (!chat.loaded) {
    return <Loading description="Loading the conversation…" />;
  }

  return (
    <div className="flex size-full min-h-0 flex-col items-center">
      {header?.(thread)}
      {messages.length === 0 && empty ? (
        <div className="min-h-0 w-full flex-1">{empty}</div>
      ) : (
        <ChatMessages
          projectId={projectId}
          threadId={thread?.id}
          idleLabel={idleLabel}
          failedRuns={chat.failedRuns}
          messages={messages}
          busy={busy}
          onSubmitUserInput={chat.answer}
          onReply={readOnly ? undefined : replyToMessage}
        />
      )}

      <div className="w-full max-w-177 shrink-0 px-4 pb-1">
        <SubagentChip threadId={thread?.id} all={main} />
        {!readOnly && (
          <>
            {settling && !streaming && (
              <p
                role="status"
                className="mb-2 px-3 text-xs text-muted-foreground"
              >
                Checking whether the run was saved…
              </p>
            )}
            {run?.canRetry && !busy && (
              <Alert className="mb-2">
                <TriangleAlertIcon />
                <AlertDescription>{run.error}</AlertDescription>
                <AlertAction>
                  <Button
                    type="button"
                    size="xs"
                    variant="outline"
                    onClick={() => void chat.retry()}
                  >
                    <RotateCcwIcon />
                    Retry
                  </Button>
                </AlertAction>
              </Alert>
            )}
            <div ref={composer}>
              {replyTo && (
                <ReplyChip
                  replyTo={replyTo}
                  onCancel={() => setReplyTo(null)}
                />
              )}
              <Composer
                projectId={projectId}
                draftKey={threadId ?? projectId}
                busy={busy}
                status={busy && !streaming ? 'submitted' : chat.status}
                usage={latestContextUsage(messages)}
                withCompaction={main}
                placeholder={
                  placeholder?.(busy) ??
                  (busy
                    ? `Messages wait until ${BRAND.name} finishes this step`
                    : `Message ${BRAND.name}`)
                }
                onSubmit={send}
                onStop={() => void chat.stop()}
                commands={commands}
                replyTo={replyTo}
                setReplyTo={setReplyTo}
              />
            </div>
          </>
        )}
      </div>
    </div>
  );
}

/** Above the message box: what the next message replies to, with a way to drop it. */
function ReplyChip({
  replyTo,
  onCancel,
}: {
  replyTo: ReplyTo;
  onCancel: () => void;
}) {
  return (
    <div className="mb-2 flex items-center gap-2 rounded-lg border bg-muted/50 py-1 pr-1 pl-3 text-xs text-muted-foreground">
      <ReplyIcon className="size-3.5 shrink-0" />
      <span className="shrink-0 font-medium text-foreground">
        Replying to {replyTo.role === 'assistant' ? BRAND.name : 'yourself'}
      </span>
      <span className="min-w-0 flex-1 truncate">{replyTo.text}</span>
      <TooltipButton label="Cancel reply" size="icon-xs" onClick={onCancel}>
        <XIcon />
      </TooltipButton>
    </div>
  );
}

/** The message box: attachments, dictation and the context meter (with the compaction setting for the session's chat). */
function Composer({
  projectId,
  draftKey,
  busy,
  status,
  usage,
  withCompaction,
  placeholder,
  onSubmit,
  onStop,
  commands,
  replyTo,
  setReplyTo,
}: {
  projectId: string;
  draftKey: string;
  busy: boolean;
  status: React.ComponentProps<typeof PromptInput>['status'];
  usage: ReturnType<typeof latestContextUsage>;
  withCompaction: boolean;
  placeholder: string;
  onSubmit: (message: PromptMessage) => Promise<void>;
  onStop: () => void;
  commands?: PromptCommand[];
  replyTo: ReplyTo | null;
  setReplyTo: (reply: ReplyTo | null) => void;
}) {
  const session = useAgentSession(projectId);
  // The session's chat shows where its agent works; side chats leave that to it.
  const workspace = withCompaction ? session.data : undefined;
  const updateSession = useUpdateAgentSession(projectId);
  const updateAgentSettings = useUpdateAgentSettings();
  const compaction =
    withCompaction && session.data
      ? {
          value: session.data.compactAt,
          defaultValue: session.data.defaultCompactAt,
          // Applies from the agent's next run.
          onChange: (compactAt: number | null) =>
            updateSession.mutate({ compactAt }),
          // Becomes the default, and this session follows it.
          onSaveAsDefault: (compactAt: number) =>
            updateAgentSettings.mutate(
              { compactAt },
              { onSuccess: () => updateSession.mutate({ compactAt: null }) },
            ),
        }
      : undefined;

  const upload = useCallback(
    (
      file: File,
      options: { signal: AbortSignal; onProgress: (progress: number) => void },
    ) => uploadProjectAsset(projectId, file, options),
    [projectId],
  );

  return (
    <div
      onKeyDown={event => {
        // Escape stops the agent, unless it's dictation's or something else's to handle.
        if (
          event.key !== 'Escape' ||
          event.defaultPrevented ||
          event.repeat ||
          event.nativeEvent.isComposing ||
          event.currentTarget.querySelector('[data-dictating]') ||
          !busy
        ) {
          return;
        }
        event.preventDefault();
        onStop();
      }}
    >
      <PromptInput
        status={status}
        onStop={onStop}
        onSubmit={onSubmit}
        maxFiles={MAX_CHAT_ATTACHMENTS}
        maxFileSize={MAX_CHAT_ATTACHMENT_SIZE}
        upload={upload}
        maxLength={8000}
        draftKey={draftKey}
        commands={commands}
        replyTo={replyTo}
        setReplyTo={setReplyTo}
      >
        <PromptInputQueue />
        <PromptInputBody className="rounded-3xl p-3 shadow-md transition-[border-color,box-shadow] focus-within:border-ring/50 focus-within:ring-3 focus-within:ring-ring/10">
          <PromptInputAttachments />
          <PromptInputTools>
            <PromptInputAddMenu />
          </PromptInputTools>
          <PromptInputTextarea autoFocus placeholder={placeholder} />
          <PromptInputActions>
            <PromptInputMeter />
            <PromptInputDictation />
            <PromptInputSubmit />
          </PromptInputActions>
        </PromptInputBody>

        <PromptInputMeta>
          {workspace && (
            <span className="mr-auto flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground">
              <GitHubMark className="size-3.5 shrink-0 -translate-y-[0.5px]" />
              {workspace.repository ? (
                <>
                  <span className="truncate">
                    {workspace.repository.fullName.split('/')[1]}
                  </span>
                  <span className="opacity-60">/</span>
                  <span className="truncate">
                    {workspace.repository.branch}
                  </span>
                </>
              ) : (
                <span className="truncate">No repository</span>
              )}
            </span>
          )}
          <ContextMeter usage={usage} compaction={compaction} />
        </PromptInputMeta>
      </PromptInput>
    </div>
  );
}

export function SessionChat({
  projectId,
  initialMessages,
  onSideQuestion,
  onPulls,
  chatRef,
}: {
  projectId: string;
  initialMessages: Promise<ProjectChatMessage[]>;
  onSideQuestion: (question: string, branchLabel?: string) => void;
  onPulls?: (pulls: PublishedPullRequest[]) => void;
  chatRef?: RefObject<ThreadChatHandle | null>;
}) {
  const messages = use(initialMessages);

  return (
    <ThreadChat
      projectId={projectId}
      initialMessages={messages}
      takePendingMessage={() => readFirstPrompt(projectId)}
      onSideQuestion={onSideQuestion}
      onPulls={onPulls}
      chatRef={chatRef}
      placeholder={busy =>
        busy
          ? `Messages wait until ${BRAND.name} finishes this step · /btw asks on the side`
          : `Message ${BRAND.name} · /btw for a side question`
      }
    />
  );
}

export function SessionChatFallback() {
  return (
    <>
      <div className="flex w-full max-w-177 flex-1 flex-col gap-5 p-4 pt-8">
        <Skeleton className="h-16 w-3/5 self-end rounded-2xl" />
        <Skeleton className="h-24 w-4/5 rounded-2xl" />
        <Skeleton className="h-12 w-2/5 self-end rounded-2xl" />
      </div>
      <div className="z-10 w-full max-w-177 shrink-0 px-4 pb-1">
        <Skeleton className="h-28 w-full rounded-3xl" />
      </div>
    </>
  );
}
