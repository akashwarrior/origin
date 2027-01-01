import { randomBytes } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { readFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { getAssetObjectBytes } from '@/lib/storage';
import type { Sandbox } from '@daytona/sdk/v2';
import { restoreBackup, saveBackup } from './backup.server';

const store = vi.hoisted(() => new Map<string, Uint8Array>());
const project = vi.hoisted(() => ({
  machineState: 'RUNNING' as const,
  repository: null,
  backupAt: new Date(1700000000000),
  sandboxId: 'sandbox',
  restorePending: false,
}));
const publish = vi.hoisted(() =>
  vi.fn(async ({ data }: { data: { backupAt: Date } }) => {
    project.backupAt = data.backupAt;
    return { count: 1 };
  }),
);
vi.mock('server-only', () => ({}));
vi.mock('@/lib/prisma', () => ({
  default: {
    project: { updateMany: publish },
  },
}));
vi.mock('@/lib/storage', () => ({
  getAssetObjectBytes: vi.fn(async (key: string) => store.get(key)),
  putAssetObject: async (key: string, _mime: string, bytes: Uint8Array) =>
    store.set(key, bytes),
  listStoredObjects: async (prefix: string) =>
    [...store.keys()].filter(key => key.startsWith(prefix)),
  deleteStoredObjects: async (keys: string[]) =>
    keys.forEach(key => store.delete(key)),
}));

function mockSandbox(workspace: string) {
  const uploads: string[] = [];
  const removed: string[] = [];
  const sandbox = {
    id: project.sandboxId,
    fs: {
      async writeBytes(file: string, bytes: Uint8Array) {
        uploads.push(file);
        writeFileSync(file, bytes, { flag: 'wx' });
      },
      async readBytes(file: string): Promise<Uint8Array> {
        return readFileSync(file);
      },
      async remove(file: string) {
        removed.push(file);
        rmSync(file, { force: true });
      },
    },
    process: {
      async run({ argv }: { argv: string[] }) {
        return {
          exitCode:
            uploads.length > 1
              ? 1
              : spawnSync(argv[0], argv.slice(1), { cwd: workspace }).status,
        };
      },
    },
  } as Sandbox;
  return { sandbox, uploads, removed };
}

afterEach(() => {
  store.clear();
});

it('retains the last snapshot across a corrupt upload and a failed database write, then cleans up on retry', async () => {
  const workspace = mkdtempSync(join(tmpdir(), 'origin-storage-'));
  const { sandbox } = mockSandbox(workspace);
  const save = () =>
    saveBackup('session', sandbox, project, AbortSignal.timeout(5000));
  const previous = project.backupAt;
  const key = 'workspace-backups/session/' + previous.getTime() + '.zip';
  const original = Buffer.from('previous');
  store.set(key, original);
  try {
    writeFileSync(join(workspace, 'app.ts'), 'new work');
    vi.mocked(getAssetObjectBytes).mockResolvedValueOnce(
      Buffer.from('truncated'),
    );
    await expect(save()).rejects.toThrow('Incomplete workspace backup');
    expect(project.backupAt).toEqual(previous);
    expect(store.get(key)).toEqual(original);
    publish.mockRejectedValueOnce(new Error('database unavailable'));
    await expect(save()).rejects.toThrow('database unavailable');
    expect(project.backupAt).toEqual(previous);
    expect(store.get(key)).toEqual(original);
    await save();
    expect(project.backupAt.getTime()).toBeGreaterThan(previous.getTime());
    expect([...store.keys()]).toEqual([
      'workspace-backups/session/' + project.backupAt.getTime() + '.zip',
    ]);
  } finally {
    rmSync(workspace, { recursive: true, force: true });
  }
});

it('restores a multi-megabyte archive in one upload and cleans up when verification fails', async () => {
  const workspace = mkdtempSync(join(tmpdir(), 'origin-restore-'));
  const source = mkdtempSync(join(tmpdir(), 'origin-source-'));
  const signal = AbortSignal.timeout(10000);
  const bytes = randomBytes(2 * 1024 * 1024);
  const { sandbox, uploads, removed } = mockSandbox(workspace);
  try {
    writeFileSync(join(source, 'data'), bytes);
    await saveBackup('restore', mockSandbox(source).sandbox, project, signal);
    const restore = () =>
      restoreBackup('restore', project.backupAt, sandbox, null, signal);
    await restore();
    expect(readFileSync(join(workspace, 'data')).equals(bytes)).toBe(true);
    expect(uploads).toHaveLength(1);
    await expect(restore()).rejects.toThrow('Could not verify');
    expect(removed).toEqual(uploads);
  } finally {
    for (const file of uploads) {
      rmSync(file, { force: true });
    }
    for (const dir of [source, workspace]) {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});

it('refuses to replace a backup with files from a different sandbox', async () => {
  await expect(
    saveBackup(
      'one',
      mockSandbox('/workspace').sandbox,
      { ...project, sandboxId: 'other' },
      AbortSignal.timeout(1000),
    ),
  ).rejects.toThrow('does not match');
  expect(store.size).toBe(0);
});
