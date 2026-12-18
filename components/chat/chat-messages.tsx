import Link from "next/link";
import Image from "next/image";
import {
  createContext,
  Fragment,
  memo,
  use,
  useCallback,
  useMemo,
  useState,
} from "react";
import type { FileUIPart } from "ai";
import {
  ArrowUpRightIcon,
  BotIcon,
  CopyIcon,
  FileIcon,
  FilePenIcon,
  FileTextIcon,
  FolderSearchIcon,
  GitPullRequestIcon,
  GlobeIcon,
  ListChecksIcon,
  MessageCircleQuestionIcon,
  MessageSquareIcon,
  NotebookPenIcon,
  ReplyIcon,
  SearchIcon,
  SquareIcon,
  SquareTerminalIcon,
  TriangleAlertIcon,
  type LucideIcon,
} from "lucide-react";
import { toast } from "sonner";

import type { ReplyTo } from "@/ai/message/metadata";
import { parseSubagentReport } from "@/ai/subagent-report";
import type { UserInputResponse } from "@/ai/tools/request-user-input";
import { FailedRunActivity, WorkGroup } from "@/components/chat/run-activity";
import {
  ThinkingMark,
  WaitingDots,
  WorkingMark,
} from "@/components/common/glyphs";
import { Button } from "@/components/ui/button";
import { TooltipButton } from "@/components/common/tooltip-button";
import { Markdown } from "@/components/chat/markdown";
import {
  SubagentCall,
  type SubagentCallPart,
  SubagentFinished,
  SubagentInterrupt,
  SubagentMessageCall,
  type MessageSubagentPart,
  SubagentStopCall,
  type StopSubagentPart,
  useWorkingSubagents,
  WaitingOnSubagents,
} from "@/components/chat/subagents";
import { Alert, AlertDescription } from "@/components/ui/alert";
import {
  Attachment,
  AttachmentContent,
  AttachmentDescription,
  AttachmentGroup,
  AttachmentMedia,
  AttachmentTitle,
  AttachmentTrigger,
} from "@/components/ui/attachment";
import { Bubble, BubbleContent } from "@/components/ui/bubble";
import {
  CodeBlock,
  CodeBlockActions,
  CodeBlockContent,
  CodeBlockCopyButton,
} from "@/components/ui/code-block";
import { Marker, MarkerContent } from "@/components/ui/marker";
import { Message, MessageContent } from "@/components/ui/message";
import {
  MessageScroller,
  MessageScrollerButton,
  MessageScrollerContent,
  MessageScrollerItem,
  MessageScrollerProvider,
  MessageScrollerViewport,
  useMessageScroller,
} from "@/components/ui/message-scroller";
import { ScrollArea } from "@/components/ui/scroll-area";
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
} from "@/components/ui/questionnaire";
import {
  TraceCollapsible,
  TraceCollapsibleContent,
  TraceCollapsibleTrigger,
  TraceIcon,
  TraceLine,
  TraceTitle,
} from "@/components/ui/trace";
import { Spinner } from "@/components/ui/spinner";
import { BRAND } from "@/lib/brand";
import { BrandMark } from "@/components/common/logo";
import {
  parsePullRequestInput,
  pullRequestPath,
} from "@/lib/github/pull-request-review";
import { PublishedPull } from "@/components/chat/published-pull";
import type { SessionPullRequest } from "@/lib/sessions/session-types";
import {
  conversationSegments,
  type ConversationSegment,
} from "@/lib/project-chat/activity";
import {
  getMessageFiles,
  getMessageText,
  isImageMediaType,
} from "@/lib/project-chat/message";
import {
  BRIEF_PREFIX,
  type ProjectChatMessage as ChatMessage,
  type FailedChatRun,
} from "@/lib/project-chat/protocol";
import { cn, errorMessage } from "@/lib/utils";

type ChatMessagePart = ChatMessage["parts"][number];
type FilePart = Extract<ChatMessagePart, FileUIPart>;
/** The agent's tools as a run's steps show them: an icon, and what the status line says while one runs. */
const TOOLS = {
  "tool-shell": { icon: SquareTerminalIcon, doing: "Running a command" },
  "tool-readFile": { icon: FileTextIcon, doing: "Reading files" },
  "tool-editFile": { icon: FilePenIcon, doing: "Editing files" },
  "tool-writeFile": { icon: FilePenIcon, doing: "Writing files" },
  "tool-searchCode": { icon: SearchIcon, doing: "Searching the code" },
  "tool-findFiles": { icon: FolderSearchIcon, doing: "Finding files" },
  "tool-fetchUrl": { icon: GlobeIcon, doing: "Reading a web page" },
  "tool-subagent": { icon: BotIcon, doing: "Starting a subagent" },
  "tool-messageSubagent": {
    icon: MessageSquareIcon,
    doing: "Messaging a subagent",
  },
  "tool-stopSubagent": { icon: SquareIcon, doing: "Stopping a subagent" },
  "tool-remember": { icon: NotebookPenIcon, doing: "Updating memory" },
  "tool-updatePlan": { icon: ListChecksIcon, doing: "Updating the plan" },
  "tool-openPullRequest": {
    icon: GitPullRequestIcon,
    doing: "Opening a pull request",
  },
  "tool-webSearch": { icon: GlobeIcon, doing: "Searching the web" },
  "tool-browser": { icon: GlobeIcon, doing: "Using the browser" },
} satisfies Record<string, { icon: LucideIcon; doing: string }>;
type ToolActivityPart = Extract<ChatMessagePart, { type: keyof typeof TOOLS }>;
type UserInputPart = Extract<
  ChatMessagePart,
  { type: "tool-requestUserInput" }
>;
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

function isToolActivityPart(part: ChatMessagePart): part is ToolActivityPart {
  return part.type in TOOLS;
}

function shortPath(path: unknown) {
  return typeof path === "string"
    ? path.replace(/^\/workspace\//, "")
    : "a file";
}

function getToolFailureMessage(part: ToolActivityPart) {
  if (part.state === "output-error") return part.errorText;
  if (part.state !== "output-available") return null;
  const output: unknown = part.output;
  if (typeof output !== "object" || output === null) return null;
  if (
    "error" in output &&
    typeof output.error === "object" &&
    output.error !== null &&
    "message" in output.error &&
    typeof output.error.message === "string"
  ) {
    return output.error.message.split("\n").slice(-3).join("\n");
  }
  if (
    part.type === "tool-shell" &&
    "exitCode" in output &&
    output.exitCode !== 0
  ) {
    return "timedOut" in output && output.timedOut
      ? "Timed out"
      : `Exited with code ${String(output.exitCode)}`;
  }
  return null;
}

type StepState = "loading" | "complete" | "error";

/** "Reading" while it runs, "Read" once done, "Could not read" if it failed. */
function verb(
  state: StepState,
  loading: string,
  complete: string,
  error: string,
) {
  return state === "loading"
    ? loading
    : state === "complete"
      ? complete
      : error;
}

function text(value: unknown, fallback: string) {
  return typeof value === "string" ? value : fallback;
}

function getToolActivityLabel(part: ToolActivityPart, state: StepState) {
  const input = part.input as Record<string, unknown> | undefined;
  if (
    part.state === "output-available" &&
    (part.type === "tool-browser" || part.type === "tool-readFile")
  ) {
    const failure =
      part.output && typeof part.output === "object" && "error" in part.output
        ? part.output.error
        : null;
    if (typeof failure === "object" && failure?.code === "IMAGE_SAVE_FAILED") {
      return part.type === "tool-browser"
        ? "Could not save screenshot"
        : `Could not save image ${shortPath(input?.path)}`;
    }
  }
  switch (part.type) {
    case "tool-shell": {
      const command = text(input?.command, "a command").split("\n")[0];
      return (
        <>
          {verb(state, "Running", "Ran", "Ran")}{" "}
          <code className="font-mono text-sm">
            {command.length > 120 ? `${command.slice(0, 120)}…` : command}
          </code>
        </>
      );
    }
    case "tool-readFile":
      return `${verb(state, "Reading", "Read", "Could not read")} ${shortPath(input?.path)}`;
    case "tool-editFile":
      return `${verb(state, "Editing", "Edited", "Could not edit")} ${shortPath(input?.path)}`;
    case "tool-writeFile":
      return `${verb(state, "Writing", "Wrote", "Could not write")} ${shortPath(input?.path)}`;
    case "tool-searchCode":
      return `${verb(state, "Searching for", "Searched for", "Search failed for")} ${typeof input?.pattern === "string" ? `“${input.pattern}”` : "code"}`;
    case "tool-findFiles":
      return `${verb(state, "Finding", "Found", "Could not find")} ${typeof input?.pattern === "string" ? `“${input.pattern}”` : "files"}`;
    case "tool-fetchUrl":
      return `${verb(state, "Reading", "Read", "Could not read")} ${typeof input?.url === "string" ? input.url.replace(/^https?:\/\//, "").slice(0, 80) : "a page"}`;
    case "tool-subagent": {
      const title = text(input?.title, "");
      return `${verb(state, "Starting a subagent", "Started a subagent", "Could not start a subagent")}${title ? `: ${title}` : ""}`;
    }
    case "tool-messageSubagent":
      return `${verb(state, "Messaging", "Messaged", "Could not message")} ${text(input?.id, "a subagent").replace(/^subagent-/, "Subagent ")}`;
    case "tool-stopSubagent":
      return `${verb(state, "Stopping", "Stopped", "Could not stop")} ${text(input?.id, "a subagent").replace(/^subagent-/, "Subagent ")}`;
    case "tool-remember":
      return state === "complete"
        ? input?.action === "delete"
          ? "Forgot a note"
          : "Saved a note"
        : verb(state, "Updating memory", "", "Could not update memory");
    case "tool-updatePlan": {
      const progress =
        part.state === "output-available"
          ? (part.output as { progress?: string } | undefined)?.progress
          : undefined;
      return state === "loading"
        ? "Updating the plan"
        : `Updated the plan${progress ? ` · ${progress}` : ""}`;
    }
    case "tool-openPullRequest": {
      const output =
        part.state === "output-available"
          ? (part.output as { url?: string; number?: number; status?: string })
          : null;
      const pull =
        state === "complete" && output?.url
          ? parsePullRequestInput(output.url)
          : null;
      if (pull) {
        return (
          <Link
            href={pullRequestPath(pull)}
            className="underline underline-offset-2"
          >
            {output?.status === "updated" ? "Updated" : "Opened"} pull request #
            {pull.number}
          </Link>
        );
      }
      return state === "loading"
        ? "Pushing and opening a pull request"
        : "Pull request failed";
    }
    case "tool-webSearch":
      return `${verb(state, "Searching the web for", "Searched the web for", "Web search failed for")} ${text(input?.query, "the web")}`;
    case "tool-browser": {
      const action = text(input?.action, "browse");
      const url =
        typeof input?.url === "string"
          ? input.url.replace(/^https?:\/\//, "").slice(0, 80)
          : "";
      switch (action) {
        case "open":
          return `${verb(state, "Opening", "Opened", "Could not open")} ${url || "a page"}`;
        case "preview":
          return `${verb(state, "Opening preview for", "Ready preview:", "Preview failed for")} ${text(input?.title, url || "app")}`;
        case "screenshot":
          return verb(
            state,
            "Taking a screenshot",
            "Took a screenshot",
            "Screenshot failed",
          );
        case "snapshot":
          return verb(
            state,
            "Inspecting the page",
            "Inspected the page",
            "Could not inspect the page",
          );
        case "run":
          return verb(
            state,
            "Running Playwright in the browser",
            "Ran Playwright in the browser",
            "Playwright script failed",
          );
        case "console":
          return verb(
            state,
            "Checking browser console",
            "Checked browser console",
            "Could not read browser console",
          );
        case "ports":
          return verb(
            state,
            "Checking active ports",
            "Checked active ports",
            "Could not check active ports",
          );
        case "close":
          return verb(
            state,
            "Closing the browser",
            "Closed the browser",
            "Could not close the browser",
          );
        default:
          return `${verb(state, "Using", "Used", "Browser failed on")} browser (${action})`;
      }
    }
  }
}

const MessageAttachment = memo(function MessageAttachment({
  part,
}: {
  part: FilePart;
}) {
  const filename = part.filename || "Attachment";
  const isImage = isImageMediaType(part.mediaType);

  return (
    <Attachment className="max-w-40">
      <AttachmentMedia variant={isImage ? "image" : "icon"}>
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
  month: "short",
  day: "numeric",
  hour: "numeric",
  minute: "2-digit",
});

/** Shown while what it belongs to is hovered or focused (always on touch screens). */
const SHOW_ON_MESSAGE_HOVER =
  "group-hover/message:pointer-events-auto group-hover/message:opacity-100 group-focus-within/message:pointer-events-auto group-focus-within/message:opacity-100";
const SHOW_ON_REPLY_HOVER =
  "group-hover/reply:pointer-events-auto group-hover/reply:opacity-100 group-focus-within/reply:pointer-events-auto group-focus-within/reply:opacity-100";

/**
 * A message's toolbar: on desktop hover it floats above your bubble (right) or the agent's reply
 * text (left) with timestamp, reply and copy. On touch screens (`pointer-coarse`), assistant
 * replies show subtle borderless icons underneath the text and user bubbles stay uncluttered until
 * tapped.
 */
function MessageActions({
  message,
  text,
  onCopy,
  onReply,
  touchVisible = false,
}: {
  message: ChatMessage;
  /** What Copy copies: the user's message, or one block of the reply's text. */
  text: string;
  onCopy: (text: string) => Promise<void>;
  onReply?: (message: ChatMessage) => void;
  touchVisible?: boolean;
}) {
  const createdAt = message.metadata?.createdAt;
  const assistant = message.role === "assistant";
  return (
    <div
      data-slot="message-actions"
      className={cn(
        "pointer-events-none absolute z-10 flex h-fit items-center gap-px rounded-md border bg-background px-2 py-0.5 pr-px text-[11px] text-muted-foreground opacity-0 shadow-xs transition-opacity duration-150 [&_[data-slot=button]]:size-5 [&_svg]:size-3",
        assistant
          ? cn(
              "bottom-full right-0 pointer-coarse:pointer-events-auto pointer-coarse:static pointer-coarse:mt-1.5 pointer-coarse:gap-1 pointer-coarse:border-0 pointer-coarse:bg-transparent pointer-coarse:p-0 pointer-coarse:opacity-100 pointer-coarse:shadow-none pointer-coarse:[&_[data-slot=button]]:size-7 pointer-coarse:[&_svg]:size-3.5",
              SHOW_ON_REPLY_HOVER,
            )
          : cn(
              "top-0 right-0",
              SHOW_ON_MESSAGE_HOVER,
              touchVisible &&
                "pointer-coarse:pointer-events-auto pointer-coarse:opacity-100",
            ),
      )}
    >
      {createdAt !== undefined && (
        // The viewer's locale and time zone, which the server can't know.
        <time
          dateTime={new Date(createdAt).toISOString()}
          suppressHydrationWarning
          className={cn(
            "mr-1 whitespace-nowrap tabular-nums",
            assistant && "pointer-coarse:hidden",
          )}
        >
          {MESSAGE_TIME.format(createdAt)}
        </time>
      )}

      {assistant ? (
        <>
          <TooltipButton
            label="Copy"
            tooltip="Copy"
            size="icon-xs"
            onClick={() => void onCopy(text)}
          >
            <CopyIcon />
          </TooltipButton>
          {onReply && (
            <TooltipButton
              label="Reply"
              size="icon-xs"
              onClick={() => onReply(message)}
            >
              <ReplyIcon />
            </TooltipButton>
          )}
        </>
      ) : (
        <>
          {onReply && (
            <TooltipButton
              label="Reply"
              size="icon-xs"
              onClick={() => onReply(message)}
            >
              <ReplyIcon />
            </TooltipButton>
          )}
          <TooltipButton
            label="Copy"
            tooltip="Copy"
            size="icon-xs"
            onClick={() => void onCopy(text)}
          >
            <CopyIcon />
          </TooltipButton>
        </>
      )}
    </div>
  );
}

/**
 * What answering the agent's questions needs, from the chat down to the question form, so the parts
 * in between don't take (and re-render on) `busy`.
 */
/** What the chat can open in the session's side pane: a browser preview, or the Progress tab. */
type ChatWorkspace = {
  pulls?: SessionPullRequest[];
  openPreview: (url: string, title?: string) => void;
  openProgress: () => void;
};
const ChatWorkspaceContext = createContext<ChatWorkspace | null>(null);

export function ChatWorkspaceProvider({
  value,
  children,
}: {
  value: ChatWorkspace;
  children: React.ReactNode;
}) {
  return <ChatWorkspaceContext value={value}>{children}</ChatWorkspaceContext>;
}

const AnswerContext = createContext<{
  busy: boolean;
  onSubmit: SubmitUserInput;
}>({
  busy: false,
  onSubmit: () => undefined,
});

/** The agent's questions, one at a time, with keyboard shortcuts for the choices. */
const UserInputRequest = memo(function UserInputRequest({
  part,
}: {
  part: UserInputPart;
}) {
  const { busy, onSubmit } = use(AnswerContext);
  const [submitting, setSubmitting] = useState(false);

  if (part.state === "output-available") {
    const count = part.output.answers.length;
    return (
      <TraceCollapsible>
        <TraceCollapsibleTrigger>
          <TraceLine>
            <TraceIcon>
              <MessageCircleQuestionIcon />
            </TraceIcon>
            <TraceTitle>
              Answered {count === 1 ? "a question" : `${count} questions`}
            </TraceTitle>
          </TraceLine>
        </TraceCollapsibleTrigger>
        <TraceCollapsibleContent className="flex flex-col gap-1 text-sm">
          {part.output.answers.map((answer) => {
            const question = part.input.questions.find(
              (item) => item.id === answer.questionId,
            );
            const option = question?.options?.find(
              (item) => item.id === answer.selectedOptionId,
            );
            return (
              <p key={answer.questionId}>
                <span>{question?.header || answer.questionId}:</span>{" "}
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

  if (part.state === "output-error" || part.state === "output-denied") {
    return (
      <TraceLine status="error">
        <TraceIcon>
          <TriangleAlertIcon />
        </TraceIcon>
        <TraceTitle>Could not submit the answer</TraceTitle>
      </TraceLine>
    );
  }

  if (part.state !== "input-available") {
    return (
      <TraceLine status="running">
        <TraceIcon>
          <MessageCircleQuestionIcon />
        </TraceIcon>
        <TraceTitle>Preparing a question</TraceTitle>
      </TraceLine>
    );
  }

  const questions = part.input.questions;
  // Each question's answer: a choice (an option id), or what was typed in its box.
  const submit = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (submitting || busy) return;
    const form = new FormData(event.currentTarget);
    const answers = questions.map((question) => {
      const values = form.getAll(question.id).map(String);
      const option = values.find((value) =>
        question.options?.some((item) => item.id === value),
      );
      const text = values
        .find((value) => value !== option && value.trim())
        ?.trim();
      return {
        questionId: question.id,
        ...(text ? { text } : option ? { selectedOptionId: option } : {}),
      };
    });
    setSubmitting(true);
    try {
      await onSubmit(part.toolCallId, { answers });
    } catch (error) {
      toast.error(errorMessage(error, "Failed to submit answer"));
      setSubmitting(false);
    }
  };

  return (
    <Questionnaire
      onSubmit={submit}
      shortcuts="numbers"
      items={questions.map((question) => ({
        name: question.id,
        required: true,
        choices: question.options?.map((option) => ({ value: option.id })),
      }))}
      className="my-2 rounded-xl border bg-card p-4"
    >
      {questions.length > 1 && <QuestionnaireProgress />}
      {questions.map((question) => (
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
              {question.options.map((option) => (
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
              placeholder={
                question.options
                  ? "Or describe another choice…"
                  : "Your answer…"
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
          {submitting ? "Submitting…" : "Continue"}
        </QuestionnaireSubmit>
      </QuestionnaireActions>
    </Questionnaire>
  );
});

/** A shell command's output, under its trace line. */
function ShellOutput({
  part,
}: {
  part: Extract<ToolActivityPart, { type: "tool-shell" }>;
}) {
  const input = part.input as { command?: string } | undefined;
  const output =
    part.state === "output-available"
      ? (part.output as { output?: string; exitCode?: number } | undefined)
      : undefined;
  const text = [
    input?.command ? `$ ${input.command}` : "",
    output?.output?.trim() ?? "",
  ]
    .filter(Boolean)
    .join("\n\n");
  return (
    <CodeBlock
      size="sm"
      variant={output?.exitCode ? "destructive" : "default"}
      className="max-h-72"
    >
      <CodeBlockActions>
        <CodeBlockCopyButton value={text} />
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
  part: Extract<ToolActivityPart, { type: "tool-browser" }>;
}) {
  const openPreview = use(ChatWorkspaceContext)?.openPreview;
  const input = part.input as
    { url?: string; port?: number; title?: string } | undefined;
  const output =
    part.state === "output-available"
      ? (part.output as
          | {
              url?: string;
              title?: string;
              port?: number;
              previewUrl?: string;
              error?: string;
            }
          | undefined)
      : undefined;
  const error =
    part.state === "output-error" || part.state === "output-denied"
      ? "Preview could not be opened"
      : output?.error;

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

  const loading = part.state !== "output-available";
  const url =
    output?.url ??
    input?.url ??
    (input?.port ? `http://localhost:${input.port}` : "");
  const port = output?.port ?? input?.port;
  const title =
    output?.title || input?.title || (port ? `Preview :${port}` : "Preview");
  const externalUrl = output?.previewUrl;

  return (
    <div className="my-1 inline-flex w-fit items-center overflow-hidden rounded-lg border border-border/80 bg-card text-xs shadow-2xs">
      <Button
        variant="ghost"
        size="sm"
        disabled={loading || !url || !openPreview}
        onClick={() => url && openPreview?.(url, title)}
        className="gap-2 rounded-none text-xs"
      >
        {loading ? (
          <Spinner className="size-3.5 text-muted-foreground" />
        ) : (
          <GlobeIcon className="size-3.5 text-blue-400" />
        )}
        <span className="max-w-52 truncate">{title}</span>
        {port ? (
          <span className="rounded bg-muted px-1.5 py-0.5 font-mono text-[11px] font-normal text-muted-foreground">
            :{port}
          </span>
        ) : null}
      </Button>
      {externalUrl ? (
        <a
          href={externalUrl}
          target="_blank"
          rel="noopener noreferrer"
          title={`Open ${title} in a new tab`}
          aria-label={`Open ${title} in a new tab`}
          className="flex h-full items-center border-l border-border/80 px-2 py-1.5 text-muted-foreground transition-colors hover:bg-muted/70 hover:text-foreground"
        >
          <ArrowUpRightIcon className="size-3.5" />
        </a>
      ) : null}
    </div>
  );
}

const AssistantMessagePart = memo(function AssistantMessagePart({
  part,
}: {
  part: ChatMessagePart;
}) {
  if (part.type === "text") {
    return (
      <Bubble variant="ghost">
        <BubbleContent>
          <Markdown mode={part.state === "streaming" ? "streaming" : "static"}>
            {part.text}
          </Markdown>
        </BubbleContent>
      </Bubble>
    );
  }

  if (part.type === "reasoning") {
    const streaming = part.state === "streaming";
    if (!part.text.trim()) {
      if (!streaming) return null;
      return (
        <TraceLine status="running">
          <TraceIcon>
            <ThinkingMark />
          </TraceIcon>
          <TraceTitle>Thinking</TraceTitle>
        </TraceLine>
      );
    }
    return (
      <TraceCollapsible>
        <TraceCollapsibleTrigger>
          <TraceLine status={streaming ? "running" : undefined}>
            <TraceIcon>
              <ThinkingMark />
            </TraceIcon>
            <TraceTitle>{streaming ? "Thinking" : "Thought"}</TraceTitle>
          </TraceLine>
        </TraceCollapsibleTrigger>
        <TraceCollapsibleContent>{part.text}</TraceCollapsibleContent>
      </TraceCollapsible>
    );
  }

  if (part.type === "data-context-compaction") {
    return (
      <Marker variant="separator">
        <MarkerContent>Conversation compacted</MarkerContent>
      </Marker>
    );
  }

  if (part.type === "steering-message" && part.id.startsWith("subagent:")) {
    return (
      <SubagentFinished
        threadId={part.id.slice("subagent:".length)}
        text={part.parts
          .map((entry) => (entry.type === "text" ? entry.text : ""))
          .join("")}
      />
    );
  }

  if (part.type === "tool-subagent") {
    return <SubagentCall part={part as SubagentCallPart} />;
  }

  if (part.type === "tool-messageSubagent") {
    return <SubagentMessageCall part={part as MessageSubagentPart} />;
  }

  if (part.type === "tool-stopSubagent") {
    return <SubagentStopCall part={part as StopSubagentPart} />;
  }

  if (part.type === "steering-message" && part.id.startsWith(BRIEF_PREFIX)) {
    return (
      <SubagentInterrupt
        text={part.parts
          .map((entry) => (entry.type === "text" ? entry.text : ""))
          .join("")}
      />
    );
  }

  if (part.type === "steering-message") {
    return (
      <Marker variant="separator">
        <MarkerContent>{steeringLabel(part.id)}</MarkerContent>
      </Marker>
    );
  }

  if (part.type === "tool-requestUserInput") {
    return <UserInputRequest part={part} />;
  }

  if (part.type === "tool-browser" && part.input?.action === "preview") {
    return <BrowserPreviewChip part={part} />;
  }

  if (isToolActivityPart(part)) {
    const outputError = getToolFailureMessage(part);
    const failed =
      part.state === "output-error" ||
      part.state === "output-denied" ||
      outputError !== null;
    const complete = part.state === "output-available" && !outputError;
    const state = failed ? "error" : complete ? "complete" : "loading";
    const Icon = TOOLS[part.type].icon;
    const line = (
      <TraceLine
        status={
          state === "loading"
            ? "running"
            : state === "error"
              ? "error"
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
    if (part.type === "tool-shell" && part.state === "output-available") {
      return (
        <TraceCollapsible>
          <TraceCollapsibleTrigger>{line}</TraceCollapsibleTrigger>
          <TraceCollapsibleContent className="pl-3">
            <ShellOutput part={part} />
          </TraceCollapsibleContent>
        </TraceCollapsible>
      );
    }

    if (
      (part.type === "tool-browser" || part.type === "tool-readFile") &&
      part.state === "output-available"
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
                        : "Browser screenshot"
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

    if (part.type === "tool-updatePlan" && complete)
      return <PlanStep line={line} />;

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

function SessionPullResult({ pull }: { pull: Extract<ConversationSegment, { type: "pull-request" }>["pull"] }) {
  const repo = `${pull.owner}/${pull.repo}`.toLowerCase();
  const current = use(ChatWorkspaceContext)?.pulls?.find(pr =>
    pr.number === pull.number && pr.repoFullName.toLowerCase() === repo,
  );
  return <PublishedPull pull={pull} current={current} />;
}

/** A plan update that opens the plan in the Progress tab, where the session has one. */
function PlanStep({ line }: { line: React.ReactNode }) {
  const openProgress = use(ChatWorkspaceContext)?.openProgress;
  if (!openProgress) return line;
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
function renderSteps(parts: ChatMessagePart[]) {
  return parts.map((part, index) => (
    <AssistantMessagePart
      key={"toolCallId" in part ? part.toolCallId : `${part.type}:${index}`}
      part={part}
    />
  ));
}

/** What a message the harness added to a run was for (its id is set in ai/agent.ts). */
function steeringLabel(id: string) {
  if (id === "completion-check") return "Checking the work before finishing";
  if (id.startsWith("image:")) return "Looking at an image";
  if (id.startsWith("continue:")) return "Continuing a reply that was cut off";
  if (id.startsWith("incomplete-plan:"))
    return "Continuing unfinished plan steps";
  if (id.startsWith("stuck:"))
    return "Trying a different approach after repeated failures";
  return "Note from the harness";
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
  const last = messages.at(-1);
  if (busy) {
    const parts = last?.role === "assistant" ? last.parts : [];
    const current = parts.findLast(
      (part) =>
        part.type.startsWith("tool-") ||
        part.type === "text" ||
        part.type === "reasoning",
    );
    const running =
      current &&
      "state" in current &&
      (current.state === "input-streaming" ||
        current.state === "input-available");
    const label =
      current?.type === "reasoning" && current.state === "streaming"
        ? "Thinking"
        : current?.type === "text"
          ? "Writing"
          : running
            ? isToolActivityPart(current)
              ? TOOLS[current.type].doing
              : "Working"
            : "Deciding what to do next";
    return (
      <TraceLine status="running" className="mt-4 text-foreground">
        <TraceIcon>
          {label === "Thinking" ? <ThinkingMark /> : <WorkingMark />}
        </TraceIcon>
        <TraceTitle>{label}</TraceTitle>
      </TraceLine>
    );
  }
  // The agent's turn ended, but subagents it started are still at work: their reports will wake it.
  if (working.length) return <WaitingOnSubagents subagents={working} />;
  if (last?.role !== "assistant") return null;
  const awaitingAnswer = last.parts.some(
    (part) =>
      part.type === "tool-requestUserInput" && part.state === "input-available",
  );
  return (
    <Marker className="mt-4">
      <MarkerContent className="flex items-center gap-2">
        <WaitingDots className="text-chart-3" />
        {awaitingAnswer
          ? "Waiting for your answer"
          : (idleLabel ?? `${BRAND.name} is waiting for instructions`)}
      </MarkerContent>
    </Marker>
  );
}

const ChatMessageItem = memo(function ChatMessageItem({
  projectId,
  message,
  showActions,
  onCopy,
  onReply,
  reports,
  absorbed,
}: {
  projectId: string;
  message: ChatMessage;
  showActions: boolean;
  onCopy: (text: string) => Promise<void>;
  onReply?: (message: ChatMessage) => void;
  /** Subagent reports that woke this reply's run: shown first among its steps. */
  reports?: ChatMessage[];
  /** A report shown inside the reply it woke, so not here. */
  absorbed?: boolean;
}) {
  const isUserMessage = message.role === "user";
  const [touchActionsOpen, setTouchActionsOpen] = useState(false);
  // The reply's runs, step groups and text, worked out once per change of this message.
  const segments = useMemo(
    () => (isUserMessage ? [] : conversationSegments(message.parts)),
    [isUserMessage, message.parts],
  );
  const report =
    isUserMessage && message.metadata?.kind === "report"
      ? message.metadata.subagent
      : undefined;
  if (report && absorbed) return null;
  if (report)
    return (
      <SubagentFinished
        threadId={report.threadId}
        text={getMessageText(message)}
        className="my-1"
      />
    );
  const attachments = isUserMessage ? getMessageFiles(message) : [];
  const text = isUserMessage ? getMessageText(message) : "";

  return (
    // The space above each message keeps them apart and holds its toolbar.
    <Message
      align={isUserMessage ? "end" : "start"}
      className="group/message pt-5"
    >
      <MessageContent className={cn("gap-1.5", isUserMessage && "py-2")}>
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
                onClick={() => setTouchActionsOpen((open) => !open)}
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
              onCopy={onCopy}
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
          onCopy={onCopy}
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
  onCopy,
  onReply,
  reports,
}: {
  projectId: string;
  message: ChatMessage;
  segments: ConversationSegment[];
  showActions: boolean;
  onCopy: (text: string) => Promise<void>;
  onReply?: (message: ChatMessage) => void;
  reports?: ChatMessage[];
}) {
  const runs = new Map<
    string,
    Extract<ConversationSegment, { type: "run" }>["activity"]
  >();
  for (const segment of segments) {
    if (segment.type === "run")
      runs.set(segment.activity.runId, segment.activity);
  }
  const lastText = segments.findLastIndex(
    (segment) => segment.type === "part" && segment.part.type === "text",
  );
  // The reports that woke the run go first among its first steps, or above the reply when it opens with text.
  const firstShown = segments.findIndex(
    (segment) => segment.type === "work" || segment.type === "part",
  );
  const reportsInGroup =
    Boolean(reports?.length) && segments[firstShown]?.type === "work";
  const waking = reports?.length ? <WakingReports reports={reports} /> : null;

  return (
    <>
      {!reportsInGroup && waking}
      {segments.map((segment, index) => {
        if (segment.type === "run" || segment.type === "data") return null;
        if (segment.type === "pull-request") {
          const { runId, pull } = segment;
          return (
            <SessionPullResult
              key={`${runId}:${pullRequestPath(pull)}`}
              pull={pull}
            />
          );
        }
        if (segment.type === "work") {
          const run = runs.get(segment.runId);
          const live = run?.finishedAt === null;
          return (
            <WorkGroup
              key={`${segment.runId}:${segment.group}`}
              projectId={projectId}
              segment={segment}
              run={run}
              live={live}
              renderParts={renderSteps}
              leading={
                reportsInGroup && index === firstShown ? waking : undefined
              }
            />
          );
        }
        const { part } = segment;
        if (part.type !== "text" || !showActions)
          return (
            <AssistantMessagePart key={`${part.type}:${index}`} part={part} />
          );
        // Each block's toolbar sits on its own text, not over the steps above it.
        return (
          <div key={`text:${index}`} className="group/reply relative">
            <AssistantMessagePart part={part} />
            <MessageActions
              message={message}
              text={part.text}
              onCopy={onCopy}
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
          behavior: "smooth",
          align: "center",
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
  return reports.map((report) => (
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
    if (message.role === "user" && message.metadata?.kind === "report") {
      pending.push(message);
      continue;
    }
    if (
      message.role === "assistant" &&
      pending.length &&
      message.parts.some((part) => part.type === "data-activity")
    ) {
      for (const report of pending) absorbed.add(report.id);
      // A stopped subagent's report shows nothing (its "Stopped …" step says it).
      const shown = pending.filter(
        (report) =>
          parseSubagentReport(getMessageText(report))?.status !== "stopped",
      );
      if (shown.length) byReply.set(message.id, shown);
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
  const answers = useMemo(
    () => ({ busy, onSubmit: onSubmitUserInput }),
    [busy, onSubmitUserInput],
  );
  const failedByMessage = useMemo(() => {
    const byMessage = new Map<string, FailedChatRun[]>();
    for (const run of failedRuns)
      byMessage.set(run.targetMessageId, [
        ...(byMessage.get(run.targetMessageId) ?? []),
        run,
      ]);
    return byMessage;
  }, [failedRuns]);
  const waking = useMemo(() => groupWakingReports(messages), [messages]);
  const copyText = useCallback(async (text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      toast.success("Copied");
    } catch {
      toast.error("Couldn’t copy");
    }
  }, []);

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
                overflowX: "hidden",
                scrollbarGutter: "auto",
                scrollbarWidth: "none",
              },
            }}
          >
            <MessageScrollerContent className="mx-auto w-full max-w-177 gap-0 px-4 pt-4 pb-10">
              {messages.map((message, index) => (
                // Each message the person sends anchors its turn at the top as the reply streams in.
                <MessageScrollerItem
                  key={message.id}
                  messageId={message.id}
                  data-message-id={message.id}
                >
                  <ChatMessageItem
                    projectId={projectId}
                    message={message}
                    showActions={!busy || index !== messages.length - 1}
                    onCopy={copyText}
                    onReply={onReply}
                    reports={waking.byReply.get(message.id)}
                    absorbed={waking.absorbed.has(message.id)}
                  />

                  {failedByMessage.get(message.id)?.map((run) => (
                    <Fragment key={run.id}>
                      <div className="my-2">
                        <FailedRunActivity
                          projectId={projectId}
                          activity={{
                            runId: run.id,
                            startedAt: run.startedAt,
                            finishedAt: run.finishedAt,
                            steps: run.steps,
                          }}
                          outcome={
                            run.status === "STOPPED" ? "Stopped" : "Failed"
                          }
                          renderParts={renderSteps}
                        />
                      </div>
                      {run.error && (
                        <Alert
                          variant={
                            run.status === "STOPPED" ? "default" : "destructive"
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
