import 'server-only';

import prisma from '@/lib/prisma';
import {
  getAssetIdFromUrl,
  getAssetUrl,
  MAX_CHAT_ATTACHMENTS,
  MAX_CHAT_ATTACHMENTS_SIZE,
  isSupportedChatAttachmentType,
} from '@/lib/assets';
import { AssetStatus } from '@/generated/prisma/enums';
import type { ProjectChatMessage } from '@/lib/project-chat/protocol';

export async function normalizeSubmittedMessageAssets(
  projectId: string,
  message: ProjectChatMessage,
): Promise<ProjectChatMessage | null> {
  const fileParts = message.parts.filter(part => part.type === 'file');
  if (fileParts.length === 0) {
    return message;
  }
  if (fileParts.length > MAX_CHAT_ATTACHMENTS) {
    return null;
  }

  const assetIds = fileParts.map(part => getAssetIdFromUrl(part.url));
  if (
    assetIds.some(assetId => !assetId) ||
    new Set(assetIds).size !== assetIds.length
  ) {
    return null;
  }

  const trustedAssetIds = assetIds as string[];
  const assets = await prisma.asset.findMany({
    where: {
      id: { in: trustedAssetIds },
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
    assets.length !== trustedAssetIds.length ||
    assets.some(asset => !isSupportedChatAttachmentType(asset.mediaType)) ||
    assets.reduce((total, asset) => total + asset.size, 0) >
      MAX_CHAT_ATTACHMENTS_SIZE
  ) {
    return null;
  }

  const assetById = new Map(assets.map(asset => [asset.id, asset]));
  return {
    ...message,
    parts: message.parts.map(part => {
      if (part.type !== 'file') {
        return part;
      }

      const assetId = getAssetIdFromUrl(part.url)!;
      const asset = assetById.get(assetId)!;
      return {
        ...part,
        url: getAssetUrl(asset.id),
        filename: asset.filename,
        mediaType: asset.mediaType,
        size: asset.size,
      };
    }),
  };
}
