import 'server-only';

import type {
  AgentEnvironment,
  AssetStore,
  MemoryStore,
  PlanItem,
} from '@/ai/environment';
import { AssetStatus } from '@/generated/prisma/enums';
import { isSupportedChatAttachmentType } from '@/lib/assets';
import prisma from '@/lib/prisma';
import { saveProjectAsset } from '@/lib/projects/uploads.server';
import { getAssetObjectBytes } from '@/lib/storage';
import { deleteMemoryNote, notesFor, saveMemoryNote } from './memory.server';
import { workspaceTools } from './container';
import type { SessionMachine } from './machine.server';
import { sessionBrowserHost } from './browser.server';
import { publishSessionPull, type PublishGrant } from './publication.server';

export function sessionAssets(projectId: string): AssetStore {
  return {
    describe: ids =>
      prisma.asset.findMany({
        where: { projectId, id: { in: ids }, status: AssetStatus.READY },
        select: { id: true, filename: true, mediaType: true },
      }),
    async read(id) {
      const { objectKey } = await prisma.asset.findFirstOrThrow({
        where: { projectId, id, status: AssetStatus.READY },
        select: { objectKey: true },
      });
      return getAssetObjectBytes(objectKey);
    },
    async save({ filename, mediaType, bytes }) {
      if (!isSupportedChatAttachmentType(mediaType)) {
        throw new Error(`Unsupported asset media type: ${mediaType}`);
      }
      return saveProjectAsset(projectId, {
        filename: filename.slice(0, 200) || 'image',
        mediaType,
        bytes,
      });
    },
  };
}

export function sessionEnvironment(
  projectId: string,
  machine: SessionMachine,
  assets: AssetStore,
  grant: PublishGrant | undefined,
  deadline?: number,
): AgentEnvironment & { assets: AssetStore; memory: MemoryStore } {
  let ownerId: Promise<string> | undefined;
  const owner = () =>
    (ownerId ??= prisma.project
      .findUniqueOrThrow({ where: { id: projectId }, select: { userId: true } })
      .then(p => p.userId));
  return {
    ...workspaceTools(machine, deadline),
    async savePlan(items) {
      await prisma.project.update({
        where: { id: projectId },
        data: { plan: items, updatedAt: new Date() },
      });
    },

    async readPlan() {
      const project = await prisma.project.findUnique({
        where: { id: projectId },
        select: { plan: true },
      });
      return Array.isArray(project?.plan) ? (project.plan as PlanItem[]) : [];
    },

    openPullRequest: grant
      ? request => publishSessionPull(projectId, machine, grant, request)
      : undefined,
    assets,
    memory: {
      list: async repositories => notesFor(await owner(), repositories),
      save: async ({ id, repository, content }) =>
        saveMemoryNote(await owner(), {
          id,
          repository,
          content,
          sourceProjectId: projectId,
        }),
      delete: async id => deleteMemoryNote(await owner(), id),
    },

    browser: sessionBrowserHost(projectId, machine),
  };
}
