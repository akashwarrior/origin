import 'server-only';

import {
  DeleteObjectsCommand,
  GetObjectCommand,
  HeadObjectCommand,
  ListObjectsV2Command,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';

import {
  ATTACHMENT_EXTENSIONS,
  type SupportedChatAttachmentType,
} from '@/lib/assets';

/** Chat attachments in S3-compatible object storage (MinIO locally). */

const UPLOAD_URL_TTL_SECONDS = 5 * 60;
// A PUT started before its URL expired can finish after cancellation.
export const UPLOAD_RECHECK_MS = (UPLOAD_URL_TTL_SECONDS + 60) * 1000;
const DOWNLOAD_URL_TTL_SECONDS = 24 * 60 * 60;

const local = globalThis as typeof globalThis & {
  storage?: { client: S3Client; bucket: string };
};

/** The client and bucket, from the environment on first use (it throws if something is missing). */
function storage() {
  if (local.storage) {
    return local.storage;
  }
  const config = {
    bucket: process.env.S3_BUCKET || 'project-assets',
    endpoint: process.env.S3_ENDPOINT,
    region: process.env.S3_REGION || 'us-east-1',
    accessKeyId: process.env.S3_ACCESS_KEY_ID,
    secretAccessKey: process.env.S3_SECRET_ACCESS_KEY,
  };
  const missing = Object.entries(config)
    .filter(([, value]) => !value)
    .map(([key]) => key);
  if (missing.length) {
    throw new Error(
      `Missing object storage configuration: ${missing.join(', ')}`,
    );
  }
  const client = new S3Client({
    endpoint: config.endpoint,
    region: config.region,
    forcePathStyle: true,
    requestChecksumCalculation: 'WHEN_REQUIRED',
    credentials: {
      accessKeyId: config.accessKeyId!,
      secretAccessKey: config.secretAccessKey!,
    },
  });
  return (local.storage = { client, bucket: config.bucket });
}

export function createAssetObjectKey(
  projectId: string,
  assetId: string,
  mediaType: SupportedChatAttachmentType,
) {
  return `${projectId}/${assetId}.${ATTACHMENT_EXTENSIONS[mediaType]}`;
}

export function createAssetUploadUrl(
  objectKey: string,
  mediaType: SupportedChatAttachmentType,
  size: number,
) {
  const { client, bucket } = storage();
  return getSignedUrl(
    client,
    new PutObjectCommand({
      Bucket: bucket,
      Key: objectKey,
      ContentType: mediaType,
      ContentLength: size,
    }),
    {
      expiresIn: UPLOAD_URL_TTL_SECONDS,
    },
  );
}

export function createAssetDownloadUrl(objectKey: string): Promise<string> {
  const { client, bucket } = storage();
  return getSignedUrl(
    client,
    new GetObjectCommand({ Bucket: bucket, Key: objectKey }),
    {
      expiresIn: DOWNLOAD_URL_TTL_SECONDS,
    },
  );
}

const ascii = (bytes: Uint8Array, start: number, end: number) =>
  String.fromCharCode(...bytes.slice(start, end));

/** Whether an image's first bytes are what its type says, so a file can't pass as an image it isn't. */
function hasExpectedImageSignature(
  bytes: Uint8Array,
  mediaType: Exclude<SupportedChatAttachmentType, 'text/plain'>,
) {
  switch (mediaType) {
    case 'image/jpeg':
      return bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
    case 'image/png':
      return [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a].every(
        (byte, index) => bytes[index] === byte,
      );
    case 'image/gif':
      return ['GIF87a', 'GIF89a'].includes(ascii(bytes, 0, 6));
    case 'image/webp':
      return ascii(bytes, 0, 4) === 'RIFF' && ascii(bytes, 8, 12) === 'WEBP';
  }
}

/** The stored upload's size if it is there and is what it claimed to be; null otherwise. */
export async function validateStoredAttachment(
  objectKey: string,
  expectedMediaType: SupportedChatAttachmentType,
) {
  const { client, bucket } = storage();
  const head = await client
    .send(new HeadObjectCommand({ Bucket: bucket, Key: objectKey }))
    .catch((error: unknown) => {
      const status = (error as { $metadata?: { httpStatusCode?: number } })
        ?.$metadata?.httpStatusCode;
      if (status === 404) {
        return null;
      }
      throw error;
    });
  if (!head) {
    return null;
  }
  const mediaType = head.ContentType?.split(';', 1)[0]?.toLowerCase();
  const size = head.ContentLength;
  if (!size || mediaType !== expectedMediaType) {
    return null;
  }
  if (expectedMediaType === 'text/plain') {
    return { size };
  }
  const object = await client.send(
    new GetObjectCommand({
      Bucket: bucket,
      Key: objectKey,
      Range: 'bytes=0-15',
    }),
  );
  const bytes = await object.Body?.transformToByteArray();
  return bytes && hasExpectedImageSignature(bytes, expectedMediaType)
    ? { size }
    : null;
}

export async function listStoredObjects(prefix: string) {
  const { client, bucket } = storage();
  const keys: string[] = [];
  let cursor: string | undefined;
  do {
    const page = await client.send(
      new ListObjectsV2Command({
        Bucket: bucket,
        Prefix: prefix,
        ContinuationToken: cursor,
      }),
    );
    for (const item of page.Contents ?? []) {
      if (item.Key) {
        keys.push(item.Key);
      }
    }
    cursor = page.NextContinuationToken;
  } while (cursor);
  return keys;
}

export async function deleteStoredObjects(objectKeys: string[]) {
  if (!objectKeys.length) {
    return;
  }
  const { client, bucket } = storage();
  // A delete request takes at most 1000 keys.
  const batches = Array.from(
    { length: Math.ceil(objectKeys.length / 1000) },
    (_, index) => objectKeys.slice(index * 1000, (index + 1) * 1000),
  );
  const results = await Promise.all(
    batches.map(batch =>
      client.send(
        new DeleteObjectsCommand({
          Bucket: bucket,
          Delete: { Objects: batch.map(Key => ({ Key })), Quiet: true },
        }),
      ),
    ),
  );
  if (results.some(result => result.Errors?.length)) {
    throw new Error('Object storage failed to delete one or more assets');
  }
}

export async function putAssetObject(
  objectKey: string,
  mediaType: SupportedChatAttachmentType | 'application/zip',
  bytes: Uint8Array,
  signal?: AbortSignal,
) {
  const { client, bucket } = storage();
  await client.send(
    new PutObjectCommand({
      Bucket: bucket,
      Key: objectKey,
      ContentType: mediaType,
      ContentLength: bytes.byteLength,
      Body: bytes,
    }),
    { abortSignal: signal },
  );
}

export async function getAssetObjectBytes(
  objectKey: string,
  signal?: AbortSignal,
) {
  const { client, bucket } = storage();
  const object = await client.send(
    new GetObjectCommand({ Bucket: bucket, Key: objectKey }),
    {
      abortSignal: signal,
    },
  );
  if (!object.Body) {
    throw new Error('Stored asset has no content');
  }
  return object.Body.transformToByteArray();
}
