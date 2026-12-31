import 'server-only';

import { AssetStatus } from '@/generated/prisma/enums';
import type { Asset } from '@/generated/prisma/client';
import {
  getAssetUrl,
  isSupportedChatAttachmentType,
  type ChatFilePart,
  MAX_CHAT_ATTACHMENT_SIZE,
  MAX_CHAT_ATTACHMENTS_SIZE,
  type SupportedChatAttachmentType,
} from '@/lib/assets';
import prisma from '@/lib/prisma';
import {
  createAssetObjectKey,
  createAssetUploadUrl,
  deleteStoredObjects,
  putAssetObject,
  validateStoredAttachment,
  UPLOAD_RECHECK_MS,
} from '@/lib/storage';

const STALE_AFTER_MS = 24 * 60 * 60 * 1_000;
const CLEANUP_BATCH_SIZE = 8;

export async function discardProjectUpload(
  asset: Pick<Asset, 'id' | 'projectId' | 'objectKey' | 'status' | 'updatedAt'>,
) {
  const where = {
    id: asset.id,
    projectId: asset.projectId,
    claimedAt: null,
  };
  const reserved = await prisma.asset.updateMany({
    where: { ...where, status: asset.status, updatedAt: asset.updatedAt },
    data: { status: AssetStatus.DELETING },
  });
  if (!reserved.count) {
    return false;
  }
  await deleteStoredObjects([asset.objectKey]);
  // Keep the key until any upload still in flight has had time to finish.
  if (Date.now() - asset.updatedAt.getTime() >= UPLOAD_RECHECK_MS) {
    await prisma.asset.deleteMany({
      where: { ...where, status: AssetStatus.DELETING },
    });
  }
  return true;
}

export async function expireProjectUploads(projectId?: string) {
  const now = Date.now();
  const assets = await prisma.asset.findMany({
    where: {
      projectId,
      claimedAt: null,
      OR: [
        {
          status: AssetStatus.DELETING,
          updatedAt: { lt: new Date(now - UPLOAD_RECHECK_MS) },
        },
        { updatedAt: { lt: new Date(now - STALE_AFTER_MS) } },
      ],
    },
    orderBy: { updatedAt: 'asc' },
    take: projectId ? CLEANUP_BATCH_SIZE : 64,
    select: {
      id: true,
      projectId: true,
      objectKey: true,
      status: true,
      updatedAt: true,
    },
  });
  for (let i = 0; i < assets.length; i += CLEANUP_BATCH_SIZE) {
    const batch = assets.slice(i, i + CLEANUP_BATCH_SIZE);
    await Promise.all(
      batch.map(asset =>
        discardProjectUpload(asset).catch(error =>
          console.error('Upload cleanup failed', error),
        ),
      ),
    );
  }
}

interface UploadRequest {
  filename: string;
  mediaType: SupportedChatAttachmentType;
  size: number;
}

export interface SignedUpload {
  id: string;
  uploadUrl: string;
  headers: Record<string, string>;
}

function newAsset(
  projectId: string,
  { filename, mediaType, size }: UploadRequest,
) {
  const id = crypto.randomUUID();
  return {
    id,
    projectId,
    filename,
    mediaType,
    size,
    objectKey: createAssetObjectKey(projectId, id, mediaType),
  };
}

export async function saveProjectAsset(
  projectId: string,
  {
    filename,
    mediaType,
    bytes,
  }: {
    filename: string;
    mediaType: SupportedChatAttachmentType;
    bytes: Uint8Array;
  },
) {
  const asset = newAsset(projectId, {
    filename,
    mediaType,
    size: bytes.byteLength,
  });
  // Reserve first so an interrupted write can be cleaned up.
  await prisma.asset.create({ data: asset, select: { id: true } });
  await putAssetObject(asset.objectKey, mediaType, bytes);
  await prisma.asset.update({
    where: { id: asset.id, status: AssetStatus.PENDING },
    data: { status: AssetStatus.READY, claimedAt: new Date() },
    select: { id: true },
  });
  return { id: asset.id, url: getAssetUrl(asset.id) };
}

export async function createProjectUploads(
  projectId: string,
  files: UploadRequest[],
): Promise<SignedUpload[]> {
  const assets = files.map(file => newAsset(projectId, file));
  const uploads = await Promise.all(
    assets.map(async ({ id, objectKey, mediaType, size }) => ({
      id,
      uploadUrl: await createAssetUploadUrl(objectKey, mediaType, size),
      headers: { 'Content-Type': mediaType },
    })),
  );
  await prisma.asset.createMany({ data: assets });
  return uploads;
}

export async function finalizeProjectUploads(
  projectId: string,
  assetIds: string[],
): Promise<ChatFilePart[] | null> {
  const assets = await prisma.asset.findMany({
    where: {
      id: { in: assetIds },
      projectId,
      status: { in: [AssetStatus.PENDING, AssetStatus.READY] },
    },
    select: {
      id: true,
      objectKey: true,
      filename: true,
      mediaType: true,
      size: true,
      status: true,
    },
  });
  if (
    assets.length !== assetIds.length ||
    assets.reduce((total, asset) => total + asset.size, 0) >
      MAX_CHAT_ATTACHMENTS_SIZE
  ) {
    return null;
  }

  const pending = assets.filter(asset => asset.status === AssetStatus.PENDING);
  if (pending.length) {
    const results = await Promise.all(
      pending.map(async ({ id, objectKey, mediaType, size }) => {
        if (
          size > MAX_CHAT_ATTACHMENT_SIZE ||
          !isSupportedChatAttachmentType(mediaType)
        ) {
          return id;
        }
        const stored = await validateStoredAttachment(objectKey, mediaType);
        return stored?.size === size ? null : id;
      }),
    );
    const failed = results.filter(id => id !== null);
    // Leave valid files pending if another file in the batch failed.
    const ids = failed.length ? failed : pending.map(asset => asset.id);
    const { count } = await prisma.asset.updateMany({
      where: {
        id: { in: ids },
        projectId,
        status: AssetStatus.PENDING,
        claimedAt: null,
      },
      data: { status: failed.length ? AssetStatus.FAILED : AssetStatus.READY },
    });
    if (failed.length || count !== ids.length) {
      return null;
    }
  }

  const byId = new Map(assets.map(asset => [asset.id, asset]));
  return assetIds.map(id => {
    const { filename, mediaType, size } = byId.get(id)!;
    return { type: 'file', filename, mediaType, url: getAssetUrl(id), size };
  });
}
