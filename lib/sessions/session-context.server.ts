import "server-only";

import { subagentId } from "@/ai/subagents";
import type { ThreadStatus } from "@/generated/prisma/enums";

import { listRepositories } from "@/lib/github/repositories.server";
import prisma from "@/lib/prisma";
import { SUBAGENT_KINDS } from "@/lib/project-chat/threads.server";
import { errorMessage } from "@/lib/utils";
import { usesDaytona } from "./daytona";
import {
  describeMachine as inspectMachine,
  listActivePorts,
  machineSize,
  sessionCheckout,
} from "./machine.server";
import { getBrowser } from "./browser.server";
import { capMachineSize, describeMachine } from "./machines";

const REPOSITORIES_SHOWN = 20;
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
  const project = await prisma.project.findUniqueOrThrow({
    where: { id: projectId },
    select: {
      userId: true,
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
  });
  const connected = project.user.accounts.length > 0;
  const [machine, repositories, size, ports] = await Promise.all([
    inspectMachine(projectId, signal).catch((error) => ({
      nestedDocker: null,
      workspace: `(could not inspect: ${errorMessage(error, String(error))})`,
    })),
    connected
      ? listRepositories(project.userId)
          .then((page) => page.repositories)
          .catch(() => null)
      : [],
    machineSize(project).catch(() => capMachineSize(project)),
    listActivePorts(projectId, signal).catch(() => []),
  ]);

  const lines = [
    "# This session",
    `Machine: ${describeMachine({ system: project.machineSystem, ...size })}.`,
    machine.nestedDocker === null
      ? "Docker availability unknown. Check before using it."
      : machine.nestedDocker
        ? "Docker and Docker Compose are enabled."
        : "Docker and Docker Compose are disabled.",
    connected
      ? usesDaytona() && project.repository
        ? "GitHub: git and gh have read-only access to the selected repository. Publish with openPullRequest."
        : "GitHub: Origin handles checkout and publishing for the selected repository. Shell commands have no private GitHub access."
      : "GitHub: not connected. Public repositories can be cloned. Connect GitHub in Settings to work with private repositories.",
  ];
  if (project.repository) {
    lines.push(
      `Repository for this session: ${project.repository}, branch ${project.branch}, cloned to ${sessionCheckout(project.repository)} when the machine was created.`,
    );
  }
  if (repositories === null) {
    lines.push("", "Repositories: GitHub couldn't be reached.");
  } else if (repositories.length) {
    lines.push(
      "",
      "Repositories available for new sessions (only the selected repository is authorized for this session):",
    );
    for (const repo of repositories.slice(0, REPOSITORIES_SHOWN)) {
      lines.push(
        `- ${repo.fullName} (default branch ${repo.defaultBranch})${repo.description ? `: ${repo.description.slice(0, 120)}` : ""}`,
      );
    }
    if (repositories.length > REPOSITORIES_SHOWN)
      lines.push(`- and ${repositories.length - REPOSITORIES_SHOWN} more`);
  }
  lines.push("", "Currently in /workspace:", machine.workspace || "- (empty: nothing cloned yet)");
  const currentBrowser = getBrowser(projectId);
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
    for (const pr of project.pullRequests)
      lines.push(`- ${pr.repoFullName}#${pr.number} from ${pr.branch}: ${pr.url}`);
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
