'use client';

import { memo, useEffect, useMemo, useRef, useState } from 'react';
import { useChat } from '@ai-sdk/react';
import { DefaultChatTransport, type UIMessage } from 'ai';
import {
  ArrowUpIcon,
  BugIcon,
  FileTextIcon,
  LayersIcon,
  PlayIcon,
  PlusIcon,
  SquareIcon,
} from 'lucide-react';
import {
  ArrowUpRightIcon,
  PlayIcon as RunIcon,
  XIcon,
} from '@/components/common/contour';

import { Markdown } from '@/components/chat/markdown';
import { BrandMark } from '@/components/common/logo';
import { TooltipButton } from '@/components/common/tooltip-button';
import { CheckStatusIcon } from '@/components/review/pr-badges';
import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Progress } from '@/components/ui/progress';
import { ScrollArea } from '@/components/ui/scroll-area';
import { Separator } from '@/components/ui/separator';
import { Skeleton } from '@/components/ui/skeleton';
import { Spinner } from '@/components/ui/spinner';
import { Textarea } from '@/components/ui/textarea';
import { BRAND } from '@/lib/brand';
import { getMessageText } from '@/lib/project-chat/message';
import {
  PR_CHAT_MESSAGE_LIMIT,
  pullApiBase,
  type PullRequestActivity,
  type PullRequestRef,
  type PullRequestSummary,
} from '@/lib/github/pull-request-review';
import { cn } from '@/lib/utils';

type PaneTab = 'info' | 'chat';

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

type PrInfoProps = {
  summary: PullRequestSummary;
  activity: PullRequestActivity | undefined;
  loadingActivity: boolean;
  activityFailed: boolean;
  onRetry: () => void;
  openingSession: boolean;
  onOpenInSession: (prompt?: string) => void;
};

function PrInfoTab({
  summary,
  activity,
  loadingActivity,
  activityFailed,
  onRetry,
  openingSession,
  onOpenInSession,
}: PrInfoProps) {
  const checks = activity?.checks ?? [];
  const reviewers = activity?.reviewers ?? [];
  const passed = checks.filter(c => {
    const conclusion = (c.conclusion ?? '').toUpperCase();
    return (
      conclusion === 'SUCCESS' ||
      conclusion === 'NEUTRAL' ||
      conclusion === 'SKIPPED'
    );
  }).length;
  const total = checks.length;
  const pct = total > 0 ? (passed / total) * 100 : 0;

  return (
    <ScrollArea className="min-h-0 flex-1">
      <div className="flex flex-col gap-5 p-4 text-sm">
        {activityFailed && (
          <div role="alert" className="flex items-center justify-between gap-2">
            Couldn’t load review activity.
            <Button variant="outline" size="xs" onClick={onRetry}>
              Retry
            </Button>
          </div>
        )}
        {(activity || loadingActivity) && (
          <>
            <section className="flex flex-col gap-2">
              <h3 className="text-xs font-medium text-muted-foreground">
                Reviewers
              </h3>
              {loadingActivity && !activity ? (
                <Skeleton className="h-5 w-32" />
              ) : reviewers.length === 0 ? (
                <p className="text-xs text-muted-foreground">No reviewers</p>
              ) : (
                <div className="flex flex-col gap-2">
                  {reviewers.map(reviewer => (
                    <div
                      key={reviewer.login}
                      className="flex items-center gap-2"
                    >
                      <Avatar className="size-5">
                        <AvatarImage
                          src={reviewer.avatarUrl}
                          alt={reviewer.login}
                        />
                        <AvatarFallback className="text-[10px]">
                          {reviewer.login[0]?.toUpperCase()}
                        </AvatarFallback>
                      </Avatar>
                      <span className="min-w-0 flex-1 truncate text-xs font-medium">
                        {reviewer.login}
                      </span>
                      <Badge
                        variant="outline"
                        className="text-[10px] capitalize"
                      >
                        {reviewer.state.toLowerCase().replace('_', ' ')}
                      </Badge>
                    </div>
                  ))}
                </div>
              )}
            </section>

            <Separator />

            <section className="flex flex-col gap-2">
              <div className="flex items-center justify-between text-xs">
                <h3 className="font-medium text-muted-foreground">Checks</h3>
                {loadingActivity && !activity ? (
                  <Skeleton className="h-3.5 w-8" />
                ) : (
                  <span className="tabular-nums text-muted-foreground">
                    {passed}/{total}
                  </span>
                )}
              </div>
              <Progress value={pct} aria-label="Checks passing" />
              {checks.length > 0 && (
                <div className="flex flex-col gap-1 pt-1">
                  {checks.map((check, i) => (
                    <div
                      key={`${check.name}-${i}`}
                      className="flex items-center gap-2 text-xs"
                    >
                      <CheckStatusIcon
                        status={check.status}
                        conclusion={check.conclusion}
                      />
                      <span className="min-w-0 flex-1 truncate">
                        {check.name}
                      </span>
                      {check.url && (
                        <a
                          href={check.url}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="text-muted-foreground hover:text-foreground"
                          aria-label={`View ${check.name}`}
                        >
                          <ArrowUpRightIcon className="size-3.5" />
                        </a>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </section>

            <Separator />
          </>
        )}

        <section className="flex flex-col gap-2">
          <h3 className="text-xs font-medium text-muted-foreground">
            Assignees
          </h3>
          {summary.assignees.length === 0 ? (
            <p className="text-xs text-muted-foreground">No assignees</p>
          ) : (
            <div className="flex flex-col gap-1.5">
              {summary.assignees.map(assignee => (
                <div
                  key={assignee.login}
                  className="flex items-center gap-2 text-xs"
                >
                  <Avatar className="size-5">
                    <AvatarImage
                      src={assignee.avatarUrl}
                      alt={assignee.login}
                    />
                    <AvatarFallback className="text-[10px]">
                      {assignee.login[0]?.toUpperCase()}
                    </AvatarFallback>
                  </Avatar>
                  <span className="truncate font-medium">{assignee.login}</span>
                </div>
              ))}
            </div>
          )}
        </section>

        <Separator />

        <section className="flex flex-col gap-2">
          <h3 className="text-xs font-medium text-muted-foreground">Labels</h3>
          {summary.labels.length === 0 ? (
            <p className="text-xs text-muted-foreground">No labels assigned</p>
          ) : (
            <div className="flex flex-wrap gap-1.5">
              {summary.labels.map(label => (
                <Badge
                  key={label.name}
                  variant="secondary"
                  className="gap-1.5 text-xs"
                >
                  <span
                    className="size-2 rounded-full"
                    style={{ backgroundColor: `#${label.color}` }}
                  />
                  {label.name}
                </Badge>
              ))}
            </div>
          )}
        </section>

        <Separator />

        <section className="flex flex-col gap-2 rounded-lg border bg-muted/30 p-3">
          <div className="flex items-center gap-2 text-xs font-medium">
            <BrandMark className="size-4" />
            Work on this PR in {BRAND.name}
          </div>
          <p className="text-xs text-muted-foreground">
            {!summary.head.repoFullName ? (
              'The source repository is unavailable.'
            ) : (
              <>
                Boots a machine with{' '}
                <code className="font-mono">{summary.head.ref}</code> checked
                out so {BRAND.name} can run tests, fix issues, and push commits.
              </>
            )}
          </p>
          <Button
            size="sm"
            variant="outline"
            disabled={openingSession || !summary.head.repoFullName}
            onClick={() => onOpenInSession()}
          >
            {openingSession ? <Spinner /> : <RunIcon />}
            Open in {BRAND.name} session
          </Button>
        </section>
      </div>
    </ScrollArea>
  );
}

function chatErrorMessage(error: Error) {
  // The AI SDK includes the response body as the error message for HTTP failures.
  try {
    const body = JSON.parse(error.message);
    if (typeof body?.error === 'string') {
      return body.error;
    }
  } catch {
    // Stream and network failures already carry a plain-text message.
  }
  return error.message || 'Couldn’t get an answer.';
}

function PrChatTab({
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

  const lastAssistantText = useMemo(() => {
    const last = chat.messages.findLast(
      message => message.role === 'assistant',
    );
    return last ? getMessageText(last).trim() : '';
  }, [chat.messages]);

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
            chat.messages.map(message => {
              const text = getMessageText(message);
              const files = new Set<string>();
              for (const part of message.parts) {
                if (
                  part.type !== 'tool-readPrFile' ||
                  part.state !== 'output-available'
                ) {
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
                  key={message.id}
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
                          Read {files.size}{' '}
                          {files.size === 1 ? 'file' : 'files'} from GitHub
                        </span>
                      )}
                      {text && (
                        <Markdown mode={busy ? 'streaming' : 'static'}>
                          {text}
                        </Markdown>
                      )}
                    </div>
                  )}
                </div>
              );
            })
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
        {onOpenInSession && lastAssistantText && !busy && !chat.error && (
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
              if (event.key === 'Enter' && !event.shiftKey) {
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

export const PrRightPane = memo(function PrRightPane({
  pullRef,
  onClose,
  ...info
}: PrInfoProps & { pullRef: PullRequestRef; onClose: () => void }) {
  const [tab, setTab] = useState<PaneTab>('info');
  const [chatKey, setChatKey] = useState(0);

  return (
    <div className="flex h-full min-h-0 flex-col bg-background">
      <div className="flex h-12 shrink-0 items-center gap-1 border-b px-3">
        <Button
          type="button"
          size="sm"
          variant={tab === 'info' ? 'secondary' : 'ghost'}
          className={cn(tab !== 'info' && 'text-muted-foreground')}
          aria-pressed={tab === 'info'}
          onClick={() => setTab('info')}
        >
          Info
        </Button>
        <Button
          type="button"
          size="sm"
          variant={tab === 'chat' ? 'secondary' : 'ghost'}
          className={cn(tab !== 'chat' && 'text-muted-foreground')}
          aria-pressed={tab === 'chat'}
          onClick={() => setTab('chat')}
        >
          Chat
        </Button>
        <div className="ml-auto" />
        {tab === 'chat' && (
          <TooltipButton
            label="New PR chat"
            onClick={() => setChatKey(k => k + 1)}
          >
            <PlusIcon />
          </TooltipButton>
        )}
        <TooltipButton label="Close info and chat" onClick={onClose}>
          <XIcon />
        </TooltipButton>
      </div>

      {tab === 'info' && <PrInfoTab {...info} />}
      <PrChatTab
        key={chatKey}
        visible={tab === 'chat'}
        pullRef={pullRef}
        openingSession={info.openingSession}
        onOpenInSession={
          info.summary.head.repoFullName ? info.onOpenInSession : undefined
        }
      />
    </div>
  );
});
