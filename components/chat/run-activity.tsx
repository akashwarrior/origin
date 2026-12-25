"use client";

import { useReducedMotionConfig } from "motion/react";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";

import { NumberFlow } from "@/components/ui/number-flow";
import { Button } from "@/components/ui/button";
import { ScrollArea } from "@/components/ui/scroll-area";
import {
  Trace,
  TraceCollapsible,
  TraceCollapsibleContent,
  TraceCollapsibleTrigger,
  TraceDescription,
  TraceLine,
  TraceTitle,
} from "@/components/ui/trace";
import type { ActivityMarker, ChatPart, Segment } from "@/lib/project-chat/activity";
import { fetchJson, keys } from "@/lib/queries";

/** "12s" or "3m 4s", with each number rolling as it changes. */
function Elapsed({ milliseconds }: { milliseconds: number }) {
  const reduceMotion = useReducedMotionConfig();
  const total = Math.max(0, Math.floor(milliseconds / 1000));
  const minutes = Math.floor(total / 60);

  return (
    <span className="inline-flex tabular-nums">
      {minutes > 0 && <NumberFlow animated={!reduceMotion} value={minutes} suffix="m" className="mr-1" />}
      <NumberFlow animated={!reduceMotion} value={total % 60} suffix="s" />
    </span>
  );
}

/** The time since `since`, ticking every second: only this re-renders, not the run's steps. */
function LiveElapsed({ since }: { since: number }) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, []);
  return <Elapsed milliseconds={now - since} />;
}

/** A finished run's steps, by group; loaded once, when one of its groups is first opened. */
function useRunGroups(projectId: string, runId: string, enabled: boolean) {
  return useQuery({
    queryKey: keys.session(projectId, "run", runId),
    enabled,
    staleTime: Infinity,
    queryFn: ({ signal }) =>
      fetchJson<{ groups: ChatPart[][] }>(
        `/api/projects/${projectId}/chat/runs/${runId}/activity`,
        "Couldn’t load run activity",
        signal,
      ),
  });
}

/**
 * Steps behind one trace disclosure. While they are live it is open and follows the newest step;
 * once done it closes, and the reader can toggle it either way.
 */
function StepsDisclosure({
  live,
  title,
  description,
  status,
  parts,
  loading,
  failedToLoad,
  onRetry,
  onOpenChange,
  leading,
  renderParts,
}: {
  live: boolean;
  title: string;
  description?: ReactNode;
  status?: "running" | "error";
  parts?: ChatPart[];
  loading?: boolean;
  failedToLoad?: boolean;
  onRetry?: () => void;
  onOpenChange?: (open: boolean) => void;
  leading?: ReactNode;
  renderParts: (parts: ChatPart[]) => ReactNode;
}) {
  const [open, setOpen] = useState(live);
  const [wasLive, setWasLive] = useState(live);
  if (wasLive !== live) {
    setWasLive(live);
    setOpen(live);
  }
  const viewportRef = useRef<HTMLDivElement>(null);
  const pinned = useRef(true);

  // Keep the newest step in view unless the reader has scrolled up.
  useLayoutEffect(() => {
    if (!live || !open || !pinned.current) return;
    const viewport = viewportRef.current;
    if (viewport) viewport.scrollTop = viewport.scrollHeight;
  }, [live, parts, open]);

  return (
    <TraceCollapsible
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        onOpenChange?.(next);
      }}
    >
      <TraceCollapsibleTrigger>
        <TraceLine status={status}>
          <TraceTitle>{title}</TraceTitle>
          {description && <TraceDescription>{description}</TraceDescription>}
        </TraceLine>
      </TraceCollapsibleTrigger>
      <TraceCollapsibleContent>
        <ScrollArea
          viewportProps={{
            ref: viewportRef,
            className: "max-h-[40svh]",
            onScroll: ({ currentTarget }) => {
              pinned.current =
                currentTarget.scrollHeight - currentTarget.scrollTop - currentTarget.clientHeight < 48;
            },
          }}
        >
          <Trace className="py-1 pr-2">
            {leading}
            {parts?.length ? (
              renderParts(parts)
            ) : failedToLoad ? (
              <Button variant="ghost" size="xs" onClick={onRetry} className="w-fit">
                <TraceLine status="error">
                  <TraceTitle>Couldn’t load the steps. Retry</TraceTitle>
                </TraceLine>
              </Button>
            ) : leading && !live && !loading ? null : (
              <TraceLine status={live || loading ? "running" : "pending"}>
                <TraceTitle>
                  {live ? "Getting started" : loading ? "Loading the steps" : "No saved steps"}
                </TraceTitle>
              </TraceLine>
            )}
          </Trace>
        </ScrollArea>
      </TraceCollapsibleContent>
    </TraceCollapsible>
  );
}

const stepsLabel = (count: number) => `${count} ${count === 1 ? "step" : "steps"}`;

/**
 * A run's steps, in one disclosure that says how long the run took. A run of a single step shows
 * that step.
 */
export function WorkGroup({
  projectId,
  segment,
  run,
  live,
  renderParts,
  leading,
}: {
  projectId: string;
  segment: Extract<Segment, { type: "work" }>;
  /** The run the group belongs to. */
  run?: ActivityMarker["data"];
  /** The run is working. */
  live: boolean;
  renderParts: (parts: ChatPart[]) => ReactNode;
  /** Shown before the group's own steps: the subagent reports that woke the run. */
  leading?: ReactNode;
}) {
  const [opened, setOpened] = useState(false);
  const history = useRunGroups(projectId, segment.runId, segment.lazy && opened);
  if (!segment.lazy && segment.parts.length === 1 && !leading && !live) return renderParts(segment.parts);
  const parts = segment.lazy ? history.data?.groups[segment.group] : segment.parts;
  const finished = run?.finishedAt ?? null;
  const timed = segment.group === 0 && run && finished !== null;
  return (
    <StepsDisclosure
      live={live}
      title={live ? "Working for" : timed ? "Worked for" : "Worked"}
      description={
        live && run ? (
          <LiveElapsed since={run.startedAt} />
        ) : timed ? (
          <Elapsed milliseconds={finished - run.startedAt} />
        ) : (
          stepsLabel(segment.count)
        )
      }
      status={live ? "running" : undefined}
      parts={parts}
      loading={segment.lazy && history.isPending}
      failedToLoad={history.isError}
      onRetry={() => void history.refetch()}
      onOpenChange={(open) => open && setOpened(true)}
      leading={leading}
      renderParts={renderParts}
    />
  );
}

/** A run that failed or was stopped: what it did, loaded when opened, behind "Failed after". */
export function FailedRunActivity({
  projectId,
  activity,
  outcome,
  renderParts,
}: {
  projectId: string;
  activity: ActivityMarker["data"];
  outcome: "Stopped" | "Failed";
  renderParts: (parts: ChatPart[]) => ReactNode;
}) {
  const [opened, setOpened] = useState(false);
  const history = useRunGroups(projectId, activity.runId, opened);
  if (!activity.steps) return null;
  return (
    <StepsDisclosure
      live={false}
      title={`${outcome} after`}
      description={
        activity.finishedAt !== null ? (
          <Elapsed milliseconds={activity.finishedAt - activity.startedAt} />
        ) : undefined
      }
      status={outcome === "Failed" ? "error" : undefined}
      parts={history.data?.groups.flat()}
      loading={history.isPending && opened}
      failedToLoad={history.isError}
      onRetry={() => void history.refetch()}
      onOpenChange={(open) => open && setOpened(true)}
      renderParts={renderParts}
    />
  );
}
