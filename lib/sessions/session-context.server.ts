import "server-only";

import { subagentId } from "@/ai/subagents";
import type { ThreadStatus } from "@/generated/prisma/enums";

import prisma from "@/lib/prisma";
import { SUBAGENT_KINDS } from "@/lib/project-chat/threads.server";
import { errorMessage } from "@/lib/utils";
import { usesDaytona } from "./machine-runtime";
import { checkoutPath } from "./git.server";
import { inspectMachine, listActivePorts, machineSize, PRUNED, WORKSPACE } from "./machine.server";
import { getBrowser } from "./browser.server";
import { capMachineSize, describeMachine } from "./machines";

const SUBAGENTS_SHOWN = 20;

const SUBAGENT_STATUS: Record<ThreadStatus, string> = {
  QUEUED: "queued",
  RUNNING: "running",
  IDLE: "waiting on its subagents",
  DONE: "done",
  STOPPED: "stopped",
  FAILED: "failed",
};

/** The facts about this session the agent needs at the start of each turn. */
export async function buildSessionContext(projectId: string, signal?: AbortSignal) {
  const [project, workspace, ports, currentBrowser] = await Promise.all([
    prisma.project.findUniqueOrThrow({
      where: { id: projectId },
      select: {
        machineSystem: true,
        cpus: true,
        memoryGb: true,
        repository: true,
        branch: true,
        user: { select: { accounts: { where: { providerId: "github" }, select: { id: true } } } },
        pullRequests: {
          select: { repoFullName: true, number: true, url: true, branch: true },
          orderBy: { createdAt: "asc" },
        },
        // The session agent's own subagents, newest first: the ones it can message instead of starting another.
        threads: {
          where: { depth: 1, kind: { in: [...SUBAGENT_KINDS] } },
          select: { path: true, kind: true, status: true, title: true },
          orderBy: { createdAt: "desc" },
          take: SUBAGENTS_SHOWN,
        },
      },
    }),
    describeWorkspace(projectId, signal).catch(
      (error) => `(could not inspect: ${errorMessage(error, String(error))})`,
    ),
    listActivePorts(projectId, signal).catch(() => []),
    getBrowser(projectId, signal),
  ]);
  const connected = project.user.accounts.length > 0;
  const size = await machineSize(project).catch(() => capMachineSize(project));

  const lines = [
    "# This session",
    `Machine: ${describeMachine({ system: project.machineSystem, ...size })}.`,
    usesDaytona ? "Docker and Docker Compose are disabled." : "Docker and Docker Compose are enabled.",
  ];
  if (!connected) {
    lines.push("GitHub: not connected. Connect GitHub in Settings to work with private repositories.");
  } else if (!project.repository) {
    lines.push("GitHub: no repository selected. Start a new session with a repository to publish changes.");
  } else {
    lines.push(
      usesDaytona
        ? "GitHub: read-only Git access to the selected repository. Publish with openPullRequest."
        : "GitHub: Origin handles checkout and publishing. Shell commands have no private GitHub access.",
    );
  }
  if (project.repository) {
    lines.push(
      `Repository for this session: ${project.repository}, starting branch ${project.branch}, checkout path ${checkoutPath(WORKSPACE, project.repository)}.`,
    );
  }
  lines.push("", "Currently in /workspace:", workspace || "- (empty: nothing cloned yet)");
  if (ports.length || (currentBrowser && currentBrowser.url && currentBrowser.url !== "about:blank")) {
    lines.push("", "Active web servers & Browser tab:");
    for (const entry of ports) {
      lines.push(
        `- Port ${entry.port}${entry.process ? ` (${entry.process})` : ""}: internal ${entry.url}${entry.previewUrl ? `, preview ${entry.previewUrl}` : ""}`,
      );
    }
    if (currentBrowser && currentBrowser.url && currentBrowser.url !== "about:blank") {
      lines.push(
        `- Browser tab is open at ${currentBrowser.url}${currentBrowser.title ? ` (“${currentBrowser.title}”)` : ""}.`,
      );
    }
  }
  if (project.pullRequests.length) {
    lines.push("", "Pull requests opened in this session:");
    for (const pr of project.pullRequests) {
      lines.push(`- ${pr.repoFullName}#${pr.number} from ${pr.branch}: ${pr.url}`);
    }
  }
  if (project.threads.length) {
    lines.push("", "Your subagents, newest first (each keeps its conversation; messageSubagent reuses one):");
    for (const thread of project.threads) {
      lines.push(
        `- ${subagentId(thread.path)} (${thread.kind === "EXPLORE" ? "explore" : "worker"}, ${SUBAGENT_STATUS[thread.status]}): ${thread.title ?? "untitled"}`,
      );
    }
  }
  return lines.join("\n");
}

/** What is on the machine now, for the agent's context at the start of a turn. */
export async function describeWorkspace(projectId: string, signal?: AbortSignal) {
  const result = await inspectMachine(
    projectId,
    `
shopt -s nullglob dotglob
for d in *; do
  case "$d" in ${PRUNED.join("|")}) continue ;; esac
  if [ -d "$d/.git" ]; then
    echo "- ${WORKSPACE}/$d (git: $(git -C "$d" rev-parse --abbrev-ref HEAD 2>/dev/null), $(git -C "$d" status --porcelain 2>/dev/null | wc -l) uncommitted changes)"
  else
    echo "- ${WORKSPACE}/$d"
  fi
done 2>/dev/null | head -n 30
for f in /tmp/agent/bg-*.pid; do
  n=$(basename "$f" .pid); p=$(cat "$f"); kill -0 -- -"$p" 2>/dev/null && echo "- background process '\${n#bg-}' is running (log /tmp/agent/$n.log)"
done
true`,
    { signal, timeoutMs: 20_000 },
  );
  if (result.exitCode !== 0) {
    throw new Error(result.stderr.trim() || "Could not inspect the session machine");
  }
  return result.stdout.trim();
}
