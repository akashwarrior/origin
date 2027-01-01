import { after } from 'next/server';
import { z } from 'zod';

import {
  MAX_CHAT_ATTACHMENT_SIZE,
  MAX_CHAT_ATTACHMENTS,
  MAX_CHAT_ATTACHMENTS_SIZE,
  isSupportedChatAttachmentType,
} from '@/lib/assets';
import { HttpError, parseJson, privateJson } from '@/lib/http.server';
import { projectRoute } from '@/lib/projects/access.server';
import {
  createProjectUploads,
  expireProjectUploads,
  finalizeProjectUploads,
} from '@/lib/projects/uploads.server';

const INVALID = 'Invalid attachments';

const createSchema = z.strictObject({
  files: z
    .array(
      z.strictObject({
        filename: z.string().trim().min(1).max(255),
        mediaType: z.string().refine(isSupportedChatAttachmentType),
        size: z.int().positive().max(MAX_CHAT_ATTACHMENT_SIZE),
      }),
    )
    .min(1)
    .max(MAX_CHAT_ATTACHMENTS)
    .refine(
      files =>
        files.reduce((total, file) => total + file.size, 0) <=
        MAX_CHAT_ATTACHMENTS_SIZE,
    ),
});

const finalizeSchema = z.strictObject({
  assetIds: z
    .array(z.uuid())
    .min(1)
    .max(MAX_CHAT_ATTACHMENTS)
    .refine(ids => new Set(ids).size === ids.length),
});

export const POST = projectRoute(async (request, project) => {
  const { files } = await parseJson(request, createSchema, INVALID);
  const assets = await createProjectUploads(project.id, files);
  after(() => expireProjectUploads(project.id));
  return privateJson({ assets }, 201);
});

export const PATCH = projectRoute(async (request, project) => {
  const { assetIds } = await parseJson(request, finalizeSchema, INVALID);
  const files = await finalizeProjectUploads(project.id, assetIds);
  if (!files) {
    throw new HttpError(400, INVALID);
  }
  return privateJson({ files });
});
