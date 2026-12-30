import "server-only";

import type { AgentEnvironment, AssetStore, MemoryStore, PlanItem } from "@/ai/environment";
import { AssetStatus } from "@/generated/prisma/enums";
import { isSupportedChatAttachmentType, type SupportedChatAttachmentType } from "@/lib/assets";
import prisma from "@/lib/prisma";
import { saveProjectAsset } from "@/lib/projects/uploads.server";
import { getAssetObjectBytes } from "@/lib/storage";
import { deleteMemoryNote, notesFor, saveMemoryNote } from "./memory.server";
import { readFile, readFileBytes } from "./container";
import { sessionBrowserHost } from "./browser.server";
import { publishBranch, repositoryUrl } from "./git.server";
import { withSessionLink } from "./pr-body";
import { createPullRequest, requirePushAccess, updatePullRequest } from "@/lib/github/repositories.server";
import {
  ensureMachine,
  inspectMachine,
  runOnMachine,
  startBackground,
  WORKSPACE,
  writeMachineFile,
} from "./machine.server";

export function sessionEnvironment(
  projectId: string,
  deadline?: number,
): AgentEnvironment & { assets: AssetStore; memory: MemoryStore } {
  let ownerId: Promise<string> | undefined;
  const owner = () =>
    (ownerId ??= prisma.project
      .findUniqueOrThrow({ where: { id: projectId }, select: { userId: true } })
      .then((p) => p.userId));
  return {
    workspace: WORKSPACE,
    shellTimeoutSeconds: deadline ? 120 : undefined,
    run: (command, options) => runOnMachine(projectId, command, options, deadline),
    startBackground: (name, command, options) => startBackground(projectId, name, command, options),
    inspect: (script, options) => inspectMachine(projectId, script, options),
    readFile: async (path, signal) => readFile(await ensureMachine(projectId, signal), path, signal),
    readFileBytes: async (path, limit, signal) =>
      readFileBytes(await ensureMachine(projectId, signal), path, limit, signal),
    writeFile: (path, content, signal, revision) =>
      writeMachineFile(projectId, path, content, signal, revision),

    async savePlan(items) {
      await prisma.project.update({
        where: { id: projectId },
        data: { plan: items, updatedAt: new Date() },
      });
    },

    async readPlan() {
      const project = await prisma.project.findUnique({ where: { id: projectId }, select: { plan: true } });
      return Array.isArray(project?.plan) ? (project.plan as PlanItem[]) : [];
    },

    async openPullRequest({
      repoPath,
      signal,
      repository,
      branch,
      base: requestedBase,
      title,
      body: written,
      draft,
    }) {
      const body = withSessionLink(written, projectId);
      // The app's token reaches every repository the app is installed on, not just this person's.
      repositoryUrl(repository);
      const selected = await prisma.project.findUniqueOrThrow({
        where: { id: projectId },
        select: { repository: true, branch: true, userId: true },
      });
      if (selected.repository?.toLowerCase() !== repository.toLowerCase()) {
        throw new Error("Publish only to the repository selected for this session.");
      }
      const { token, defaultBranch } = await requirePushAccess(selected.userId, repository);
      if (branch === defaultBranch || branch === selected.branch) {
        throw new Error("Create a new agent/<topic> branch before publishing.");
      }
      const existing = await prisma.sessionPullRequest.findFirst({
        where: { projectId, repoFullName: repository, branch, state: { in: ["OPEN", "DRAFT"] } },
        orderBy: { createdAt: "desc" },
      });
      const base = existing?.base ?? requestedBase ?? defaultBranch;
      await publishBranch(
        await ensureMachine(projectId, signal),
        repository,
        repoPath,
        branch,
        base,
        token,
        signal,
      );
      const pr = existing
        ? await updatePullRequest(repository, existing.number, { title, body })
        : await createPullRequest(repository, {
            title,
            body,
            head: branch,
            base,
            draft,
          });
      const published = {
        title,
        url: pr.url,
        headSha: pr.headSha,
        nextSyncAt: new Date(),
        state: pr.state,
      };
      await prisma.sessionPullRequest.upsert({
        where: {
          projectId_repoFullName_number: {
            projectId,
            repoFullName: repository,
            number: pr.number,
          },
        },
        create: {
          projectId,
          repoFullName: repository,
          number: pr.number,
          ...published,
          branch,
          base,
        },
        update: {
          ...published,
          ci: null,
          review: null,
          conflict: false,
          checks: [],
          checkCount: 0,
          syncedAt: null,
        },
      });
      return {
        status: existing ? "updated" : "opened",
        number: pr.number,
        url: pr.url,
      };
    },

    assets: {
      describe: (ids) =>
        prisma.asset.findMany({
          where: { projectId, id: { in: ids }, status: AssetStatus.READY },
          select: { id: true, filename: true, mediaType: true },
        }),
      async read(id) {
        const { objectKey } = await prisma.asset.findFirstOrThrow({
          where: { projectId, id },
          select: { objectKey: true },
        });
        return getAssetObjectBytes(objectKey);
      },
      async save({ filename, mediaType, bytes }) {
        if (!isSupportedChatAttachmentType(mediaType)) {
          throw new Error(`Unsupported asset media type: ${mediaType}`);
        }
        return saveProjectAsset(projectId, {
          filename: filename.slice(0, 200) || "image",
          mediaType: mediaType as SupportedChatAttachmentType,
          bytes,
        });
      },
    },

    memory: {
      list: async (repositories) => notesFor(await owner(), repositories),
      save: async ({ id, repository, content }) =>
        saveMemoryNote(await owner(), {
          id,
          repository,
          content,
          sourceProjectId: projectId,
        }),
      delete: async (id) => deleteMemoryNote(await owner(), id),
    },

    browser: sessionBrowserHost(projectId),
  };
}
