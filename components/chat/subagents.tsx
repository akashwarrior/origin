'use client';

import { createContext, Fragment, use, useMemo, useState } from 'react';
import {
  BotIcon,
  MessageSquareIcon,
  PanelRightOpenIcon,
  SquareIcon,
} from 'lucide-react';
import { toast } from 'sonner';

import { parseSubagentReport } from '@/ai/subagent-report';
import { Markdown } from '@/components/chat/markdown';

import {
  DitherOrb,
  DoneDots,
  FailedDots,
  orbSeed,
  PulsingDots,
  IdleDots,
  SubagentDots,
} from '@/components/common/glyphs';
import { TooltipButton } from '@/components/common/tooltip-button';
import { Button } from '@/components/ui/button';
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemGroup,
  ItemMedia,
  ItemTitle,
} from '@/components/ui/item';
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '@/components/ui/popover';
import {
  TraceCollapsible,
  TraceCollapsibleContent,
  TraceCollapsibleTrigger,
  TraceIcon,
  TraceLine,
  TraceTitle,
} from '@/components/ui/trace';
import type { SubagentDelivery } from '@/ai/environment';
import type { toolFailure } from '@/ai/tools/failure';
import type { ChatPart } from '@/lib/project-chat/activity';
import { sendJson } from '@/lib/queries';
import type { SubagentSummary } from '@/lib/sessions/session-types';
import { cn, errorMessage } from '@/lib/utils';

/**
 * Subagents in the chat: a line with a link where one started, a line when it reports, "Waiting on …"
 * while they work, and a chip above the composer. The link opens the subagent's own conversation in a
 * tab of the side pane.
 */

type Subagents = {
  projectId: string;
  byThread: Map<string, SubagentSummary>;
  byToolCall: Map<string, SubagentSummary>;
  /** Subagents still at work, by the thread that started them. */
  workingByParent: Map<string, SubagentSummary[]>;
  working: SubagentSummary[];
  /** Opens the subagent's conversation in a tab. */
  open: (subagent: Pick<SubagentSummary, 'threadId' | 'name'>) => void;
};

const NONE: SubagentSummary[] = [];

/** The session's subagents with the lookups the chat needs, rebuilt only when the list changes. */
export function useSubagentsValue(
  projectId: string,
  subagents: SubagentSummary[],
  open: Subagents['open'],
): Subagents {
  return useMemo(() => {
    const byThread = new Map<string, SubagentSummary>();
    const byToolCall = new Map<string, SubagentSummary>();
    const workingByParent = new Map<string, SubagentSummary[]>();
    const working: SubagentSummary[] = [];
    for (const subagent of subagents) {
      byThread.set(subagent.threadId, subagent);
      if (subagent.toolCallId) {
        byToolCall.set(subagent.toolCallId, subagent);
      }
      if (!isActive(subagent)) {
        continue;
      }
      working.push(subagent);
      const parent = subagent.parentThreadId;
      if (parent) {
        workingByParent.set(parent, [
          ...(workingByParent.get(parent) ?? []),
          subagent,
        ]);
      }
    }
    return { projectId, byThread, byToolCall, workingByParent, working, open };
  }, [projectId, subagents, open]);
}

const SubagentsContext = createContext<Subagents | null>(null);
export const SubagentsProvider = SubagentsContext.Provider;

export function useSubagents() {
  return use(SubagentsContext);
}

type Status = SubagentSummary['status'];

const ACTIVE = new Set<Status>(['running', 'queued', 'waiting']);
export const isActive = (subagent: Pick<SubagentSummary, 'status'>) =>
  ACTIVE.has(subagent.status);

export const SUBAGENT_STATUS_LABEL: Record<Status, string> = {
  running: 'Working',
  queued: 'Queued',
  waiting: 'Waiting on its subagents',
  done: 'Done',
  stopped: 'Stopped',
  failed: 'Failed',
};

/**
 * A subagent's state as a glyph: while it runs, its own dithered orb (one colour per subagent, from its
 * thread id); while it waits or is queued, its own dot shape (pulsing, or faint); once it ends, the
 * session's status dots (a subagent you stopped sleeps, like a session).
 */
function SubagentStatusIcon({
  status,
  threadId,
  className,
  ...props
}: { status: Status; threadId?: string } & Omit<
  React.ComponentProps<'svg'>,
  'seed'
>) {
  const seed = orbSeed(threadId);
  if (status === 'running') {
    return <DitherOrb seed={seed} className={className} {...props} />;
  }
  if (status === 'waiting') {
    return (
      <SubagentDots seed={seed} pace="wait" className={className} {...props} />
    );
  }
  if (status === 'queued') {
    return (
      <SubagentDots
        seed={seed}
        pace="queued"
        className={className}
        {...props}
      />
    );
  }
  if (status === 'done') {
    return <DoneDots className={cn('text-chart-2', className)} {...props} />;
  }

  if (status === 'stopped') {
    return (
      <IdleDots className={cn('text-muted-foreground', className)} {...props} />
    );
  }
  return (
    <FailedDots className={cn('text-destructive', className)} {...props} />
  );
}

/** A subagent's name as a link that opens its conversation in the side pane. */
function SubagentLink({ threadId, name }: { threadId?: string; name: string }) {
  const context = useSubagents();
  if (!context || !threadId) {
    return <span className="font-medium text-foreground">{name}</span>;
  }

  return (
    <Button
      size="xs"
      type="button"
      variant="link"
      className="h-auto px-0 align-baseline text-sm"
      onClick={() => context.open({ threadId, name })}
    >
      {name}
    </Button>
  );
}

type SubagentCallPart = Extract<ChatPart, { type: 'tool-subagent' }>;
type MessageSubagentPart = Extract<ChatPart, { type: 'tool-messageSubagent' }>;
type StopSubagentPart = Extract<ChatPart, { type: 'tool-stopSubagent' }>;

function subagentResult<T extends { name: string }>(
  output: T | ReturnType<typeof toolFailure> | undefined,
) {
  if (output && 'error' in output) {
    return { error: output.error.message };
  }
  return { output };
}

/**
 * Where the agent started a subagent: a step like any tool call, naming the subagent with a link to
 * its conversation. How it ends shows where it reports back.
 */
export function SubagentCall({ part }: { part: SubagentCallPart }) {
  const context = useSubagents();
  const { output, error } = subagentResult(part.output);
  const summary =
    (output?.threadId && context?.byThread.get(output.threadId)) ||
    context?.byToolCall.get(part.toolCallId);
  const failure = error ?? part.errorText;
  const name = summary?.name ?? output?.name ?? 'a subagent';
  const title =
    summary?.title ??
    (typeof part.input?.title === 'string' ? part.input.title : '');
  const started = part.state === 'output-available';
  if (
    failure ||
    part.state === 'output-error' ||
    part.state === 'output-denied'
  ) {
    return (
      <TraceLine status="error">
        <TraceIcon>
          <BotIcon />
        </TraceIcon>
        <TraceTitle>
          Could not start a subagent
          {failure && `: ${failure}`}
        </TraceTitle>
      </TraceLine>
    );
  }
  const threadId = summary?.threadId ?? output?.threadId ?? undefined;
  return (
    <TraceLine status={started ? undefined : 'running'}>
      <TraceIcon>
        {threadId ? <SubagentDots seed={orbSeed(threadId)} /> : <BotIcon />}
      </TraceIcon>
      <TraceTitle>
        {started ? 'Started' : 'Starting'}{' '}
        <SubagentLink threadId={threadId} name={name} />
        {title && <> · {title}</>}
      </TraceTitle>
    </TraceLine>
  );
}

const DELIVERED: Record<SubagentDelivery, string> = {
  now: 'Interrupted',
  'after-turn': 'Queued a message for',
  'on-start': 'Queued a message for',
  resumed: 'Resumed',
};

/** A subagent found by the id the agent used ("subagent-2"), for steps saved without its thread. */
function useSubagentById(id: unknown) {
  const context = useSubagents();
  const name =
    typeof id === 'string'
      ? id.replace(/^subagent-/, 'Subagent ')
      : 'a subagent';
  const known = [...(context?.byThread.values() ?? [])].find(
    subagent => subagent.name === name,
  );
  return { name, threadId: known?.threadId };
}

/**
 * Where the agent sent one of its subagents a message, instead of starting another: how it reached
 * it (interrupting it, queued after its turn, or resuming a finished one), opening to the message.
 */
export function SubagentMessageCall({ part }: { part: MessageSubagentPart }) {
  const known = useSubagentById(part.input?.id);
  const { output, error } = subagentResult(part.output);
  const name = output?.name ?? known.name;
  const threadId = output?.threadId ?? known.threadId;
  const failed =
    part.state === 'output-error' ||
    part.state === 'output-denied' ||
    Boolean(error);
  const verb = failed
    ? 'Could not message'
    : output
      ? DELIVERED[output.delivery]
      : 'Messaging';
  const label = (
    <TraceLine status={failed ? 'error' : output ? undefined : 'running'}>
      <TraceIcon>
        {threadId ? (
          <SubagentDots seed={orbSeed(threadId)} />
        ) : (
          <MessageSquareIcon />
        )}
      </TraceIcon>
      <TraceTitle>{verb}</TraceTitle>
    </TraceLine>
  );
  const message = part.input?.message;
  const details = typeof message === 'string' && message;
  const line = (
    <div className="flex items-center gap-1">
      {details ? (
        <TraceCollapsibleTrigger aria-label={`${verb} ${name}`}>
          {label}
        </TraceCollapsibleTrigger>
      ) : (
        label
      )}
      <SubagentLink threadId={threadId} name={name} />
    </div>
  );
  if (!details) {
    return line;
  }
  return (
    <TraceCollapsible>
      {line}
      <TraceCollapsibleContent className="pl-6">
        <Markdown mode="static">{details}</Markdown>
      </TraceCollapsibleContent>
    </TraceCollapsible>
  );
}

/** In a subagent's own thread: a message from its agent that reached it mid-turn. */
export function SubagentInterrupt({ text }: { text: string }) {
  return (
    <TraceCollapsible>
      <TraceCollapsibleTrigger>
        <TraceLine>
          <TraceIcon>
            <MessageSquareIcon />
          </TraceIcon>
          <TraceTitle className="truncate">
            Message from its agent: {text.split('\n')[0]}
          </TraceTitle>
        </TraceLine>
      </TraceCollapsibleTrigger>
      <TraceCollapsibleContent className="pl-6">
        <Markdown mode="static">{text}</Markdown>
      </TraceCollapsibleContent>
    </TraceCollapsible>
  );
}

/** Where the agent stopped a subagent: the step, naming it with a link to its conversation. */
export function SubagentStopCall({ part }: { part: StopSubagentPart }) {
  const known = useSubagentById(part.input?.id);
  const { output, error } = subagentResult(part.output);
  const name = output?.name ?? known.name;
  const threadId = output?.threadId ?? known.threadId;
  const failed =
    part.state === 'output-error' ||
    part.state === 'output-denied' ||
    Boolean(error);
  const done = Boolean(output);
  return (
    <TraceLine status={failed ? 'error' : done ? undefined : 'running'}>
      <TraceIcon>
        <SquareIcon />
      </TraceIcon>
      <TraceTitle>
        {failed ? 'Could not stop' : done ? 'Stopped' : 'Stopping'}{' '}
        <SubagentLink threadId={threadId} name={name} />
      </TraceTitle>
    </TraceLine>
  );
}

/**
 * A subagent's report reaching its parent, whether into a running turn or as the message that wakes
 * it: "… finished", opening to what it returned, or "… failed", opening to its error.
 */
export function SubagentFinished({
  threadId,
  text,
  className,
}: {
  threadId?: string;
  text: string;
  className?: string;
}) {
  const report = parseSubagentReport(text);
  // A stopped subagent's end is the "Stopped …" step itself.
  if (!report || report.status === 'stopped') {
    return null;
  }
  const verb = report.status === 'done' ? 'finished' : 'failed';

  const line = (
    <TraceLine
      status={report.status === 'failed' ? 'error' : undefined}
      className={className}
    >
      <TraceIcon>
        <SubagentStatusIcon status={report.status} threadId={threadId} />
      </TraceIcon>

      <TraceTitle>
        <SubagentLink threadId={threadId} name={report.name} /> {verb}
        {report.title && <> · {report.title}</>}
      </TraceTitle>
    </TraceLine>
  );

  if (!report.returned) {
    return line;
  }

  return (
    <TraceCollapsible className={className}>
      <TraceCollapsibleTrigger nativeButton={false} render={line} />
      <TraceCollapsibleContent className="pl-6">
        {report.status === 'done' ? (
          <Markdown mode="static">{report.returned}</Markdown>
        ) : (
          report.returned
        )}
      </TraceCollapsibleContent>
    </TraceCollapsible>
  );
}

/** The subagents of `threadId` still at work, for "Waiting on …". */
export function useWorkingSubagents(threadId: string | undefined) {
  const context = useSubagents();
  return (threadId && context?.workingByParent.get(threadId)) || NONE;
}

/** "Waiting on Subagent 1 and Subagent 2", once the agent's turn has ended with subagents at work. */
export function WaitingOnSubagents({
  subagents,
}: {
  subagents: SubagentSummary[];
}) {
  return (
    <TraceLine status="running" className="mt-4">
      <TraceIcon>
        <PulsingDots className="text-primary" />
      </TraceIcon>
      <TraceTitle>
        Waiting on{' '}
        {subagents.map((subagent, index) => (
          <Fragment key={subagent.threadId}>
            {index > 0 && (index === subagents.length - 1 ? ' and ' : ', ')}
            <SubagentLink threadId={subagent.threadId} name={subagent.name} />
          </Fragment>
        ))}
      </TraceTitle>
    </TraceLine>
  );
}

async function stopSubagent(projectId: string, threadId: string) {
  try {
    await sendJson(
      `/api/projects/${projectId}/chat/stop?thread=${threadId}`,
      'POST',
      {},
      'Could not stop the subagent',
    );
  } catch (error) {
    toast.error(errorMessage(error, 'Could not stop the subagent'));
  }
}

/** Stops a subagent (and any it started). */
function StopSubagentButton({
  projectId,
  subagent,
}: {
  projectId: string;
  subagent: Pick<SubagentSummary, 'threadId' | 'name'>;
}) {
  return (
    <TooltipButton
      size="icon-xs"
      label={`Stop ${subagent.name}`}
      onClick={() => void stopSubagent(projectId, subagent.threadId)}
    >
      <SquareIcon />
    </TooltipButton>
  );
}

/**
 * How many subagents are at work, and a list of them to open or stop: every one in the session's
 * chat (`all`), a subagent's own in its tab.
 */
export function SubagentChip({
  threadId,
  all = false,
}: {
  threadId: string | undefined;
  all?: boolean;
}) {
  const context = useSubagents();
  const [open, setOpen] = useState(false);
  const working =
    (all
      ? context?.working
      : threadId && context?.workingByParent.get(threadId)) || NONE;
  if (!context || !threadId || !working.length) {
    return null;
  }
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        render={
          <Button
            type="button"
            size="xs"
            variant="outline"
            className="mx-auto mb-2 flex h-7 gap-1.5 rounded-md"
          />
        }
      >
        <PulsingDots data-icon="inline-start" className="text-primary" />
        {working.length} {working.length === 1 ? 'subagent' : 'subagents'}{' '}
        working
      </PopoverTrigger>
      <PopoverContent
        side="top"
        align="center"
        sideOffset={8}
        className="w-80 p-1"
      >
        <ItemGroup>
          {working.map(subagent => (
            <Item key={subagent.threadId} size="sm">
              <ItemMedia variant="icon">
                <SubagentStatusIcon
                  status={subagent.status}
                  threadId={subagent.threadId}
                />
              </ItemMedia>
              <ItemContent>
                <ItemTitle>{subagent.name}</ItemTitle>
                <ItemDescription className="truncate">
                  {SUBAGENT_STATUS_LABEL[subagent.status]}
                  {subagent.title && ` · ${subagent.title}`}
                </ItemDescription>
              </ItemContent>
              <ItemActions>
                <TooltipButton
                  size="icon-xs"
                  label={`Open ${subagent.name}`}
                  onClick={() => {
                    setOpen(false);
                    context.open(subagent);
                  }}
                >
                  <PanelRightOpenIcon />
                </TooltipButton>
                <StopSubagentButton
                  projectId={context.projectId}
                  subagent={subagent}
                />
              </ItemActions>
            </Item>
          ))}
        </ItemGroup>
      </PopoverContent>
    </Popover>
  );
}
