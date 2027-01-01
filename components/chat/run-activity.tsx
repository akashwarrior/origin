'use client';

import { useQuery } from '@tanstack/react-query';
import { TriangleAlertIcon } from 'lucide-react';
import { useReducedMotionConfig } from 'motion/react';
import { useEffect, useState, type ReactNode } from 'react';

import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { NumberFlow } from '@/components/ui/number-flow';
import {
  Trace,
  TraceCollapsible,
  TraceCollapsibleContent,
  TraceCollapsibleTrigger,
  TraceDescription,
  TraceLine,
  TraceTitle,
} from '@/components/ui/trace';
import type {
  ActivityMarker,
  ChatPart,
  RunSteps,
} from '@/lib/project-chat/activity';
import type { FailedChatRun } from '@/lib/project-chat/protocol';
import { fetchJson, keys } from '@/lib/queries';
import { cn } from '@/lib/utils';

function Elapsed({ milliseconds }: { milliseconds: number }) {
  const reduceMotion = useReducedMotionConfig();
  const total = Math.max(0, Math.floor(milliseconds / 1000));
  const minutes = Math.floor(total / 60);

  return (
    <span className="inline-flex tabular-nums">
      {minutes > 0 && (
        <NumberFlow
          animated={!reduceMotion}
          value={minutes}
          suffix="m"
          className="mr-1"
        />
      )}
      <NumberFlow animated={!reduceMotion} value={total % 60} suffix="s" />
    </span>
  );
}

function LiveElapsed({ since }: { since: number }) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, []);
  return <Elapsed milliseconds={now - since} />;
}

type RenderParts = (parts: ChatPart[]) => ReactNode;

function SavedSteps({
  projectId,
  runId,
  renderParts,
}: {
  projectId: string;
  runId: string;
  renderParts: RenderParts;
}) {
  const history = useQuery({
    queryKey: keys.agentSession(projectId, 'run', runId),
    // A saved run is immutable. Finish the fetch even if its panel closes.
    staleTime: Infinity,
    queryFn: () =>
      fetchJson<{ parts: ChatPart[] }>(
        `/api/projects/${projectId}/chat/runs/${runId}/activity`,
        'Couldn’t load run activity',
      ),
  });
  if (history.isPending) {
    return (
      <TraceLine status="running">
        <TraceTitle>Loading the steps</TraceTitle>
      </TraceLine>
    );
  }
  if (history.isError) {
    return (
      <Button
        variant="ghost"
        size="xs"
        onClick={() => void history.refetch()}
        className="w-fit"
      >
        <TraceLine status="error">
          <TraceTitle>Couldn’t load the steps. Retry</TraceTitle>
        </TraceLine>
      </Button>
    );
  }
  const { parts } = history.data;
  return parts.length ? (
    renderParts(parts)
  ) : (
    <TraceLine status="pending">
      <TraceTitle>No saved steps</TraceTitle>
    </TraceLine>
  );
}

function StepsDisclosure({
  title,
  description,
  status,
  children,
}: {
  title: string;
  description: ReactNode;
  status?: 'running' | 'error';
  children: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const live = status === 'running';
  return (
    <TraceCollapsible open={live || open} onOpenChange={setOpen}>
      <TraceCollapsibleTrigger>
        <TraceLine status={status}>
          <TraceTitle>{title}</TraceTitle>
          <TraceDescription>{description}</TraceDescription>
        </TraceLine>
      </TraceCollapsibleTrigger>
      <TraceCollapsibleContent
        className={cn(
          'relative overflow-y-auto max-h-[40vh] flex scrollbar-thumb-accent',
          live ? 'flex-col-reverse' : 'flex-col scroll-fade',
        )}
      >
        <Trace className="py-1 pr-2">{children}</Trace>
      </TraceCollapsibleContent>
    </TraceCollapsible>
  );
}

export function RunActivity({
  projectId,
  segment,
  run,
  renderParts,
  leading,
}: {
  projectId: string;
  segment: RunSteps;
  run?: ActivityMarker['data'];
  renderParts: RenderParts;
  leading?: ReactNode;
}) {
  const live = run?.finishedAt === null;
  if (segment.parts?.length === 1 && !leading && !live) {
    return renderParts(segment.parts);
  }
  const finished = run?.finishedAt ?? null;
  const timed = run && finished !== null;
  return (
    <StepsDisclosure
      title={live ? 'Working for' : timed ? 'Worked for' : 'Worked'}
      description={
        live ? (
          <LiveElapsed since={run.startedAt} />
        ) : timed ? (
          <Elapsed milliseconds={finished - run.startedAt} />
        ) : (
          `${segment.count} ${segment.count === 1 ? 'step' : 'steps'}`
        )
      }
      status={live ? 'running' : undefined}
    >
      {leading}
      {segment.parts === null ? (
        <SavedSteps
          projectId={projectId}
          runId={segment.runId}
          renderParts={renderParts}
        />
      ) : (
        renderParts(segment.parts)
      )}
    </StepsDisclosure>
  );
}

export function FailedRunActivity({
  projectId,
  run,
  renderParts,
}: {
  projectId: string;
  run: FailedChatRun;
  renderParts: RenderParts;
}) {
  const stopped = run.status === 'STOPPED';
  return (
    <>
      {run.steps > 0 && (
        <div className="my-2">
          <StepsDisclosure
            title={stopped ? 'Stopped after' : 'Failed after'}
            description={
              <Elapsed milliseconds={run.finishedAt - run.startedAt} />
            }
            status={stopped ? undefined : 'error'}
          >
            <SavedSteps
              projectId={projectId}
              runId={run.id}
              renderParts={renderParts}
            />
          </StepsDisclosure>
        </div>
      )}
      {run.error && (
        <Alert variant={stopped ? 'default' : 'destructive'} className="mb-2">
          <TriangleAlertIcon />
          <AlertDescription>{run.error}</AlertDescription>
        </Alert>
      )}
    </>
  );
}
