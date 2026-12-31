'use client';

import { useChat } from '@ai-sdk/react';
import { DefaultChatTransport, type UIMessage } from 'ai';
import {
  ArrowUpIcon,
  BugIcon,
  FileTextIcon,
  LayersIcon,
  PlayIcon,
  SquareIcon,
} from 'lucide-react';
import { memo, useEffect, useMemo, useRef, useState } from 'react';

import { Markdown } from '@/components/chat/markdown';
import { isComposing } from '@/components/prompt-input/text';
import { Button } from '@/components/ui/button';
import { ScrollArea } from '@/components/ui/scroll-area';
import { Spinner } from '@/components/ui/spinner';
import { Textarea } from '@/components/ui/textarea';
import { BRAND } from '@/lib/brand';
import {
  PR_CHAT_MESSAGE_LIMIT,
  pullApiBase,
  type PullRequestRef,
} from '@/lib/github/pull-request-review';
import { getMessageText } from '@/lib/project-chat/message';
import { cn } from '@/lib/utils';

const SUGGESTED_PROMPTS = [
  {
    label: 'Find bugs',
    icon: BugIcon,
    prompt:
      'Scan this pull request for bugs, edge cases, race conditions, or security issues. Cite exact files and line numbers.',
  },
  {
    label: 'Summarize changes',
    icon: FileTextIcon,
    prompt:
      'Summarize what this pull request changes, why it matters, and any risky areas to focus review on.',
  },
  {
    label: 'Explain architecture',
    icon: LayersIcon,
    prompt:
      'Explain the architecture and data flow introduced or modified by this pull request.',
  },
] as const;

function chatErrorMessage(error: Error) {
  // The AI SDK includes the response body as the error message for HTTP failures.
  try {
    const body: unknown = JSON.parse(error.message);
    if (
      body &&
      typeof body === 'object' &&
      'error' in body &&
      typeof body.error === 'string'
    ) {
      return body.error;
    }
  } catch {
    // Stream and network failures already carry a plain-text message.
  }
  return error.message || 'Couldn’t get an answer.';
}

const ChatMessage = memo(function ChatMessage({
  message,
  streaming,
}: {
  message: UIMessage;
  streaming: boolean;
}) {
  const text = getMessageText(message);
  const files = new Set<string>();
  for (const part of message.parts) {
    if (part.type !== 'tool-readPrFile' || part.state !== 'output-available') {
      continue;
    }
    const result = part.output;
    if (
      result &&
      typeof result === 'object' &&
      'path' in result &&
      typeof result.path === 'string' &&
      !('error' in result)
    ) {
      files.add(result.path);
    }
  }
  return (
    <div
      className={cn(
        'flex flex-col gap-1.5',
        message.role === 'user' && 'items-end',
      )}
    >
      {message.role === 'user' ? (
        <div className="max-w-[90%] rounded-xl bg-secondary px-3 py-2 text-sm text-secondary-foreground">
          {text}
        </div>
      ) : (
        <div className="flex min-w-0 flex-col gap-1.5">
          {files.size > 0 && (
            <span className="text-xs text-muted-foreground">
              Read {files.size} {files.size === 1 ? 'file' : 'files'} from
              GitHub
            </span>
          )}
          {text && (
            <Markdown mode={streaming ? 'streaming' : 'static'}>
              {text}
            </Markdown>
          )}
        </div>
      )}
    </div>
  );
});

export function PrChatTab({
  pullRef,
  visible,
  openingSession,
  onOpenInSession,
}: {
  pullRef: PullRequestRef;
  visible: boolean;
  openingSession: boolean;
  onOpenInSession?: (prompt?: string) => void;
}) {
  const api = `${pullApiBase(pullRef)}/chat`;
  const transport = useMemo(
    () =>
      new DefaultChatTransport<UIMessage>({
        api,
        prepareSendMessagesRequest: ({ messages }) => {
          const recent = messages.slice(-PR_CHAT_MESSAGE_LIMIT);
          // Only text is used by this endpoint. Keep large tool outputs local.
          return {
            body: {
              messages: recent
                .slice(recent.findIndex(message => message.role === 'user'))
                .map(message => ({
                  role: message.role,
                  text: message.parts
                    .filter(part => part.type === 'text')
                    .map(part => part.text)
                    .join('\n'),
                })),
            },
          };
        },
      }),
    [api],
  );
  const chat = useChat({
    id: `pr-${pullRef.owner}/${pullRef.repo}#${pullRef.number}`,
    transport,
  });
  const [input, setInput] = useState('');
  const endRef = useRef<HTMLDivElement>(null);

  const busy = chat.status === 'streaming' || chat.status === 'submitted';

  useEffect(() => {
    if (visible) {
      endRef.current?.scrollIntoView({ block: 'end' });
    }
  }, [chat.messages.length, busy, visible]);

  const send = (text: string) => {
    const trimmed = text.trim();
    if (!trimmed || busy) {
      return;
    }
    setInput('');
    void chat.sendMessage({ text: trimmed });
  };

  const last = chat.messages.at(-1);
  const lastAssistantText =
    !busy && !chat.error && last?.role === 'assistant'
      ? getMessageText(last).trim()
      : '';

  return (
    <div className={cn('min-h-0 flex-1 flex-col', visible ? 'flex' : 'hidden')}>
      <ScrollArea className="min-h-0 flex-1">
        <div className="flex flex-col gap-4 p-4 text-sm">
          {chat.messages.length === 0 ? (
            <div className="flex flex-col gap-4 pt-2">
              <p className="leading-relaxed text-foreground/90">
                Ask about the changes, potential bugs, or review feedback on
                this pull request.
              </p>
              <div className="flex flex-col gap-1.5 pt-2">
                <span className="text-xs font-medium text-muted-foreground">
                  Suggested prompts
                </span>
                {SUGGESTED_PROMPTS.map(({ label, icon: Icon, prompt }) => (
                  <Button
                    key={label}
                    type="button"
                    variant="ghost"
                    size="sm"
                    className="justify-start text-muted-foreground hover:text-foreground"
                    onClick={() => send(prompt)}
                  >
                    <Icon />
                    {label}
                  </Button>
                ))}
              </div>
            </div>
          ) : (
            chat.messages.map(message => (
              <ChatMessage
                key={message.id}
                message={message}
                streaming={busy && message === last}
              />
            ))
          )}
          {busy && (
            <div className="flex items-center gap-2 text-xs text-muted-foreground">
              <Spinner className="size-3.5" />
              Analyzing PR…
            </div>
          )}
          <div ref={endRef} />
        </div>
      </ScrollArea>

      <div className="flex flex-col gap-2 border-t p-3">
        {chat.error && (
          <div role="alert" className="flex items-center gap-2 text-sm">
            <span className="min-w-0 flex-1 wrap-anywhere">
              {chatErrorMessage(chat.error)}
            </span>
            <Button
              size="xs"
              variant="outline"
              disabled={busy}
              onClick={() => void chat.regenerate()}
            >
              Retry
            </Button>
          </div>
        )}
        {onOpenInSession && lastAssistantText && (
          <Button
            type="button"
            size="xs"
            variant="outline"
            className="w-full justify-center"
            disabled={openingSession}
            onClick={() =>
              onOpenInSession(
                `Follow up on this PR review finding and implement the fix:\n\n${lastAssistantText.slice(0, 3_000)}`,
              )
            }
          >
            {openingSession ? <Spinner /> : <PlayIcon />}
            Apply in {BRAND.name} session
          </Button>
        )}
        <form
          className="relative flex items-end gap-1.5 rounded-xl border bg-background p-1.5"
          onSubmit={event => {
            event.preventDefault();
            send(input);
          }}
        >
          <Textarea
            value={input}
            onChange={event => setInput(event.target.value)}
            placeholder="Ask anything about this PR…"
            rows={2}
            className="max-h-36 min-h-10 resize-none border-0 bg-transparent px-2 py-1.5 text-sm shadow-none focus-visible:ring-0"
            onKeyDown={event => {
              if (
                event.key === 'Enter' &&
                !event.shiftKey &&
                !isComposing(event.nativeEvent)
              ) {
                event.preventDefault();
                send(input);
              }
            }}
          />
          {busy ? (
            <Button
              type="button"
              size="icon-sm"
              variant="secondary"
              aria-label="Stop"
              onClick={() => void chat.stop()}
            >
              <SquareIcon className="fill-current" />
            </Button>
          ) : (
            <Button
              type="submit"
              size="icon-sm"
              aria-label="Send"
              disabled={!input.trim()}
            >
              <ArrowUpIcon />
            </Button>
          )}
        </form>
      </div>
    </div>
  );
}
