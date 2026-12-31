import { beforeEach, expect, it, vi } from 'vitest';

import { MAX_CHAT_ATTACHMENT_SIZE } from '@/lib/assets';
import { discardProjectUpload, finalizeProjectUploads } from './uploads.server';

const { findMany, updateMany, validate, remove } = vi.hoisted(() => ({
  findMany: vi.fn(),
  updateMany: vi.fn(),
  validate: vi.fn(),
  remove: vi.fn(),
}));

vi.mock('server-only', () => ({}));
vi.mock('@/lib/prisma', () => ({
  default: { asset: { findMany, updateMany } },
}));
vi.mock('@/lib/storage', () => ({
  validateStoredAttachment: validate,
  deleteStoredObjects: remove,
  UPLOAD_RECHECK_MS: 360_000,
}));

function pending(id: string) {
  return {
    id,
    objectKey: 'project/' + id,
    filename: id + '.png',
    mediaType: 'image/png',
    size: 100,
    status: 'PENDING' as const,
  };
}

beforeEach(() => {
  vi.resetAllMocks();
  updateMany.mockResolvedValue({ count: 1 });
});

it('rejects a combined batch over the limit before reading storage', async () => {
  const ids = ['a', 'b', 'c', 'd', 'e', 'f'];
  findMany.mockResolvedValue(
    ids.map(id => ({ ...pending(id), size: MAX_CHAT_ATTACHMENT_SIZE })),
  );
  await expect(finalizeProjectUploads('project', ids)).resolves.toBeNull();
  expect(validate).not.toHaveBeenCalled();
  expect(updateMany).not.toHaveBeenCalled();
});

it('keeps submission order and only validates pending files on retry', async () => {
  findMany.mockResolvedValue([
    pending('a'),
    { ...pending('b'), status: 'READY' },
  ]);
  validate.mockResolvedValue({ size: 100 });
  const files = await finalizeProjectUploads('project', ['b', 'a']);
  expect(files?.map(file => file.filename)).toEqual(['b.png', 'a.png']);
  expect(validate).toHaveBeenCalledExactlyOnceWith('project/a', 'image/png');
});

it('marks only the mismatched uploads failed without accepting the batch', async () => {
  findMany.mockResolvedValue([pending('a'), pending('b')]);
  validate
    .mockResolvedValueOnce({ size: 100 })
    .mockResolvedValueOnce({ size: 50 });
  await expect(
    finalizeProjectUploads('project', ['a', 'b']),
  ).resolves.toBeNull();
  expect(updateMany).toHaveBeenCalledExactlyOnceWith({
    where: {
      projectId: 'project',
      id: { in: ['b'] },
      status: 'PENDING',
      claimedAt: null,
    },
    data: { status: 'FAILED' },
  });
});

it('leaves the object intact if a chat claimed it before cleanup', async () => {
  updateMany.mockResolvedValue({ count: 0 });
  const asset = {
    ...pending('a'),
    projectId: 'project',
    updatedAt: new Date(0),
  };
  expect(await discardProjectUpload(asset)).toBe(false);
  expect(remove).not.toHaveBeenCalled();
});
