'use client';

import { useAtomValue } from 'jotai';
import {
  ReplyIcon,
  RotateCcwIcon,
  SquareIcon,
  TriangleAlertIcon,
  XIcon,
} from 'lucide-react';
import {
  memo,
  Suspense,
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
import { toast } from 'sonner';

import type { PublishedPullRequest } from '@/ai/message/data-part';
import type { ReplyTo } from '@/ai/message/metadata';
import { GitHubMark } from '@/components/common/github-mark';
import { Loading, Placeholder } from '@/components/common/states';
import { TooltipButton } from '@/components/common/tooltip-button';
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
import { TOOL_KINDS, TOOLS } from '@/components/session/workspace-tools';
import { Alert, AlertAction, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import {
  useAgentSession,
  useUpdateAgentSession,
  useUpdateAgentSettings,
} from '@/hooks/use-sessions';
import { useThreadChat } from '@/hooks/use-thread-chat';
import { MAX_CHAT_ATTACHMENTS, MAX_CHAT_ATTACHMENT_SIZE } from '@/lib/assets';
import { BRAND } from '@/lib/brand';
import { preferencesAtom } from '@/lib/preferences';
import { chatPulls } from '@/lib/project-chat/activity';
import { getMessageText } from '@/lib/project-chat/message';
import type {
  ChatThread,
  ProjectChatMessage,
  ProjectChatSnapshot,
} from '@/lib/project-chat/protocol';
import { uploadProjectAsset } from '@/lib/projects/uploads.client';
import {
  readFirstPrompt,
  type PendingMessage,
} from '@/lib/sessions/first-prompt';
import type { SessionDetails } from '@/lib/sessions/session-types';
import { errorMessage } from '@/lib/utils';

import { ChatMessages, ChatWorkspaceProvider } from './chat-messages';
import { ContextMeter } from './context-meter';
import { SubagentChip } from './subagents';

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

export interface ThreadChatHandle {
  send: (text: string) => Promise<void>;
}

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

function useCompletionAlert() {
  const { completionSound, completionNotification } =
    useAtomValue(preferencesAtom);

  return useCallback(() => {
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
      try {
        new Notification('Run finished', {
          body: 'Open your workspace to see the result.',
          icon: '/icon.svg',
        });
      } catch {
        // Some mobile browsers grant permission but reject the constructor.
      }
    }
  }, [completionNotification, completionSound]);
}

type Chat = ReturnType<typeof useThreadChat>;

export function ThreadChat({
  projectId,
  threadId,
  initialSnapshot,
  readOnly = false,
  onFinished,
  placeholder,
  empty,
  header,
  takePendingMessage,
  onPulls,
  onThread,
  chatRef,
}: {
  projectId: string;
  threadId?: string;
  initialSnapshot?: Promise<ProjectChatSnapshot>;
  readOnly?: boolean;
  onFinished?: () => void;
  placeholder?: (busy: boolean) => string;
  empty?: ReactNode;
  header?: (thread: ChatThread | null) => ReactNode;
  takePendingMessage?: () => PendingMessage | undefined;
  onThread?: (thread: ChatThread) => void;
  onPulls?: (pulls: PublishedPullRequest[]) => void;
  chatRef?: RefObject<ThreadChatHandle | null>;
}) {
  const { data: session } = useAgentSession(projectId);
  const chat = useThreadChat({
    projectId,
    threadId,
    initialSnapshot,
    latestRuns: session.latestRuns,
    onFinished,
  });
  const { messages, busy, streaming, thread, send, loaded } = chat;
  useEffect(() => {
    if (!onPulls || streaming) {
      return;
    }
    onPulls(chatPulls(messages));
  }, [messages, streaming, onPulls]);
  useImperativeHandle(
    chatRef,
    () => ({
      async send(text) {
        const trimmed = text.trim();
        if (trimmed) {
          await send([{ text: trimmed }]);
        }
      },
    }),
    [send],
  );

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

  const attempted = useRef(false);
  useEffect(() => {
    if (!loaded || busy || attempted.current || !takePendingMessage) {
      return;
    }
    attempted.current = true;
    const pending = takePendingMessage();
    if (!pending) {
      return;
    }
    const attempt = () =>
      send([pending], pending.requestId).catch(error => {
        toast.error(errorMessage(error, 'Could not send your message'), {
          action: { label: 'Retry', onClick: () => void attempt() },
        });
      });
    void attempt();
  }, [loaded, busy, send, takePendingMessage]);

  if (!loaded && chat.loadError) {
    return (
      <Placeholder description="Couldn’t load the conversation.">
        <Button variant="outline" onClick={chat.retryLoad}>
          Retry
        </Button>
      </Placeholder>
    );
  }
  if (!loaded && !initialSnapshot) {
    return <Loading description="Loading the conversation…" />;
  }

  return (
    <div className="flex size-full min-h-0 flex-col items-center">
      {header?.(thread)}
      {!messages.length && empty ? (
        <div className="min-h-0 w-full flex-1">{empty}</div>
      ) : (
        <Suspense
          fallback={
            <div className="flex w-full max-w-177 flex-1 flex-col gap-5 p-4 pt-8">
              <Skeleton className="h-16 w-3/5 self-end rounded-2xl" />
              <Skeleton className="h-24 w-4/5 rounded-2xl" />
              <Skeleton className="h-12 w-2/5 self-end rounded-2xl" />
            </div>
          }
        >
          <ChatMessages
            initialSnapshot={loaded ? undefined : initialSnapshot}
            projectId={projectId}
            chat={chat}
            readOnly={readOnly}
            onReply={replyToMessage}
          />
        </Suspense>
      )}
      <div className="w-full max-w-177 shrink-0 px-4 pb-1">
        <SubagentChip threadId={thread?.id} all={!threadId} />
        {!readOnly && (
          <div ref={composer}>
            <Composer
              session={session}
              chat={chat}
              threadId={threadId}
              placeholder={placeholder?.(busy)}
              replyTo={replyTo}
              setReplyTo={setReplyTo}
            />
          </div>
        )}
      </div>
    </div>
  );
}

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

function Composer({
  session,
  chat,
  threadId,
  placeholder,
  replyTo,
  setReplyTo,
}: {
  session: SessionDetails;
  chat: Chat;
  threadId?: string;
  placeholder?: string;
  replyTo: ReplyTo | null;
  setReplyTo: (reply: ReplyTo | null) => void;
}) {
  const { messages, busy, streaming, settling, run, send, stop } = chat;
  const projectId = session.id;
  const draftKey = threadId ?? projectId;
  const status =
    !chat.loaded || (busy && !streaming) ? 'submitted' : chat.status;
  const usage = latestContextUsage(messages);
  const upload = useCallback(
    (
      file: File,
      options: { signal: AbortSignal; onProgress: (progress: number) => void },
    ) => uploadProjectAsset(projectId, file, options),
    [projectId],
  );

  const workspace = use(ChatWorkspaceProvider);
  const commands: PromptCommand[] = [];
  if (workspace && !threadId) {
    for (const kind of TOOL_KINDS) {
      const { icon, description } = TOOLS[kind];
      const sideChat = kind === 'side-chat';
      commands.push({
        name: sideChat ? 'btw' : kind,
        icon,
        description,
        acceptsArgs: sideChat,
        run(question) {
          if (!sideChat) {
            workspace.openTool(kind);
            return;
          }
          if (!question) {
            workspace.openTool(kind, { resume: true });
            return;
          }
          const latest = messages.at(-1);
          const label =
            latest &&
            getMessageText(latest).trim().split('\n', 1)[0].slice(0, 200);
          workspace.openTool(kind, {
            question,
            branchLabel: label || undefined,
          });
        },
      });
    }
  }
  if (busy) {
    commands.push({
      name: 'stop',
      description: 'Stop the current step',
      icon: SquareIcon,
      run: () => void stop(),
    });
  }

  async function submit(prompts: PromptMessage[]) {
    try {
      await send(
        prompts.map(({ text, files, replyTo }) => ({
          text,
          files: files.map(({ result }) => {
            if (!result) {
              throw new Error('Wait for the attachments to finish uploading.');
            }
            return result;
          }),
          replyTo,
        })),
      );
    } catch (error) {
      toast.error(errorMessage(error, 'Could not send your message'));
      throw error;
    }
  }

  return (
    <div
      onKeyDown={event => {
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
        void stop();
      }}
    >
      {settling && !streaming && (
        <p role="status" className="mb-2 px-3 text-xs text-muted-foreground">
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
      {replyTo && (
        <ReplyChip replyTo={replyTo} onCancel={() => setReplyTo(null)} />
      )}
      <PromptInput
        key={draftKey}
        status={status}
        onStop={chat.loaded ? stop : undefined}
        onQueue={threadId ? undefined : chat.revokePublishing}
        onSubmit={submit}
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
          {threadId ? (
            <ContextMeter usage={usage} />
          ) : (
            <SessionMeta session={session} usage={usage} />
          )}
        </PromptInputMeta>
      </PromptInput>
    </div>
  );
}

const SessionMeta = memo(function SessionMeta({
  session,
  usage,
}: {
  session: SessionDetails;
  usage: ReturnType<typeof latestContextUsage>;
}) {
  const updateSession = useUpdateAgentSession(session.id);
  const updateAgentSettings = useUpdateAgentSettings();
  const compaction = {
    value: session.compactAt,
    defaultValue: session.defaultCompactAt,
    onChange: (compactAt: number | null) => updateSession.mutate({ compactAt }),
    onSaveAsDefault: (compactAt: number) =>
      updateAgentSettings.mutate(
        { compactAt },
        { onSuccess: () => updateSession.mutate({ compactAt: null }) },
      ),
  };

  return (
    <>
      <span className="mr-auto flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground">
        <GitHubMark className="size-3.5 shrink-0 -translate-y-[0.5px]" />
        {session.repository ? (
          <>
            <span className="truncate">
              {session.repository.fullName.split('/')[1]}
            </span>
            <span className="opacity-60">/</span>
            <span className="truncate">{session.repository.branch}</span>
          </>
        ) : (
          <span className="truncate">No repository</span>
        )}
      </span>
      <ContextMeter usage={usage} compaction={compaction} />
    </>
  );
});

export function SessionChat({
  projectId,
  ...props
}: {
  projectId: string;
  initialSnapshot: Promise<ProjectChatSnapshot>;
  onPulls: (pulls: PublishedPullRequest[]) => void;
  chatRef: RefObject<ThreadChatHandle | null>;
}) {
  const onFinished = useCompletionAlert();
  return (
    <ThreadChat
      onFinished={onFinished}
      projectId={projectId}
      {...props}
      takePendingMessage={() => readFirstPrompt(projectId)}
      placeholder={busy =>
        busy
          ? `Messages wait until ${BRAND.name} finishes this step · /btw asks on the side`
          : `Message ${BRAND.name} · /btw for a side question`
      }
    />
  );
}
