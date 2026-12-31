'use client';

import type { ChatFilePart } from '@/lib/assets';
import { sendJson } from '@/lib/queries';

/**
 * Attachments go straight to storage: the app hands out an upload URL, the browser PUTs the file
 * there (with progress), and the app then checks it arrived and returns it as a chat file part.
 */

const assetsUrl = (projectId: string) => `/api/projects/${projectId}/assets`;

function deleteAsset(projectId: string, assetId: string) {
  // keepalive: it still goes out when the page is closing.
  return fetch(`${assetsUrl(projectId)}/${assetId}`, {
    method: 'DELETE',
    keepalive: true,
  });
}

function aborted() {
  return new DOMException('Upload aborted', 'AbortError');
}

/** PUTs the file to storage, reporting bytes sent (fetch can't report upload progress). */
function put(
  url: string,
  headers: Record<string, string>,
  file: File,
  signal: AbortSignal | undefined,
  onProgress: (loaded: number) => void,
) {
  return new Promise<void>((resolve, reject) => {
    if (signal?.aborted) {
      return reject(aborted());
    }
    const request = new XMLHttpRequest();
    const abort = () => request.abort();
    const settle = (error?: Error) => {
      signal?.removeEventListener('abort', abort);
      if (error) {
        reject(error);
      } else {
        resolve();
      }
    };
    request.open('PUT', url);
    for (const [name, value] of Object.entries(headers)) {
      request.setRequestHeader(name, value);
    }
    request.upload.onprogress = event =>
      event.lengthComputable && onProgress(event.loaded);
    request.onload = () =>
      settle(
        request.status >= 200 && request.status < 300
          ? undefined
          : new Error(`Attachment upload failed (${request.status})`),
      );
    request.onerror = () =>
      settle(new Error('Failed to upload the attachment'));
    request.onabort = () => settle(aborted());
    signal?.addEventListener('abort', abort, { once: true });
    request.send(file);
  });
}

/** Uploads one attachment; if anything fails on the way, what was stored is deleted again. */
export async function uploadProjectAsset(
  projectId: string,
  file: File,
  {
    signal,
    onProgress,
  }: { signal?: AbortSignal; onProgress?: (progress: number) => void } = {},
): Promise<ChatFilePart> {
  const {
    assets: [asset],
  } = await sendJson<{
    assets: Array<{
      id: string;
      uploadUrl: string;
      headers: Record<string, string>;
    }>;
  }>(
    assetsUrl(projectId),
    'POST',
    { files: [{ filename: file.name, mediaType: file.type, size: file.size }] },
    'Failed to prepare the attachment',
    signal,
  );
  try {
    await put(asset.uploadUrl, asset.headers, file, signal, loaded => {
      if (file.size > 0) {
        onProgress?.(Math.min(99, Math.round((loaded / file.size) * 100)));
      }
    });
    const {
      files: [stored],
    } = await sendJson<{ files: ChatFilePart[] }>(
      assetsUrl(projectId),
      'PATCH',
      { assetIds: [asset.id] },
      'Failed to finish the attachment',
      signal,
    );
    onProgress?.(100);
    return stored;
  } catch (error) {
    await deleteAsset(projectId, asset.id).catch(() => undefined);
    throw error;
  }
}
