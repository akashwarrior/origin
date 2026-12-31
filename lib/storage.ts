import 'server-only';

import {
  DeleteObjectsCommand,
  GetObjectCommand,
  HeadObjectCommand,
  paginateListObjectsV2,
  PutObjectCommand,
  S3Client,
  S3ServiceException,
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';

import {
  ATTACHMENT_EXTENSIONS,
  type SupportedChatAttachmentType,
} from '@/lib/assets';

const UPLOAD_URL_TTL_SECONDS = 5 * 60;
// A PUT started before its URL expired can finish after cancellation.
export const UPLOAD_RECHECK_MS = (UPLOAD_URL_TTL_SECONDS + 60) * 1000;
const DOWNLOAD_URL_TTL_SECONDS = 24 * 60 * 60;

let store: { client: S3Client; bucket: string } | undefined;

function storage() {
  if (store) {
    return store;
  }
  const {
    S3_ENDPOINT: endpoint,
    S3_ACCESS_KEY_ID: accessKeyId,
    S3_SECRET_ACCESS_KEY: secretAccessKey,
  } = process.env;
  if (!endpoint || !accessKeyId || !secretAccessKey) {
    throw new Error(
      'Object storage requires S3_ENDPOINT, S3_ACCESS_KEY_ID and S3_SECRET_ACCESS_KEY',
    );
  }
  const client = new S3Client({
    endpoint,
    region: process.env.S3_REGION || 'us-east-1',
    forcePathStyle: true,
    requestChecksumCalculation: 'WHEN_REQUIRED',
    credentials: { accessKeyId, secretAccessKey },
  });
  store = { client, bucket: process.env.S3_BUCKET || 'project-assets' };
  return store;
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
  String.fromCharCode(...bytes.subarray(start, end));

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

export async function validateStoredAttachment(
  objectKey: string,
  expectedMediaType: SupportedChatAttachmentType,
) {
  const { client, bucket } = storage();
  const input = { Bucket: bucket, Key: objectKey };
  try {
    if (expectedMediaType === 'text/plain') {
      const { ContentType, ContentLength: size } = await client.send(
        new HeadObjectCommand(input),
      );
      return size &&
        ContentType?.split(';', 1)[0].toLowerCase() === expectedMediaType
        ? { size }
        : null;
    }
    // The range covers every supported image signature. Content-Range includes the full size.
    const { Body, ContentRange, ContentType } = await client.send(
      new GetObjectCommand({ ...input, Range: 'bytes=0-11' }),
    );
    const bytes = await Body?.transformToByteArray();
    const size = Number(ContentRange?.split('/')[1]);
    if (
      !bytes ||
      !size ||
      ContentType?.split(';', 1)[0].toLowerCase() !== expectedMediaType
    ) {
      return null;
    }
    return hasExpectedImageSignature(bytes, expectedMediaType)
      ? { size }
      : null;
  } catch (error) {
    if (
      error instanceof S3ServiceException &&
      [404, 416].includes(error.$metadata.httpStatusCode ?? 0)
    ) {
      return null;
    }
    throw error;
  }
}

export async function listStoredObjects(prefix: string) {
  const { client, bucket } = storage();
  const keys: string[] = [];
  const pages = paginateListObjectsV2(
    { client },
    { Bucket: bucket, Prefix: prefix },
  );
  for await (const page of pages) {
    for (const item of page.Contents ?? []) {
      if (item.Key) {
        keys.push(item.Key);
      }
    }
  }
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
