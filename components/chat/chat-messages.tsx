import Image from 'next/image';
import { createContext, Fragment, memo, use, useMemo, useState } from 'react';
import type { FileUIPart } from 'ai';
import {
  ArrowUpRightIcon,
  CopyIcon,
  FileIcon,
  GlobeIcon,
  MessageCircleQuestionIcon,
  ReplyIcon,
  TriangleAlertIcon,
} from 'lucide-react';
import { toast } from 'sonner';

import type { ReplyTo } from '@/ai/message/metadata';
import { parseSubagentReport } from '@/ai/subagent-report';
import type { UserInputResponse } from '@/ai/tools/request-user-input';
import {
  TOOLS,
  getToolActivityLabel,
  getToolFailureMessage,
  isToolActivityPart,
  type ToolActivityPart,
} from '@/components/chat/tool-activity';
import { FailedRunActivity, WorkGroup } from '@/components/chat/run-activity';
import {
  ThinkingMark,
  WaitingDots,
  WorkingMark,
} from '@/components/common/glyphs';
import { Button } from '@/components/ui/button';
import { TooltipButton } from '@/components/common/tooltip-button';
import { Markdown } from '@/components/chat/markdown';
import {
  SubagentCall,
  SubagentFinished,
  SubagentInterrupt,
  SubagentMessageCall,
  SubagentStopCall,
  useWorkingSubagents,
  WaitingOnSubagents,
} from '@/components/chat/subagents';
import { Alert, AlertDescription } from '@/components/ui/alert';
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
import {
  CodeBlock,
  CodeBlockActions,
  CodeBlockContent,
} from '@/components/ui/code-block';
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
import {
  Questionnaire,
  QuestionnaireActions,
  QuestionnaireChoice,
  QuestionnaireChoiceDescription,
  QuestionnaireChoices,
  QuestionnaireDescription,
  QuestionnaireInput,
  QuestionnaireItem,
  QuestionnaireNext,
  QuestionnairePrevious,
  QuestionnaireProgress,
  QuestionnaireSubmit,
  QuestionnaireTitle,
} from '@/components/ui/questionnaire';
import {
  TraceCollapsible,
  TraceCollapsibleContent,
  TraceCollapsibleTrigger,
  TraceIcon,
  TraceLine,
  TraceTitle,
} from '@/components/ui/trace';
import { Spinner } from '@/components/ui/spinner';
import { BRAND } from '@/lib/brand';
import { BrandMark } from '@/components/common/logo';
import { pullRequestPath } from '@/lib/github/pull-request-review';
import { ResultChip } from '@/components/common/result-chip';
import { PublishedPull } from '@/components/chat/published-pull';
import {
  conversationSegments,
  type ChatPart,
  type ConversationSegment,
} from '@/lib/project-chat/activity';
import { getMessageFiles, getMessageText } from '@/lib/project-chat/message';
import {
  BRIEF_PREFIX,
  type ProjectChatMessage as ChatMessage,
  type FailedChatRun,
} from '@/lib/project-chat/protocol';
import { cn, errorMessage } from '@/lib/utils';

type FilePart = Extract<ChatPart, FileUIPart>;

type UserInputPart = Extract<ChatPart, { type: 'tool-requestUserInput' }>;
type SubmitUserInput = (
  toolCallId: string,
  output: UserInputResponse,
) => void | PromiseLike<void>;

type ChatMessagesProps = {
  projectId: string;
  /** The thread shown, for "Waiting on …" its subagents. */
  threadId?: string;
  /** What the status line says once the agent is idle. */
  idleLabel?: string;
  failedRuns: FailedChatRun[];
  messages: ChatMessage[];
  busy: boolean;
  onSubmitUserInput: SubmitUserInput;
  /** Quotes a message into the composer; left out where you can't write. */
  onReply?: (message: ChatMessage) => void;
};

const MessageAttachment = memo(function MessageAttachment({
  part,
}: {
  part: FilePart;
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

/**
 * A message's toolbar: on desktop hover it floats above your bubble (right) or the agent's reply
 * text (left) with timestamp, reply and copy. On touch screens (`pointer-coarse`), assistant
 * replies show subtle borderless icons underneath the text and user bubbles stay uncluttered until
 * tapped.
 */
function MessageActions({
  message,
  text,
  onReply,
  touchVisible = false,
}: {
  message: ChatMessage;
  /** What Copy copies: the user's message, or one block of the reply's text. */
  text: string;
  onReply?: (message: ChatMessage) => void;
  touchVisible?: boolean;
}) {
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
      {createdAt !== undefined && (
        // The viewer's locale and time zone, which the server can't know.
        <time
          dateTime={new Date(createdAt).toISOString()}
          suppressHydrationWarning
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

/** What the chat can open in the session's side pane: a browser preview, or the Progress tab. */
type ChatWorkspace = {
  openPreview: (url: string, title?: string) => void;
  openProgress: () => void;
};
const ChatWorkspaceContext = createContext<ChatWorkspace | null>(null);

export const ChatWorkspaceProvider = ChatWorkspaceContext.Provider;

const AnswerContext = createContext<{
  latestStep: ChatPart[];
  busy: boolean;
  onSubmit: SubmitUserInput;
}>({
  latestStep: [],
  busy: false,
  onSubmit: () => undefined,
});

/** The agent's questions, one at a time, with keyboard shortcuts for the choices. */
const UserInputRequest = memo(function UserInputRequest({
  part,
}: {
  part: UserInputPart;
}) {
  const { busy, latestStep, onSubmit } = use(AnswerContext);
  const [submitting, setSubmitting] = useState(false);

  if (part.state === 'output-available') {
    const count = part.output.answers.length;
    return (
      <TraceCollapsible>
        <TraceCollapsibleTrigger>
          <TraceLine>
            <TraceIcon>
              <MessageCircleQuestionIcon />
            </TraceIcon>
            <TraceTitle>
              Answered {count === 1 ? 'a question' : `${count} questions`}
            </TraceTitle>
          </TraceLine>
        </TraceCollapsibleTrigger>
        <TraceCollapsibleContent className="flex flex-col gap-1 text-sm">
          {part.output.answers.map(answer => {
            const question = part.input.questions.find(
              item => item.id === answer.questionId,
            );
            const option = question?.options?.find(
              item => item.id === answer.selectedOptionId,
            );
            return (
              <p key={answer.questionId}>
                <span>{question?.header || answer.questionId}:</span>{' '}
                <span className="text-foreground">
                  {answer.text || option?.label || answer.selectedOptionId}
                </span>
              </p>
            );
          })}
        </TraceCollapsibleContent>
      </TraceCollapsible>
    );
  }

  if (part.state === 'output-error' || part.state === 'output-denied') {
    return (
      <TraceLine status="error">
        <TraceIcon>
          <TriangleAlertIcon />
        </TraceIcon>
        <TraceTitle>Could not submit the answer</TraceTitle>
      </TraceLine>
    );
  }

  if (part.state !== 'input-available') {
    return (
      <TraceLine status="running">
        <TraceIcon>
          <MessageCircleQuestionIcon />
        </TraceIcon>
        <TraceTitle>Preparing a question</TraceTitle>
      </TraceLine>
    );
  }

  if (!latestStep.includes(part)) {
    return (
      <TraceLine>
        <TraceIcon>
          <MessageCircleQuestionIcon />
        </TraceIcon>
        <TraceTitle>Question no longer active</TraceTitle>
      </TraceLine>
    );
  }
  const questions = part.input.questions;
  // Each question's answer: a choice (an option id), or what was typed in its box.
  const submit = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (submitting || busy) {
      return;
    }
    const inputs = Array.from(event.currentTarget.elements).filter(
      (el): el is HTMLInputElement => el instanceof HTMLInputElement,
    );
    const answers = questions.map(question => {
      const fields = inputs.filter(input => input.name === question.id);
      const option = fields.find(
        input => input.type === 'radio' && input.checked,
      )?.value;
      const text = fields.find(input => input.type === 'text')?.value.trim();
      return {
        questionId: question.id,
        ...(text ? { text } : option ? { selectedOptionId: option } : {}),
      };
    });
    setSubmitting(true);
    try {
      await onSubmit(part.toolCallId, { answers });
    } catch (error) {
      toast.error(errorMessage(error, 'Failed to submit answer'));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Questionnaire
      onSubmit={submit}
      shortcuts="numbers"
      items={questions.map(question => ({
        name: question.id,
        required: true,
        choices: question.options?.map(option => ({ value: option.id })),
      }))}
      className="my-2 rounded-xl border bg-card p-4"
    >
      {questions.length > 1 && <QuestionnaireProgress />}
      {questions.map(question => (
        <QuestionnaireItem
          key={question.id}
          name={question.id}
          required
          disabled={submitting || busy}
        >
          <QuestionnaireTitle>{question.question}</QuestionnaireTitle>
          <QuestionnaireDescription>{question.header}</QuestionnaireDescription>
          {question.options && (
            <QuestionnaireChoices>
              {question.options.map(option => (
                <QuestionnaireChoice key={option.id} value={option.id}>
                  {option.label}
                  {option.description && (
                    <QuestionnaireChoiceDescription>
                      {option.description}
                    </QuestionnaireChoiceDescription>
                  )}
                </QuestionnaireChoice>
              ))}
            </QuestionnaireChoices>
          )}
          {question.allowFreeText && (
            <QuestionnaireInput
              maxLength={2000}
              placeholder={
                question.options
                  ? 'Or describe another choice…'
                  : 'Your answer…'
              }
            />
          )}
        </QuestionnaireItem>
      ))}
      <QuestionnaireActions>
        <span />
        {questions.length > 1 && <QuestionnairePrevious />}
        {questions.length > 1 && <QuestionnaireNext />}
        <QuestionnaireSubmit disabled={submitting || busy}>
          {submitting ? 'Submitting…' : 'Continue'}
        </QuestionnaireSubmit>
      </QuestionnaireActions>
    </Questionnaire>
  );
});

/** A shell command's output, under its trace line. */
function ShellOutput({
  part,
  error,
}: {
  part: Extract<ToolActivityPart, { type: 'tool-shell' }>;
  error: string | null;
}) {
  const input = part.input;
  const output = part.state === 'output-available' ? part.output : undefined;
  const text = [
    input?.command ? `$ ${input.command}` : '',
    output && 'output' in output ? output.output.trim() : '',
    error,
  ]
    .filter(Boolean)
    .join('\n\n');
  return (
    <CodeBlock
      size="sm"
      variant={error ? 'destructive' : 'default'}
      className="max-h-72"
    >
      <CodeBlockActions>
        <TooltipButton
          label="Copy shell output"
          size="icon-xs"
          onClick={() => void copyText(text)}
        >
          <CopyIcon />
        </TooltipButton>
      </CodeBlockActions>
      <CodeBlockContent wrap className="text-xs">
        {text}
      </CodeBlockContent>
    </CodeBlock>
  );
}

function BrowserPreviewChip({
  part,
}: {
  part: Extract<ToolActivityPart, { type: 'tool-browser' }>;
}) {
  const openPreview = use(ChatWorkspaceContext)?.openPreview;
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
}: {
  part: ChatPart;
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

  if (part.type === 'tool-messageSubagent') {
    return <SubagentMessageCall part={part} />;
  }

  if (part.type === 'tool-stopSubagent') {
    return <SubagentStopCall part={part} />;
  }

  if (part.type === 'steering-message') {
    const text = part.parts
      .map(entry => (entry.type === 'text' ? entry.text : ''))
      .join('');
    if (part.id.startsWith('subagent:')) {
      return <SubagentFinished threadId={part.id.split(':')[1]} text={text} />;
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
    return <UserInputRequest part={part} />;
  }

  if (part.type === 'tool-browser' && part.input?.action === 'preview') {
    return <BrowserPreviewChip part={part} />;
  }

  if (isToolActivityPart(part)) {
    const outputError = getToolFailureMessage(part);
    const failed =
      part.state === 'output-error' ||
      part.state === 'output-denied' ||
      outputError !== null;
    const complete = part.state === 'output-available' && !outputError;
    const state = failed ? 'error' : complete ? 'complete' : 'loading';
    const Icon = TOOLS[part.type].icon;
    const line = (
      <TraceLine
        status={
          state === 'loading'
            ? 'running'
            : state === 'error'
              ? 'error'
              : undefined
        }
      >
        <TraceIcon>
          <Icon />
        </TraceIcon>
        <TraceTitle>{getToolActivityLabel(part, state)}</TraceTitle>
      </TraceLine>
    );
    // A command opens to its output; a browser screenshot opens to its image; another failed step opens to its error.
    if (
      part.type === 'tool-shell' &&
      (part.state === 'output-available' || part.state === 'output-error')
    ) {
      return (
        <TraceCollapsible>
          <TraceCollapsibleTrigger>{line}</TraceCollapsibleTrigger>
          <TraceCollapsibleContent className="pl-3">
            <ShellOutput part={part} error={outputError} />
          </TraceCollapsibleContent>
        </TraceCollapsible>
      );
    }

    if (
      (part.type === 'tool-browser' || part.type === 'tool-readFile') &&
      part.state === 'output-available'
    ) {
      const output = part.output as
        | {
            imageUrl?: string;
            url?: string;
            path?: string;
            width?: number;
            height?: number;
          }
        | undefined;
      if (output?.imageUrl) {
        return (
          <TraceCollapsible>
            <TraceCollapsibleTrigger>{line}</TraceCollapsibleTrigger>
            <TraceCollapsibleContent className="pl-3 pt-1.5">
              <a
                href={output.imageUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="block max-w-md overflow-hidden rounded-lg border border-border/80 bg-muted/20 shadow-xs"
              >
                <Image
                  src={output.imageUrl}
                  alt={
                    output.url
                      ? `Screenshot of ${output.url}`
                      : output.path
                        ? `Image ${output.path}`
                        : 'Browser screenshot'
                  }
                  width={output.width || 1280}
                  height={output.height || 800}
                  unoptimized
                  className="h-auto w-full object-contain"
                />
              </a>
            </TraceCollapsibleContent>
          </TraceCollapsible>
        );
      }
    }

    if (part.type === 'tool-updatePlan' && complete) {
      return <PlanStep line={line} />;
    }

    if (outputError) {
      return (
        <TraceCollapsible>
          <TraceCollapsibleTrigger>{line}</TraceCollapsibleTrigger>
          <TraceCollapsibleContent className="text-xs whitespace-pre-wrap text-destructive">
            {outputError}
          </TraceCollapsibleContent>
        </TraceCollapsible>
      );
    }
    return line;
  }

  return null;
});

/** A plan update that opens the plan in the Progress tab, where the session has one. */
function PlanStep({ line }: { line: React.ReactNode }) {
  const openProgress = use(ChatWorkspaceContext)?.openProgress;
  if (!openProgress) {
    return line;
  }
  return (
    <Button
      variant="ghost"
      onClick={openProgress}
      className="block h-auto w-full p-0 text-left font-normal"
      aria-label="Open the plan in Progress"
    >
      {line}
    </Button>
  );
}

/** A run's steps, as its disclosure shows them. */
function renderSteps(parts: ChatPart[]) {
  return parts.map((part, index) => (
    <AssistantMessagePart
      key={'toolCallId' in part ? part.toolCallId : `${part.type}:${index}`}
      part={part}
    />
  ));
}

/** What a message the harness added to a run was for (its id is set in ai/agent.ts). */
function steeringLabel(id: string) {
  if (id === 'completion-check') {
    return 'Checking the work before finishing';
  }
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

/** One line under the conversation saying what the agent is doing, or that it is waiting. */
function ChatStatusLine({
  messages,
  busy,
  threadId,
  idleLabel,
}: {
  messages: ChatMessage[];
  busy: boolean;
  threadId?: string;
  idleLabel?: string;
}) {
  const working = useWorkingSubagents(threadId);
  const { latestStep } = use(AnswerContext);
  const last = messages.at(-1);
  if (busy) {
    const parts = last?.role === 'assistant' ? last.parts : [];
    const current = parts.findLast(
      part =>
        part.type.startsWith('tool-') ||
        part.type === 'text' ||
        part.type === 'reasoning',
    );
    const running =
      current &&
      'state' in current &&
      (current.state === 'input-streaming' ||
        current.state === 'input-available');
    let label = 'Deciding what to do next';
    if (last?.role !== 'assistant') {
      label = 'Starting agent';
    } else if (parts.at(-1)?.type === 'data-activity' && !current) {
      label = 'Preparing workspace';
    } else if (current?.type === 'reasoning' && current.state === 'streaming') {
      label = 'Thinking';
    } else if (current?.type === 'text') {
      label = 'Writing';
    } else if (running) {
      label = isToolActivityPart(current)
        ? TOOLS[current.type].doing
        : 'Working';
    }
    return (
      <TraceLine status="running" className="mt-4 text-foreground">
        <TraceIcon>
          {label === 'Thinking' ? <ThinkingMark /> : <WorkingMark />}
        </TraceIcon>
        <TraceTitle>{label}</TraceTitle>
      </TraceLine>
    );
  }
  // The agent's turn ended, but subagents it started are still at work: their reports will wake it.
  if (working.length) {
    return <WaitingOnSubagents subagents={working} />;
  }
  if (last?.role !== 'assistant') {
    return null;
  }
  const awaitingAnswer = latestStep.some(
    part =>
      part.type === 'tool-requestUserInput' && part.state === 'input-available',
  );
  return (
    <Marker className="mt-4">
      <MarkerContent className="flex items-center gap-2">
        <WaitingDots className="text-chart-3" />
        {awaitingAnswer
          ? 'Waiting for your answer'
          : (idleLabel ?? `${BRAND.name} is waiting for instructions`)}
      </MarkerContent>
    </Marker>
  );
}

const ChatMessageItem = memo(function ChatMessageItem({
  projectId,
  message,
  showActions,
  onReply,
  reports,
  absorbed,
}: {
  projectId: string;
  message: ChatMessage;
  showActions: boolean;
  onReply?: (message: ChatMessage) => void;
  /** Subagent reports that woke this reply's run: shown first among its steps. */
  reports?: ChatMessage[];
  /** A report shown inside the reply it woke, so not here. */
  absorbed?: boolean;
}) {
  const isUserMessage = message.role === 'user';
  const [touchActionsOpen, setTouchActionsOpen] = useState(false);
  // The reply's runs, step groups and text, worked out once per change of this message.
  const segments = useMemo(
    () => (isUserMessage ? [] : conversationSegments(message.parts)),
    [isUserMessage, message.parts],
  );
  const report =
    isUserMessage && message.metadata?.kind === 'report'
      ? message.metadata.subagent
      : undefined;
  if (report && absorbed) {
    return null;
  }
  if (report) {
    return (
      <SubagentFinished
        threadId={report.threadId}
        text={getMessageText(message)}
        className="my-1"
      />
    );
  }
  const attachments = isUserMessage ? getMessageFiles(message) : [];
  const text = isUserMessage ? getMessageText(message) : '';

  return (
    // The space above each message keeps them apart and holds its toolbar.
    <Message
      align={isUserMessage ? 'end' : 'start'}
      className="group/message pt-5"
    >
      <MessageContent className={cn('gap-1.5', isUserMessage && 'py-2')}>
        {isUserMessage ? (
          <>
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
          </>
        ) : (
          <>
            <div className="flex items-center gap-2 pb-1 font-semibold">
              <BrandMark className="size-5" />
              {BRAND.name}
            </div>
            <ReplySegments
              projectId={projectId}
              message={message}
              segments={segments}
              showActions={showActions}
              onReply={onReply}
              reports={reports}
            />
          </>
        )}
      </MessageContent>
      {showActions && isUserMessage && text && (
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

/**
 * A reply in order: each group of steps behind its own "Working" line, each block of text with its own
 * toolbar (Copy copies that block; Reply sits on the last one).
 */
function ReplySegments({
  projectId,
  message,
  segments,
  showActions,
  onReply,
  reports,
}: {
  projectId: string;
  message: ChatMessage;
  segments: ConversationSegment[];
  showActions: boolean;
  onReply?: (message: ChatMessage) => void;
  reports?: ChatMessage[];
}) {
  const runs = new Map<
    string,
    Extract<ConversationSegment, { type: 'run' }>['activity']
  >();
  for (const segment of segments) {
    if (segment.type === 'run') {
      runs.set(segment.activity.runId, segment.activity);
    }
  }
  const lastText = segments.findLastIndex(
    segment => segment.type === 'part' && segment.part.type === 'text',
  );
  // The reports that woke the run go first among its first steps, or above the reply when it opens with text.
  const firstShown = segments.findIndex(
    segment => segment.type === 'work' || segment.type === 'part',
  );
  const reportsInGroup =
    Boolean(reports?.length) && segments[firstShown]?.type === 'work';
  const waking = reports?.length ? <WakingReports reports={reports} /> : null;

  return (
    <>
      {!reportsInGroup && waking}
      {segments.map((segment, index) => {
        if (segment.type === 'run' || segment.type === 'data') {
          return null;
        }
        if (segment.type === 'pull-request') {
          const { runId, pull } = segment;
          return (
            <PublishedPull
              key={`${runId}:${pullRequestPath(pull)}`}
              pull={pull}
            />
          );
        }
        if (segment.type === 'work') {
          const run = runs.get(segment.runId);
          return (
            <WorkGroup
              key={`${segment.runId}:${segment.group}`}
              projectId={projectId}
              segment={segment}
              run={run}
              renderParts={renderSteps}
              leading={
                reportsInGroup && index === firstShown ? waking : undefined
              }
            />
          );
        }
        const { part } = segment;
        if (part.type !== 'text' || !showActions) {
          return (
            <AssistantMessagePart key={`${part.type}:${index}`} part={part} />
          );
        }
        // Each block's toolbar sits on its own text, not over the steps above it.
        return (
          <div key={`text:${index}`} className="group/reply relative">
            <AssistantMessagePart part={part} />
            <MessageActions
              message={message}
              text={part.text}
              onReply={index === lastText ? onReply : undefined}
            />
          </div>
        );
      })}
    </>
  );
}

/** Above your message: the one it replies to. Jumps to it when it's still in the conversation. */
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

/** The subagent reports that woke a run, at the top of its steps. */
function WakingReports({ reports }: { reports: ChatMessage[] }) {
  return reports.map(report => (
    <SubagentFinished
      key={report.id}
      threadId={report.metadata?.subagent?.threadId}
      text={getMessageText(report)}
    />
  ));
}

/**
 * Subagent reports that woke the agent belong to the reply they woke: each reply gets the reports
 * just before it, and those reports aren't shown on their own. A report whose reply hasn't started
 * yet shows on its own until it does.
 */
function groupWakingReports(messages: ChatMessage[]) {
  const byReply = new Map<string, ChatMessage[]>();
  const absorbed = new Set<string>();
  let pending: ChatMessage[] = [];
  for (const message of messages) {
    if (message.role === 'user' && message.metadata?.kind === 'report') {
      pending.push(message);
      continue;
    }
    if (
      message.role === 'assistant' &&
      pending.length &&
      message.parts.some(part => part.type === 'data-activity')
    ) {
      for (const report of pending) {
        absorbed.add(report.id);
      }
      // A stopped subagent's report shows nothing (its "Stopped …" step says it).
      const shown = pending.filter(
        report =>
          parseSubagentReport(getMessageText(report))?.status !== 'stopped',
      );
      if (shown.length) {
        byReply.set(message.id, shown);
      }
    }
    pending = [];
  }
  return { byReply, absorbed };
}

export const ChatMessages = memo(function ChatMessages({
  projectId,
  threadId,
  idleLabel,
  failedRuns,
  messages,
  busy,
  onSubmitUserInput,
  onReply,
}: ChatMessagesProps) {
  const answers = useMemo(() => {
    const last = messages.at(-1);
    const parts = onReply && last?.role === 'assistant' ? last.parts : [];
    const latestStep = parts.slice(
      parts.findLastIndex(part => part.type === 'step-start') + 1,
    );
    return { latestStep, busy, onSubmit: onSubmitUserInput };
  }, [messages, onReply, busy, onSubmitUserInput]);

  const failedByMessage = useMemo(() => {
    const byMessage = new Map<string, FailedChatRun[]>();
    for (const run of failedRuns) {
      byMessage.set(run.targetMessageId, [
        ...(byMessage.get(run.targetMessageId) ?? []),
        run,
      ]);
    }
    return byMessage;
  }, [failedRuns]);
  const waking = useMemo(() => groupWakingReports(messages), [messages]);

  return (
    <AnswerContext value={answers}>
      <MessageScrollerProvider autoScroll defaultScrollPosition="end">
        {/* The scrollbar and streaming auto-scroll must share a single viewport. */}
        <MessageScroller>
          <ScrollArea
            className="min-h-0 flex-1"
            viewportProps={{
              render: <MessageScrollerViewport />,
              style: {
                overflowX: 'hidden',
                scrollbarGutter: 'auto',
                scrollbarWidth: 'none',
              },
            }}
          >
            <MessageScrollerContent className="mx-auto w-full max-w-177 gap-0 px-4 pt-4 pb-10">
              {messages.map((message, index) => (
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
                  <ChatMessageItem
                    projectId={projectId}
                    message={message}
                    showActions={!busy || index !== messages.length - 1}
                    onReply={onReply}
                    reports={waking.byReply.get(message.id)}
                    absorbed={waking.absorbed.has(message.id)}
                  />

                  {failedByMessage.get(message.id)?.map(run => (
                    <Fragment key={run.id}>
                      <div className="my-2">
                        <FailedRunActivity
                          projectId={projectId}
                          run={run}
                          renderParts={renderSteps}
                        />
                      </div>
                      {run.error && (
                        <Alert
                          variant={
                            run.status === 'STOPPED' ? 'default' : 'destructive'
                          }
                          className="mb-2"
                        >
                          <TriangleAlertIcon />
                          <AlertDescription>{run.error}</AlertDescription>
                        </Alert>
                      )}
                    </Fragment>
                  ))}
                </MessageScrollerItem>
              ))}
              <ChatStatusLine
                messages={messages}
                busy={busy}
                threadId={threadId}
                idleLabel={idleLabel}
              />
            </MessageScrollerContent>
          </ScrollArea>
          <MessageScrollerButton />
        </MessageScroller>
      </MessageScrollerProvider>
    </AnswerContext>
  );
});
