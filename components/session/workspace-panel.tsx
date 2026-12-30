"use client";

import Link from "next/link";
import { useState } from "react";
import { type LucideIcon } from "lucide-react";
import {
  CircleCheckIcon,
  CircleDashedIcon,
  FileDiffIcon,
  GitBranchIcon,
  ListChecksIcon,
  MoonIcon,
  SquareTerminalIcon,
} from "@/components/common/contour";

import { isActive } from "@/components/chat/subagents";
import { orbSeed, SubagentDots } from "@/components/common/glyphs";
import { PrStatusIcon } from "@/components/review/pr-badges";
import { pullDescription } from "@/lib/sessions/session-outcome";
import { SessionStatusIcon, sessionStatusLabel } from "@/components/common/session-status";
import { LoadingLines, Placeholder } from "@/components/common/states";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { DiffLines, FilePatch } from "@/components/session/file-patch";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemGroup,
  ItemMedia,
  ItemTitle,
} from "@/components/ui/item";
import { Progress } from "@/components/ui/progress";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Spinner } from "@/components/ui/spinner";
import { useBackgroundProcesses, useFileDiff, useMachineAction, useSessionDiff } from "@/hooks/use-sessions";
import type { WorkspaceTabs } from "@/hooks/use-workspace-tabs";
import { pullRequestPath } from "@/lib/github/pull-request-review";
import { describeMachine } from "@/lib/sessions/machines";
import type { PlanItem, RepoDiff, SessionDetails } from "@/lib/sessions/session-types";
import { cn } from "@/lib/utils";

export function MachineUnavailable({ session, icon }: { session: SessionDetails; icon: LucideIcon }) {
  const machine = useMachineAction(session.id);
  if (session.machineState === "MISSING") {
    return (
      <Placeholder
        icon={icon}
        title="Workspace missing"
        description={
          <span className="wrap-anywhere">
            {session.machineError || "Daytona could not find this workspace."}{" "}
            {session.backupAt
              ? `Restore source files saved ${new Date(session.backupAt).toLocaleString()}. Later changes and installed packages won’t be restored.`
              : "No source backup is available. Pushed commits are still on GitHub."}
          </span>
        }
      >
        {session.backupAt && (
          <Button
            size="sm"
            variant="outline"
            disabled={machine.isPending}
            onClick={() => machine.mutate("restore")}
          >
            {machine.isPending && <Spinner />}Restore backup
          </Button>
        )}
      </Placeholder>
    );
  }
  if (session.machineState === "STOPPING" || session.machineState === "ARCHIVING") {
    return (
      <Placeholder
        icon={icon}
        title={session.machineState === "STOPPING" ? "Stopping the machine" : "Archiving the workspace"}
        description="Your files will be available when you resume."
      />
    );
  }
  if (session.machineState === "BOOTING") {
    return (
      <Placeholder
        icon={icon}
        title="Preparing your workspace"
        description="Starting or restoring a machine can take a few minutes."
      />
    );
  }
  if (session.machineState === "NONE") {
    return (
      <Placeholder icon={icon} title="No machine yet" description="The machine starts with the first task." />
    );
  }
  const archived = session.machineState === "ARCHIVED";
  const failed = session.machineState === "FAILED";
  return (
    <Placeholder
      icon={failed ? icon : MoonIcon}
      title={failed ? "Machine unavailable" : archived ? "Workspace archived" : "The machine is asleep"}
      description={
        failed ? (
          <span className="wrap-anywhere">{session.machineError || "Try starting the machine again."}</span>
        ) : archived ? (
          "Your files are saved. Resuming an archived workspace can take a little longer."
        ) : (
          "Your files are saved. Resume to pick up where you left off."
        )
      }
    >
      <Button
        size="sm"
        variant="outline"
        disabled={machine.isPending}
        onClick={() => machine.mutate("resume")}
      >
        {machine.isPending && <Spinner />}
        {failed ? "Try again" : "Resume"}
      </Button>
    </Placeholder>
  );
}

function FileChanges({
  id,
  repo,
  file,
  expanded,
  enabled,
}: {
  id: string;
  repo: string;
  file: RepoDiff["files"][number];
  expanded: boolean;
  enabled: boolean;
}) {
  const [open, setOpen] = useState(expanded);
  const diff = useFileDiff(id, repo, file.path, enabled && open);
  return (
    <FilePatch file={file} open={open} onOpenChange={setOpen}>
      {diff.isError ? (
        <p className="p-3 text-xs text-destructive">{diff.error.message}</p>
      ) : diff.data ? (
        <DiffLines chunk={diff.data.chunk || "No changes remaining."} />
      ) : (
        <LoadingLines />
      )}
      {diff.data?.truncated && (
        <p className="p-3 text-xs text-muted-foreground">Only the beginning of this patch is shown.</p>
      )}
    </FilePatch>
  );
}

function RepoChanges({ id, repo, enabled }: { id: string; repo: RepoDiff; enabled: boolean }) {
  return (
    <section className="flex flex-col gap-2">
      <div className="flex items-center gap-2 text-sm">
        <span className="font-medium">{repo.repo === "." ? "workspace" : repo.repo}</span>
        <Badge variant="outline" className="font-mono">
          <GitBranchIcon />
          {repo.branch}
        </Badge>
        <span className="text-xs text-muted-foreground">vs {repo.base}</span>
      </div>
      <div className="overflow-hidden rounded-lg border">
        {repo.files.map((file, index) => (
          <FileChanges
            key={file.path}
            id={id}
            repo={repo.repo}
            file={file}
            expanded={index < 3}
            enabled={enabled}
          />
        ))}
      </div>
    </section>
  );
}

export function ChangesTab({ session, active: enabled }: { session: SessionDetails; active: boolean }) {
  const running = session.machineState === "RUNNING";
  const diff = useSessionDiff(session.id, running && enabled);
  if (!running) {
    return <MachineUnavailable session={session} icon={FileDiffIcon} />;
  }
  if (diff.isLoading) {
    return <LoadingLines />;
  }
  if (diff.isError || (diff.data?.truncated && !diff.data.repos.length)) {
    return (
      <Placeholder
        icon={FileDiffIcon}
        title="Couldn’t show changes"
        description={diff.error?.message ?? "The list of changed files is too large to display."}
      />
    );
  }
  if (!diff.data?.repos.length) {
    return (
      <Placeholder
        icon={FileDiffIcon}
        title="No changes yet"
        description="Edits to repositories in /workspace show up here as a diff against their default branch."
      />
    );
  }
  return (
    <ScrollArea className="h-full">
      <div className="flex flex-col gap-6 p-4">
        {diff.data.repos.map((repo) => (
          <RepoChanges id={session.id} key={repo.repo} repo={repo} enabled={enabled} />
        ))}
        {diff.data.truncated && (
          <p className="text-xs text-muted-foreground">The diff is too large to show in full.</p>
        )}
      </div>
    </ScrollArea>
  );
}

/* Progress: what the agent is doing now, its plan, and what it has done so far */

function Section({
  title,
  aside,
  children,
}: {
  title: string;
  aside?: React.ReactNode;
  children: React.ReactNode;
}) {
  return (
    <section className="flex flex-col gap-2">
      <div className="flex items-center justify-between gap-2 px-1 text-xs font-medium text-muted-foreground">
        <h3>{title}</h3>
        {aside}
      </div>
      {children}
    </section>
  );
}

const openRow = "cursor-pointer text-left hover:bg-muted";

function PlanList({ plan }: { plan: PlanItem[] }) {
  const done = plan.filter((item) => item.status === "done").length;
  return (
    <Section
      title="Plan"
      aside={
        <span className="tabular-nums">
          {done}/{plan.length} done
        </span>
      }
    >
      <Progress value={(done / plan.length) * 100} className="mx-1 w-auto" />
      <ItemGroup className="gap-0.5">
        {plan.map((item, index) => (
          <Item key={index} size="xs" variant={item.status === "in_progress" ? "muted" : "default"}>
            <ItemMedia>
              {item.status === "done" ? (
                <CircleCheckIcon className="size-4 text-chart-2" />
              ) : item.status === "in_progress" ? (
                <Spinner className="size-4 text-primary" />
              ) : (
                <CircleDashedIcon className="size-4 text-muted-foreground" />
              )}
            </ItemMedia>
            <ItemContent>
              <ItemTitle
                className={cn(
                  "font-normal",
                  item.status === "done" && "text-muted-foreground line-through",
                  item.status === "in_progress" && "font-medium",
                )}
              >
                {item.title}
              </ItemTitle>
            </ItemContent>
          </Item>
        ))}
      </ItemGroup>
    </Section>
  );
}

export function ProgressView({
  session,
  active,
  onOpenTab,
}: {
  session: SessionDetails;
  active: boolean;
  onOpenTab: WorkspaceTabs["open"];
}) {
  const running = session.machineState === "RUNNING";
  const machineLabel = {
    RUNNING: "running",
    BOOTING: "starting",
    ARCHIVED: "archived",
    ARCHIVING: "archiving",
    STOPPING: "stopping",
    MISSING: "missing",
    FAILED: "failed",
    NONE: "not started",
    SLEEPING: "asleep",
  }[session.machineState];
  const processes = (useBackgroundProcesses(session.id, active && running).data ?? []).filter(
    (process) => process.running,
  );
  const diff = useSessionDiff(session.id, active && running);
  const subagents = session.subagents.filter(isActive);
  const changes = (diff.data?.repos ?? []).map((repo) => ({
    repo,
    added: repo.files.reduce((total, file) => total + file.added, 0),
    removed: repo.files.reduce((total, file) => total + file.removed, 0),
  }));
  const working = subagents.length > 0 || processes.length > 0;
  const empty = !session.plan?.length && !working && !changes.length && !session.pullRequests.length;

  return (
    <ScrollArea className="h-full">
      <div className="flex flex-col gap-6 p-4">
        <Item size="sm" variant="muted">
          <ItemMedia>
            <SessionStatusIcon status={session.status} />
          </ItemMedia>
          <ItemContent>
            <ItemTitle>{sessionStatusLabel(session.status)}</ItemTitle>
            <ItemDescription>
              {describeMachine(session.machine)} · machine {machineLabel}
            </ItemDescription>
          </ItemContent>
        </Item>

        {session.machineState === "MISSING" ? (
          <MachineUnavailable session={session} icon={FileDiffIcon} />
        ) : (
          (session.backupAt || session.backupFailed) && (
            <p className="text-xs text-muted-foreground">
              {session.backupFailed && (
                <span className="text-destructive">
                  {session.machineState === "RUNNING" && session.machineError
                    ? session.machineError
                    : "Latest source backup failed."}{" "}
                </span>
              )}
              {session.backupAt && <>Source files backed up {new Date(session.backupAt).toLocaleString()}</>}
            </p>
          )
        )}
        {session.plan?.length ? <PlanList plan={session.plan} /> : null}

        {working && (
          <Section title="Working now">
            <ItemGroup className="gap-0.5">
              {subagents.map((agent) => (
                <Item
                  key={agent.threadId}
                  size="xs"
                  className={openRow}
                  render={
                    <button
                      type="button"
                      onClick={() => onOpenTab("subagent", { threadId: agent.threadId, title: agent.name })}
                    />
                  }
                >
                  <ItemMedia>
                    <SubagentDots
                      seed={orbSeed(agent.threadId)}
                      pace={
                        agent.status === "queued" ? "queued" : agent.status === "waiting" ? "wait" : "still"
                      }
                    />
                  </ItemMedia>
                  <ItemContent>
                    <ItemTitle className="font-normal">{agent.title}</ItemTitle>
                  </ItemContent>
                  <ItemActions className="text-xs text-muted-foreground">
                    {agent.name} · {agent.status}
                  </ItemActions>
                </Item>
              ))}
              {processes.map((process) => (
                <Item
                  key={process.name}
                  size="xs"
                  className={openRow}
                  render={
                    <button type="button" onClick={() => onOpenTab("process", { process: process.name })} />
                  }
                >
                  <ItemMedia>
                    <SquareTerminalIcon className="size-4 text-muted-foreground" />
                  </ItemMedia>
                  <ItemContent>
                    <ItemTitle className="font-mono text-xs font-normal">{process.name}</ItemTitle>
                  </ItemContent>
                  <ItemActions className="text-xs text-muted-foreground">running</ItemActions>
                </Item>
              ))}
            </ItemGroup>
          </Section>
        )}

        {changes.length > 0 && (
          <Section title="Changes">
            <ItemGroup className="gap-0.5">
              {changes.map(({ repo, added, removed }) => (
                <Item
                  key={repo.repo}
                  size="xs"
                  className={openRow}
                  render={<button type="button" onClick={() => onOpenTab("changes")} />}
                >
                  <ItemMedia>
                    <FileDiffIcon className="size-4 text-muted-foreground" />
                  </ItemMedia>
                  <ItemContent>
                    <ItemTitle className="font-normal">
                      {repo.repo === "." ? "workspace" : repo.repo}
                      <span className="font-mono text-xs text-muted-foreground">{repo.branch}</span>
                    </ItemTitle>
                  </ItemContent>
                  <ItemActions className="text-xs tabular-nums">
                    <span className="text-muted-foreground">
                      {repo.files.length} {repo.files.length === 1 ? "file" : "files"}
                    </span>
                    <span className="text-chart-2">+{added}</span>
                    <span className="text-destructive">−{removed}</span>
                  </ItemActions>
                </Item>
              ))}
            </ItemGroup>
          </Section>
        )}

        {session.pullRequests.length > 0 && (
          <Section title="Pull requests">
            <ItemGroup className="gap-0.5">
              {session.pullRequests.map((pr) => {
                const [owner, repo] = pr.repoFullName.split("/");
                return (
                  <Item
                    key={pr.id}
                    size="xs"
                    render={<Link href={pullRequestPath({ owner, repo, number: pr.number })} />}
                  >
                    <ItemMedia>
                      <PrStatusIcon state={pr.state} />
                    </ItemMedia>
                    <ItemContent>
                      <ItemTitle className="font-normal">{pr.title}</ItemTitle>
                      <ItemDescription>{pullDescription(pr)}</ItemDescription>
                    </ItemContent>
                    <ItemActions className="text-xs text-muted-foreground">
                      {repo}#{pr.number}
                    </ItemActions>
                  </Item>
                );
              })}
            </ItemGroup>
          </Section>
        )}

        {empty && (
          <Placeholder
            icon={ListChecksIcon}
            title="Nothing yet"
            description="The agent's plan, the subagents and processes at work, and what it has changed show up here."
          />
        )}
      </div>
    </ScrollArea>
  );
}
