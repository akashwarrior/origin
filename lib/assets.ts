import type { FileUIPart } from "ai";

const ASSET_ID_PATTERN = "[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}";
const ASSET_URL_PATTERN = new RegExp(`^/api/assets/(${ASSET_ID_PATTERN})$`, "i");

export function getAssetUrl(assetId: string) {
  return `/api/assets/${assetId}`;
}

export function getAssetIdFromUrl(url: string) {
  return ASSET_URL_PATTERN.exec(url)?.[1] ?? null;
}

export type ChatFilePart = FileUIPart & { size?: number };

const BYTES_PER_MB = 1024 * 1024;
export const MAX_CHAT_ATTACHMENTS = 8;
export const MAX_CHAT_ATTACHMENT_SIZE = 5 * BYTES_PER_MB;
export const MAX_CHAT_ATTACHMENTS_SIZE = 25 * BYTES_PER_MB;

export const SUPPORTED_CHAT_ATTACHMENT_TYPES = [
  "image/jpeg",
  "image/png",
  "image/webp",
  "image/gif",
  "text/plain",
] as const;

export type SupportedChatAttachmentType =
  (typeof SUPPORTED_CHAT_ATTACHMENT_TYPES)[number];

export const CHAT_ATTACHMENT_ACCEPT =
  SUPPORTED_CHAT_ATTACHMENT_TYPES.join(",");

export function isSupportedChatAttachmentType(mediaType: string) {
  return (SUPPORTED_CHAT_ATTACHMENT_TYPES as readonly string[]).includes(
    mediaType,
  );
}
