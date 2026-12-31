import type { FileUIPart } from 'ai';

const ASSET_ID_PATTERN =
  '[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}';
const ASSET_URL_PATTERN = new RegExp(
  `^/api/assets/(${ASSET_ID_PATTERN})$`,
  'i',
);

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

export const ATTACHMENT_EXTENSIONS = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
  'image/gif': 'gif',
  'text/plain': 'txt',
} as const;

export type SupportedChatAttachmentType = keyof typeof ATTACHMENT_EXTENSIONS;
export const CHAT_ATTACHMENT_ACCEPT = Object.keys(ATTACHMENT_EXTENSIONS).join(
  ',',
);

export function isSupportedChatAttachmentType(
  mediaType: string,
): mediaType is SupportedChatAttachmentType {
  return Object.hasOwn(ATTACHMENT_EXTENSIONS, mediaType);
}

// The file explorer can preview more formats than the model accepts.
const imageTypes = new Map<string, string>([
  ['jpeg', 'image/jpeg'],
  ['svg', 'image/svg+xml'],
  ['avif', 'image/avif'],
  ['ico', 'image/x-icon'],
  ['bmp', 'image/bmp'],
]);
for (const [type, extension] of Object.entries(ATTACHMENT_EXTENSIONS)) {
  if (type.startsWith('image/')) {
    imageTypes.set(extension, type);
  }
}

export function imageMediaType(path: string) {
  const dot = path.lastIndexOf('.');
  return dot < 0
    ? undefined
    : imageTypes.get(path.slice(dot + 1).toLowerCase());
}
