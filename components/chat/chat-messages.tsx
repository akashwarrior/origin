import {
  ArrowUpRightIcon,
  CopyIcon,
  FileIcon,
  GlobeIcon,
  ReplyIcon,
  TriangleAlertIcon,
} from 'lucide-react';
import Image from 'next/image';
import {
  createContext,
  memo,
  use,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { toast } from 'sonner';

import type { ReplyTo } from '@/ai/message/metadata';
import { parseSubagentReport } from '@/ai/subagent-report';
import {
  ThinkingMark,
  WaitingDots,
  WorkingMark,
} from '@/components/common/glyphs';
import { BrandMark } from '@/components/common/logo';
import { ResultChip } from '@/components/common/result-chip';
import { TooltipButton } from '@/components/common/tooltip-button';
import type {
  SideChatOptions,
  ToolKind,
} from '@/components/session/workspace-tools';
import {
  Attachment,
  AttachmentContent,
  AttachmentDescription,
  AttachmentGroup,
  AttachmentMedia,
  AttachmentTitle,
  AttachmentTrigger,
} from '@/components/ui/attachment';
import { Bubble, BubbleContent } from '@/components/ui/bubble';
import { Button } from '@/components/ui/button';
import { Marker, MarkerContent } from '@/components/ui/marker';
import { Message, MessageContent } from '@/components/ui/message';
import {
  MessageScroller,
  MessageScrollerButton,
  MessageScrollerContent,
  MessageScrollerItem,
  MessageScrollerProvider,
  MessageScrollerViewport,
  useMessageScroller,
} from '@/components/ui/message-scroller';
import { ScrollArea } from '@/components/ui/scroll-area';
import { Spinner } from '@/components/ui/spinner';
import {
  TraceCollapsible,
  TraceCollapsibleContent,
  TraceCollapsibleTrigger,
  TraceIcon,
  TraceLine,
  TraceTitle,
} from '@/components/ui/trace';
import type { useThreadChat } from '@/hooks/use-thread-chat';
import { useHydrated } from '@/hooks/use-hydrated';
import type { ChatFilePart } from '@/lib/assets';
import { BRAND } from '@/lib/brand';
import { pullRequestPath } from '@/lib/github/pull-request-review';
import {
  conversationSegments,
  type ActivityMarker,
  type ChatPart,
} from '@/lib/project-chat/activity';
import { getMessageFiles, getMessageText } from '@/lib/project-chat/message';
import {
  BRIEF_PREFIX,
  type ProjectChatMessage as ChatMessage,
  type ProjectChatSnapshot,
} from '@/lib/project-chat/protocol';
import { cn } from '@/lib/utils';

import { Markdown } from './markdown';
import { PublishedPull } from './published-pull';
import { FailedRunActivity, RunActivity } from './run-activity';
import {
  SubagentCall,
  SubagentFinished,
  SubagentInterrupt,
  SubagentAction,
  useThreadStatus,
  WaitingOnSubagents,
} from './subagents';
import {
  TOOLS,
  ToolActivity,
  isToolActivityPart,
  type ToolActivityPart,
} from './tool-activity';
import { UserInputRequest, type SubmitUserInput } from './user-input-request';

const MessageAttachment = memo(function MessageAttachment({
  part,
}: {
  part: ChatFilePart;
}) {
  const filename = part.filename || 'Attachment';
  const isImage = part.mediaType.startsWith('image/');

  return (
    <Attachment className="max-w-40">
      <AttachmentMedia variant={isImage ? 'image' : 'icon'}>
        {isImage ? (
          <Image
            src={part.url}
            alt={filename}
            fill
            unoptimized
            sizes="40px"
            className="size-full object-cover"
          />
        ) : (
          <FileIcon />
        )}
      </AttachmentMedia>
      <AttachmentContent>
        <AttachmentTitle>{filename}</AttachmentTitle>
        <AttachmentDescription>{part.mediaType}</AttachmentDescription>
      </AttachmentContent>
      <AttachmentTrigger
        render={
          <a
            href={part.url}
            download={part.filename}
            target="_blank"
            rel="noopener noreferrer"
            aria-label={`Open ${filename}`}
          />
        }
      />
    </Attachment>
  );
});

const MESSAGE_TIME = new Intl.DateTimeFormat(undefined, {
  month: 'short',
  day: 'numeric',
  hour: 'numeric',
  minute: '2-digit',
});

const SHOW_ON_MESSAGE_HOVER =
  'group-hover/message:pointer-events-auto group-hover/message:opacity-100 group-focus-within/message:pointer-events-auto group-focus-within/message:opacity-100';
const SHOW_ON_REPLY_HOVER =
  'group-hover/reply:pointer-events-auto group-hover/reply:opacity-100 group-focus-within/reply:pointer-events-auto group-focus-within/reply:opacity-100';

async function copyText(text: string) {
  try {
    await navigator.clipboard.writeText(text);
    toast.success('Copied');
  } catch {
    toast.error('Couldn’t copy');
  }
}

function MessageActions({
  message,
  text,
  onReply,
  touchVisible = false,
}: {
  message: ChatMessage;
  text: string;
  onReply?: (message: ChatMessage) => void;
  touchVisible?: boolean;
}) {
  const hydrated = useHydrated();
  const createdAt = message.metadata?.createdAt;
  const assistant = message.role === 'assistant';
  const reply = onReply && (
    <TooltipButton
      label="Reply"
      size="icon-xs"
      onClick={() => onReply(message)}
    >
      <ReplyIcon />
    </TooltipButton>
  );
  return (
    <div
      data-slot="message-actions"
      className={cn(
        'pointer-events-none absolute z-10 flex h-fit items-center gap-px rounded-md border bg-background px-2 py-0.5 pr-px text-[11px] text-muted-foreground opacity-0 shadow-xs transition-opacity duration-150 [&_[data-slot=button]]:size-5 [&_svg]:size-3',
        assistant
          ? cn(
              'bottom-full right-0 pointer-coarse:pointer-events-auto pointer-coarse:static pointer-coarse:mt-1.5 pointer-coarse:gap-1 pointer-coarse:border-0 pointer-coarse:bg-transparent pointer-coarse:p-0 pointer-coarse:opacity-100 pointer-coarse:shadow-none pointer-coarse:[&_[data-slot=button]]:size-7 pointer-coarse:[&_svg]:size-3.5',
              SHOW_ON_REPLY_HOVER,
            )
          : cn(
              'top-0 right-0',
              SHOW_ON_MESSAGE_HOVER,
              touchVisible &&
                'pointer-coarse:pointer-events-auto pointer-coarse:opacity-100',
            ),
      )}
    >
      {hydrated && createdAt !== undefined && (
        <time
          dateTime={new Date(createdAt).toISOString()}
          className={cn(
            'mr-1 whitespace-nowrap tabular-nums',
            assistant && 'pointer-coarse:hidden',
          )}
        >
          {MESSAGE_TIME.format(createdAt)}
        </time>
      )}

      {!assistant && reply}
      <TooltipButton
        label="Copy"
        size="icon-xs"
        onClick={() => void copyText(text)}
      >
        <CopyIcon />
      </TooltipButton>
      {assistant && reply}
    </div>
  );
}

interface ChatWorkspace {
  openPreview: (url: string, title?: string) => void;
  openTool: (kind: ToolKind, options?: SideChatOptions) => void;
}
export const ChatWorkspaceProvider = createContext<ChatWorkspace | null>(null);

function BrowserPreviewChip({
  part,
}: {
  part: Extract<ToolActivityPart, { type: 'tool-browser' }>;
}) {
  const openPreview = use(ChatWorkspaceProvider)?.openPreview;
  const input = part.input;
  const output = part.state === 'output-available' ? part.output : undefined;
  const error =
    part.state === 'output-error' || part.state === 'output-denied'
      ? 'Preview could not be opened'
      : output && 'error' in output && output.error;

  if (error) {
    return (
      <TraceLine status="error">
        <TraceIcon>
          <TriangleAlertIcon />
        </TraceIcon>
        <TraceTitle>{error}</TraceTitle>
      </TraceLine>
    );
  }

  const loading = part.state !== 'output-available';
  const preview = output && 'url' in output ? output : undefined;
  const url =
    preview?.url ??
    input?.url ??
    (input?.port ? `http://localhost:${input.port}` : '');
  const host = URL.parse(url)?.host;
  const title =
    input?.title?.trim() ||
    (preview?.title !== url && preview?.title) ||
    'Preview';
  const externalUrl =
    preview && 'previewUrl' in preview ? preview.previewUrl : undefined;

  return (
    <div className="my-1">
      <ResultChip
        icon={
          loading ? (
            <Spinner />
          ) : (
            <GlobeIcon className="size-4" strokeWidth={1.75} />
          )
        }
        heading={title}
        detail={host || (loading ? 'Opening…' : url)}
        nativeButton={!externalUrl}
        render={
          externalUrl ? (
            <a
              href={externalUrl}
              role="link"
              target="_blank"
              rel="noopener noreferrer"
            />
          ) : undefined
        }
        disabled={!externalUrl && (loading || !url || !openPreview)}
        onClick={event => {
          if (!openPreview || !url) {
            return;
          }
          if (
            externalUrl &&
            (event.button !== 0 ||
              event.metaKey ||
              event.ctrlKey ||
              event.shiftKey ||
              event.altKey)
          ) {
            return;
          }
          event.preventDefault();
          openPreview(url, title);
        }}
        action={
          externalUrl ? (
            <a
              href={externalUrl}
              target="_blank"
              rel="noopener noreferrer"
              title={`Open ${title} in a new tab`}
              aria-label={`Open ${title} in a new tab`}
              className="relative grid w-11 shrink-0 place-items-center rounded-r-lg text-muted-foreground transition-colors before:absolute before:inset-y-1/5 before:left-0 before:w-px before:bg-border hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none dark:hover:bg-muted"
            >
              <ArrowUpRightIcon className="size-4" />
            </a>
          ) : null
        }
      />
    </div>
  );
}

const AssistantMessagePart = memo(function AssistantMessagePart({
  part,
  busy,
  onSubmit,
}: {
  part: ChatPart;
  busy?: boolean;
  onSubmit?: SubmitUserInput;
}) {
  if (part.type === 'text') {
    return (
      <Bubble variant="ghost">
        <BubbleContent>
          <Markdown mode={part.state === 'streaming' ? 'streaming' : 'static'}>
            {part.text}
          </Markdown>
        </BubbleContent>
      </Bubble>
    );
  }

  if (part.type === 'reasoning') {
    const streaming = part.state === 'streaming';
    return (
      <TraceCollapsible>
        <TraceCollapsibleTrigger>
          <TraceLine status={streaming ? 'running' : undefined}>
            <TraceIcon>
              <ThinkingMark />
            </TraceIcon>
            <TraceTitle>{streaming ? 'Thinking' : 'Thought'}</TraceTitle>
          </TraceLine>
        </TraceCollapsibleTrigger>
        <TraceCollapsibleContent>{part.text}</TraceCollapsibleContent>
      </TraceCollapsible>
    );
  }

  if (part.type === 'data-context-compaction') {
    return (
      <Marker variant="separator">
        <MarkerContent>Conversation compacted</MarkerContent>
      </Marker>
    );
  }

  if (part.type === 'tool-subagent') {
    return <SubagentCall part={part} />;
  }

  if (
    part.type === 'tool-messageSubagent' ||
    part.type === 'tool-stopSubagent'
  ) {
    return <SubagentAction part={part} />;
  }

  if (part.type === 'steering-message') {
    const text = part.parts
      .map(entry => (entry.type === 'text' ? entry.text : ''))
      .join('');
    if (part.id.startsWith('subagent:')) {
      return (
        <SubagentFinished
          threadId={part.id.split(':')[1]}
          report={parseSubagentReport(text)}
        />
      );
    }
    if (part.id.startsWith(BRIEF_PREFIX)) {
      return <SubagentInterrupt text={text} />;
    }
    return (
      <Marker variant="separator">
        <MarkerContent>{steeringLabel(part.id)}</MarkerContent>
      </Marker>
    );
  }

  if (part.type === 'tool-requestUserInput') {
    return <UserInputRequest part={part} busy={busy} onSubmit={onSubmit} />;
  }

  if (part.type === 'file') {
    return <MessageAttachment part={part} />;
  }

  if (part.type === 'tool-browser' && part.input?.action === 'preview') {
    return <BrowserPreviewChip part={part} />;
  }

  if (isToolActivityPart(part)) {
    const step = <ToolActivity part={part} />;
    if (part.type === 'tool-updatePlan' && part.state === 'output-available') {
      const workspace = use(ChatWorkspaceProvider);
      if (workspace) {
        return (
          <Button
            variant="ghost"
            onClick={() => workspace.openTool('progress')}
            className="block h-auto w-full p-0 text-left font-normal"
            aria-label="Open the plan in Progress"
          >
            {step}
          </Button>
        );
      }
    }
    return step;
  }
  return null;
});

function renderSteps(parts: ChatPart[]) {
  return parts.map((part, index) => (
    <AssistantMessagePart
      key={'toolCallId' in part ? part.toolCallId : `${part.type}:${index}`}
      part={part}
    />
  ));
}

function steeringLabel(id: string) {
  if (id.startsWith('image:')) {
    return 'Looking at an image';
  }
  if (id.startsWith('continue:')) {
    return 'Continuing a reply that was cut off';
  }
  if (id.startsWith('incomplete-plan:')) {
    return 'Continuing unfinished plan steps';
  }
  if (id.startsWith('stuck:')) {
    return 'Trying a different approach after repeated failures';
  }
  return 'Note from the harness';
}

function agentActivity(last?: ChatMessage) {
  if (last?.role !== 'assistant') {
    return 'Starting agent';
  }
  const current = last.parts.findLast(
    part =>
      part.type.startsWith('tool-') ||
      part.type === 'text' ||
      part.type === 'reasoning',
  );
  if (
    !current ||
    (current.type === 'reasoning' && current.state === 'streaming')
  ) {
    return 'Thinking';
  }
  if (current.type === 'text') {
    return 'Writing';
  }
  if (
    'state' in current &&
    (current.state === 'input-streaming' || current.state === 'input-available')
  ) {
    return isToolActivityPart(current) ? TOOLS[current.type].doing : 'Working';
  }
  return 'Deciding what to do next';
}

function ChatStatusLine({
  last,
  busy,
  threadId,
  waitingForAnswer,
  startupLabel,
}: {
  last?: ChatMessage;
  busy: boolean;
  threadId?: string;
  waitingForAnswer: boolean;
  startupLabel: string | null;
}) {
  const { working, label: idleLabel } = useThreadStatus(threadId);
  if (busy) {
    const label = startupLabel ?? agentActivity(last);
    return (
      <TraceLine status="running" className="mt-4 text-foreground">
        <TraceIcon>
          {label === 'Thinking' ? <ThinkingMark /> : <WorkingMark />}
        </TraceIcon>
        <TraceTitle>{label}</TraceTitle>
      </TraceLine>
    );
  }
  if (working?.length) {
    return <WaitingOnSubagents subagents={working} />;
  }
  if (last?.role !== 'assistant') {
    return null;
  }
  return (
    <Marker className="mt-4">
      <MarkerContent className="flex items-center gap-2">
        <WaitingDots className="text-chart-3" />
        {waitingForAnswer
          ? 'Waiting for your answer'
          : (idleLabel ?? `${BRAND.name} is waiting for instructions`)}
      </MarkerContent>
    </Marker>
  );
}

interface MessageProps {
  message: ChatMessage;
  busy: boolean;
  onReply?: (message: ChatMessage) => void;
}

const UserMessage = memo(function UserMessage({
  message,
  busy,
  onReply,
}: MessageProps) {
  const [touchActionsOpen, setTouchActionsOpen] = useState(false);
  const attachments = getMessageFiles(message);
  const text = getMessageText(message);
  return (
    <Message align="end" className="group/message pt-5">
      <MessageContent className="gap-1.5 py-2">
        {attachments.length > 0 && (
          <AttachmentGroup className="max-w-full">
            {attachments.map((part, index) => (
              <MessageAttachment
                key={`${message.id}:file:${index}`}
                part={part}
              />
            ))}
          </AttachmentGroup>
        )}
        {message.metadata?.replyTo && (
          <ReplyQuote replyTo={message.metadata.replyTo} />
        )}
        {text && (
          <Bubble
            variant="muted"
            onClick={() => setTouchActionsOpen(open => !open)}
          >
            <BubbleContent>{text}</BubbleContent>
          </Bubble>
        )}
      </MessageContent>
      {!busy && text && (
        <MessageActions
          message={message}
          text={text}
          onReply={onReply}
          touchVisible={touchActionsOpen}
        />
      )}
    </Message>
  );
});

const AssistantMessage = memo(function AssistantMessage({
  projectId,
  message,
  busy,
  onReply,
  reports,
  questions,
}: MessageProps & {
  projectId: string;
  reports?: ReactNode[];
  questions?: { pending: ChatPart[]; submit: SubmitUserInput };
}) {
  const segments = conversationSegments(message.parts);
  const lastText = segments.findLast(
    segment => segment.type === 'part' && segment.part.type === 'text',
  );
  const first =
    reports &&
    segments.find(
      segment => segment.type === 'work' || segment.type === 'part',
    );
  let run: ActivityMarker['data'] | undefined;
  const content: ReactNode[] = [];
  for (const [index, segment] of segments.entries()) {
    if (segment.type === 'run') {
      run = segment.part.data;
    } else if (segment.type === 'pull-request') {
      content.push(
        <PublishedPull
          key={`${segment.runId}:${pullRequestPath(segment.pull)}`}
          pull={segment.pull}
        />,
      );
    } else if (segment.type === 'work') {
      content.push(
        <RunActivity
          key={segment.runId}
          projectId={projectId}
          segment={segment}
          run={run}
          renderParts={renderSteps}
          leading={segment === first ? reports : undefined}
        />,
      );
    } else if (segment.type === 'part') {
      const { part } = segment;
      if (part.type === 'text' && !busy) {
        content.push(
          <div key={`text:${index}`} className="group/reply relative">
            <AssistantMessagePart part={part} />
            <MessageActions
              message={message}
              text={part.text}
              onReply={segment === lastText ? onReply : undefined}
            />
          </div>,
        );
      } else {
        const submit = questions?.pending.includes(part)
          ? questions.submit
          : undefined;
        content.push(
          <AssistantMessagePart
            key={
              'toolCallId' in part ? part.toolCallId : `${part.type}:${index}`
            }
            part={part}
            busy={submit && busy}
            onSubmit={submit}
          />,
        );
      }
    }
  }
  return (
    <Message align="start" className="group/message pt-5">
      <MessageContent className="gap-1.5">
        <div className="flex items-center gap-2 pb-1 font-semibold">
          <BrandMark className="size-5" />
          {BRAND.name}
        </div>
        {first?.type !== 'work' && reports}
        {content}
      </MessageContent>
    </Message>
  );
});

function ReplyQuote({ replyTo }: { replyTo: ReplyTo }) {
  const { scrollToMessage } = useMessageScroller();
  return (
    <Button
      variant="ghost"
      size="xs"
      onClick={() =>
        scrollToMessage(replyTo.messageId, {
          behavior: 'smooth',
          align: 'center',
        })
      }
      className="max-w-[min(100%,28rem)] gap-1.5 self-end text-muted-foreground"
    >
      <ReplyIcon className="size-3 shrink-0" />
      <span className="truncate">{replyTo.text}</span>
    </Button>
  );
}

// A report belongs to the following reply's work, or stands alone if no work followed.
function groupReports(messages: ChatMessage[]) {
  const reports = new Map<string, ReactNode[]>();
  let next: ChatMessage | undefined;
  for (let index = messages.length - 1; index >= 0; index--) {
    const message = messages[index];
    if (message.metadata?.kind !== 'report') {
      next = message;
      continue;
    }
    const report = parseSubagentReport(getMessageText(message));
    if (!report || report.status === 'stopped') {
      continue;
    }
    const id =
      next?.role === 'assistant' &&
      next.parts.some(part => part.type === 'data-activity')
        ? next.id
        : message.id;
    const group = reports.get(id) ?? [];
    group.unshift(
      <SubagentFinished
        key={message.id}
        threadId={message.metadata.subagent?.threadId}
        report={report}
        className={id === message.id ? 'my-1' : undefined}
      />,
    );
    reports.set(id, group);
  }
  return reports;
}

export function ChatMessages({
  projectId,
  initialSnapshot,
  chat,
  onReply,
  readOnly,
}: {
  projectId: string;
  initialSnapshot?: Promise<ProjectChatSnapshot>;
  chat: ReturnType<typeof useThreadChat>;
  readOnly: boolean;
  onReply: (message: ChatMessage) => void;
}) {
  const { loadOlder, loadingOlder, olderError, startupLabel } = chat;
  const scrollTop = useRef(0);
  const initial = initialSnapshot ? use(initialSnapshot) : null;
  const { messages, failedRuns, thread } = initial ?? chat;
  const busy = initial ? initial.run?.status === 'RUNNING' : chat.busy;
  const last = messages.at(-1);
  const parts = !readOnly && last?.role === 'assistant' ? last.parts : [];
  const start = parts.findLastIndex(part => part.type === 'step-start') + 1;
  const pending = parts
    .slice(start)
    .filter(
      part =>
        part.type === 'tool-requestUserInput' &&
        part.state === 'input-available',
    );
  const questions = pending.length
    ? { pending, submit: chat.answer }
    : undefined;
  const failedByMessage = useMemo(
    () => Map.groupBy(failedRuns, run => run.targetMessageId),
    [failedRuns],
  );
  const reports = useMemo(() => groupReports(messages), [messages]);

  return (
    <MessageScrollerProvider autoScroll defaultScrollPosition="end">
      {/* The scrollbar and streaming auto-scroll must share a single viewport. */}
      <MessageScroller>
        <ScrollArea
          className="min-h-0 flex-1"
          viewportProps={{
            render: <MessageScrollerViewport />,
            onScroll: ({ currentTarget }) => {
              const top = currentTarget.scrollTop;
              if (
                top < scrollTop.current &&
                top < 160 &&
                !loadingOlder &&
                !olderError
              ) {
                loadOlder?.();
              }
              scrollTop.current = top;
            },
            style: {
              overflowX: 'hidden',
              scrollbarGutter: 'auto',
              scrollbarWidth: 'none',
            },
          }}
        >
          {loadOlder && (
            <div className="relative z-10 flex h-0 justify-center">
              <Button
                variant="ghost"
                size="xs"
                className="mt-2 text-muted-foreground"
                disabled={loadingOlder}
                onClick={loadOlder}
              >
                {loadingOlder && <Spinner />}
                {olderError
                  ? 'Retry loading earlier messages'
                  : 'Earlier messages'}
              </Button>
            </div>
          )}
          {/* Give short pages enough scroll range to detect a swipe up and anchor the first prepend. */}
          <MessageScrollerContent
            className={cn(
              'mx-auto w-full max-w-177 gap-0 px-4 pt-4 pb-10',
              loadOlder && 'min-h-[calc(100%+1px)] pt-9',
            )}
          >
            {messages.map(message => {
              const props = {
                message,
                busy: busy && message === last,
                onReply: readOnly ? undefined : onReply,
              };
              const group = reports.get(message.id);
              return (
                <MessageScrollerItem
                  key={message.id}
                  messageId={message.id}
                  data-message-id={message.id}
                  className={
                    messages.length === 1
                      ? '[content-visibility:visible]'
                      : undefined
                  }
                >
                  {message.metadata?.kind === 'report' ? (
                    group
                  ) : message.role === 'user' ? (
                    <UserMessage {...props} />
                  ) : (
                    <AssistantMessage
                      {...props}
                      projectId={projectId}
                      reports={group}
                      questions={message === last ? questions : undefined}
                    />
                  )}
                  {failedByMessage.get(message.id)?.map(run => (
                    <FailedRunActivity
                      key={run.id}
                      projectId={projectId}
                      run={run}
                      renderParts={renderSteps}
                    />
                  ))}
                </MessageScrollerItem>
              );
            })}
            <ChatStatusLine
              last={last}
              waitingForAnswer={pending.length > 0}
              busy={busy}
              threadId={thread?.id}
              startupLabel={startupLabel}
            />
          </MessageScrollerContent>
        </ScrollArea>
        <MessageScrollerButton />
      </MessageScroller>
    </MessageScrollerProvider>
  );
}
