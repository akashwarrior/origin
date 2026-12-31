import type { ChatFilePart } from '@/lib/assets';
import { sendJson } from '@/lib/queries';
import type { SignedUpload } from './uploads.server';

interface UploadOptions {
  signal?: AbortSignal;
  onProgress?: (percent: number) => void;
}

// XMLHttpRequest exposes upload progress while the browser sends the file to storage.
function uploadFile(
  { uploadUrl, headers }: SignedUpload,
  file: File,
  { signal, onProgress }: UploadOptions,
) {
  signal?.throwIfAborted();
  const request = new XMLHttpRequest();
  const abort = () => request.abort();
  request.open('PUT', uploadUrl);
  for (const [name, value] of Object.entries(headers)) {
    request.setRequestHeader(name, value);
  }
  if (onProgress) {
    request.upload.onprogress = ({ loaded, total }) => {
      if (total > 0) {
        onProgress(Math.min(99, Math.round((loaded / total) * 100)));
      }
    };
  }
  return new Promise<void>((resolve, reject) => {
    request.onload = () => {
      if (request.status >= 200 && request.status < 300) {
        resolve();
      } else {
        reject(new Error(`Attachment upload failed (${request.status})`));
      }
    };
    request.onerror = () =>
      reject(new Error('Failed to upload the attachment'));
    request.onabort = () =>
      reject(
        signal?.reason ?? new DOMException('Upload aborted', 'AbortError'),
      );
    signal?.addEventListener('abort', abort, { once: true });
    request.send(file);
  }).finally(() => signal?.removeEventListener('abort', abort));
}

export async function uploadProjectAsset(
  projectId: string,
  file: File,
  options: UploadOptions = {},
): Promise<ChatFilePart> {
  const url = `/api/projects/${projectId}/assets`;
  const {
    assets: [asset],
  } = await sendJson<{ assets: SignedUpload[] }>(
    url,
    'POST',
    { files: [{ filename: file.name, mediaType: file.type, size: file.size }] },
    'Failed to prepare the attachment',
    options.signal,
  );
  try {
    await uploadFile(asset, file, options);
    const {
      files: [stored],
    } = await sendJson<{ files: ChatFilePart[] }>(
      url,
      'PATCH',
      { assetIds: [asset.id] },
      'Failed to finish the attachment',
      options.signal,
    );
    options.onProgress?.(100);
    return stored;
  } catch (error) {
    // Let the user retry immediately. Expiration handles any missed cleanup.
    void fetch(`${url}/${asset.id}`, {
      method: 'DELETE',
      keepalive: true,
    }).catch(() => undefined);
    throw error;
  }
}
