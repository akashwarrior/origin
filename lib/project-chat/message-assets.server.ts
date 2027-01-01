import 'server-only';

import prisma from '@/lib/prisma';
import {
  type ChatFilePart,
  getAssetIdFromUrl,
  getAssetUrl,
  MAX_CHAT_ATTACHMENTS,
  MAX_CHAT_ATTACHMENTS_SIZE,
  isSupportedChatAttachmentType,
} from '@/lib/assets';
import { AssetStatus } from '@/generated/prisma/enums';
import { getMessageFiles } from './message';
import type { ProjectChatMessage } from './protocol';

function fileIds(files: ChatFilePart[]) {
  const ids = files
    .map(file => getAssetIdFromUrl(file.url))
    .filter(id => id !== null);
  return [...new Set(ids)];
}

export function messageAssetIds(messages: Pick<ProjectChatMessage, 'parts'>[]) {
  return fileIds(messages.flatMap(getMessageFiles));
}

export async function normalizeSubmittedMessageAssets(
  projectId: string,
  messages: ProjectChatMessage[],
): Promise<ProjectChatMessage[] | null> {
  const files = messages.flatMap(getMessageFiles);
  if (!files.length) {
    return messages;
  }
  if (files.length > MAX_CHAT_ATTACHMENTS) {
    return null;
  }
  const ids = fileIds(files);
  if (ids.length !== files.length) {
    return null;
  }
  const assets = await prisma.asset.findMany({
    where: {
      id: { in: ids },
      projectId,
      status: AssetStatus.READY,
    },
    select: {
      id: true,
      filename: true,
      mediaType: true,
      size: true,
    },
  });

  if (
    assets.length !== ids.length ||
    assets.some(asset => !isSupportedChatAttachmentType(asset.mediaType)) ||
    assets.reduce((total, asset) => total + asset.size, 0) >
      MAX_CHAT_ATTACHMENTS_SIZE
  ) {
    return null;
  }

  const byUrl = new Map(
    assets.map(({ id, filename, mediaType, size }) => {
      const url = getAssetUrl(id);
      return [
        url.toLowerCase(),
        { type: 'file' as const, url, filename, mediaType, size },
      ];
    }),
  );
  return messages.map(message => ({
    ...message,
    parts: message.parts.map(part =>
      part.type === 'file' ? byUrl.get(part.url.toLowerCase())! : part,
    ),
  }));
}
