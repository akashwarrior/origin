'use client';

import {
  BotIcon,
  MessageSquareIcon,
  PanelRightOpenIcon,
  SquareIcon,
} from 'lucide-react';
import { createContext, Fragment, use, useMemo, useState } from 'react';
import { toast } from 'sonner';

import type { SubagentDelivery } from '@/ai/environment';
import type { parseSubagentReport } from '@/ai/subagent-report';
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
import type { ChatPart } from '@/lib/project-chat/activity';
import { sendJson } from '@/lib/queries';
import type { SubagentSummary } from '@/lib/sessions/session-types';
import { errorMessage } from '@/lib/utils';

import { Markdown } from './markdown';

interface Subagents {
  projectId: string;
  byThread: Map<string, SubagentSummary>;
  byToolCall: Map<string, SubagentSummary>;
  workingByParent: Map<string | null, SubagentSummary[]>;
  working: SubagentSummary[];
  open: (subagent: Pick<SubagentSummary, 'threadId' | 'name'>) => void;
}

export function useSubagentsValue(
  projectId: string,
  subagents: SubagentSummary[],
  open: Subagents['open'],
): Subagents {
  return useMemo(() => {
    const byThread = new Map<string, SubagentSummary>();
    const byToolCall = new Map<string, SubagentSummary>();
    const working: SubagentSummary[] = [];
    for (const subagent of subagents) {
      byThread.set(subagent.threadId, subagent);
      if (subagent.toolCallId) {
        byToolCall.set(subagent.toolCallId, subagent);
      }
      if (isActive(subagent)) {
        working.push(subagent);
      }
    }
    const workingByParent = Map.groupBy(working, agent => agent.parentThreadId);
    return { projectId, byThread, byToolCall, workingByParent, working, open };
  }, [projectId, subagents, open]);
}

export const SubagentsProvider = createContext<Subagents | null>(null);

type Status = SubagentSummary['status'];

const ACTIVE = new Set<Status>(['running', 'queued', 'waiting']);
export function isActive(subagent: SubagentSummary) {
  return ACTIVE.has(subagent.status);
}

const SUBAGENT_STATUS_LABEL: Record<Status, string> = {
  running: 'Working',
  queued: 'Queued',
  waiting: 'Waiting on its subagents',
  done: 'Done',
  stopped: 'Stopped',
  failed: 'Failed',
};

function SubagentStatusIcon({
  status,
  threadId,
}: {
  status: Status;
  threadId?: string;
}) {
  switch (status) {
    case 'running':
      return <DitherOrb seed={orbSeed(threadId)} />;
    case 'waiting':
    case 'queued':
      return (
        <SubagentDots
          seed={orbSeed(threadId)}
          pace={status === 'waiting' ? 'wait' : 'queued'}
        />
      );
    case 'done':
      return <DoneDots className="text-chart-2" />;
    case 'stopped':
      return <IdleDots className="text-muted-foreground" />;
    case 'failed':
      return <FailedDots className="text-destructive" />;
  }
}

function SubagentLink({ threadId, name }: { threadId?: string; name: string }) {
  const context = use(SubagentsProvider);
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
export function SubagentCall({ part }: { part: SubagentCallPart }) {
  const context = use(SubagentsProvider);
  const { output } = part;
  if (
    part.state === 'output-error' ||
    part.state === 'output-denied' ||
    (output && 'error' in output)
  ) {
    const failure =
      output && 'error' in output ? output.error.message : part.errorText;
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
  const summary =
    (output?.threadId && context?.byThread.get(output.threadId)) ||
    context?.byToolCall.get(part.toolCallId);
  const name = summary?.name ?? output?.name ?? 'a subagent';
  const title = summary?.title ?? part.input?.title;
  const started = part.state === 'output-available';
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

export function SubagentAction({
  part,
}: {
  part: Extract<
    ChatPart,
    { type: 'tool-messageSubagent' | 'tool-stopSubagent' }
  >;
}) {
  const context = use(SubagentsProvider);
  const output =
    part.output && !('error' in part.output) ? part.output : undefined;
  const failed =
    part.state === 'output-error' ||
    part.state === 'output-denied' ||
    (part.output && 'error' in part.output);
  const name =
    output?.name ??
    part.input?.id?.replace(/^subagent-/, 'Subagent ') ??
    'a subagent';
  const threadId =
    output?.threadId ??
    context?.byThread.values().find(agent => agent.name === name)?.threadId;
  const link = <SubagentLink threadId={threadId} name={name} />;
  const status = failed ? 'error' : output ? undefined : 'running';

  if (part.type === 'tool-stopSubagent') {
    return (
      <TraceLine status={status}>
        <TraceIcon>
          <SquareIcon />
        </TraceIcon>
        <TraceTitle>
          {failed ? 'Could not stop' : output ? 'Stopped' : 'Stopping'} {link}
        </TraceTitle>
      </TraceLine>
    );
  }

  const verb = failed
    ? 'Could not message'
    : part.output && 'delivery' in part.output
      ? DELIVERED[part.output.delivery]
      : 'Messaging';
  const label = (
    <TraceLine status={status}>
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
  const details = part.input?.message;
  const line = (
    <div className="flex items-center gap-1">
      {details ? (
        <TraceCollapsibleTrigger aria-label={`${verb} ${name}`}>
          {label}
        </TraceCollapsibleTrigger>
      ) : (
        label
      )}
      {link}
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

export function SubagentFinished({
  threadId,
  report,
  className,
}: {
  threadId?: string;
  report: ReturnType<typeof parseSubagentReport>;
  className?: string;
}) {
  // A stopped subagent's end is the "Stopped …" step itself.
  if (!report || report.status === 'stopped') {
    return null;
  }
  const description = (
    <TraceTitle>
      {report.status === 'done' ? 'finished' : 'failed'}
      {report.title && ` · ${report.title}`}
    </TraceTitle>
  );

  const line = (
    <TraceLine
      status={report.status === 'failed' ? 'error' : undefined}
      className={report.returned ? 'gap-1' : className}
    >
      <TraceIcon>
        <SubagentStatusIcon status={report.status} threadId={threadId} />
      </TraceIcon>

      <SubagentLink threadId={threadId} name={report.name} />
      {report.returned ? (
        <TraceCollapsibleTrigger>{description}</TraceCollapsibleTrigger>
      ) : (
        description
      )}
    </TraceLine>
  );

  if (!report.returned) {
    return line;
  }

  return (
    <TraceCollapsible className={className}>
      {line}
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

export function useThreadStatus(threadId?: string) {
  const context = use(SubagentsProvider);
  if (!context || !threadId) {
    return {};
  }
  const status = context.byThread.get(threadId)?.status;
  return {
    working: context.workingByParent.get(threadId),
    label:
      status &&
      (ACTIVE.has(status) ? 'Waiting' : SUBAGENT_STATUS_LABEL[status]),
  };
}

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

export function SubagentChip({
  threadId,
  all = false,
}: {
  threadId: string | undefined;
  all?: boolean;
}) {
  const context = use(SubagentsProvider);
  const [open, setOpen] = useState(false);
  if (!context || !threadId) {
    return null;
  }
  const working = all ? context.working : context.workingByParent.get(threadId);
  if (!working?.length) {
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
                <TooltipButton
                  size="icon-xs"
                  label={`Stop ${subagent.name}`}
                  onClick={() =>
                    void stopSubagent(context.projectId, subagent.threadId)
                  }
                >
                  <SquareIcon />
                </TooltipButton>
              </ItemActions>
            </Item>
          ))}
        </ItemGroup>
      </PopoverContent>
    </Popover>
  );
}
