import { randomBytes } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { readFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { getAssetObjectBytes } from '@/lib/storage';
import { forgetToolbox } from './daytona';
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

const findByName = vi.hoisted(() => vi.fn());
vi.mock('@daytona/sdk', () => ({
  Daytona: class {
    v2 = { findByName };
  },
}));
function mockToolbox(name: string) {
  const uploads: string[] = [];
  const removed: string[] = [];
  vi.stubEnv('DAYTONA_API_KEY', 'test-key');
  findByName.mockResolvedValue([
    {
      id: project.sandboxId,
      name,
      labels: { origin: name },
      persistent: true,
      state: 'started',
      fs: {
        async writeBytes(file: string, bytes: Uint8Array) {
          uploads.push(file);
          writeFileSync(file, bytes, { flag: 'wx' });
        },
        async readBytes(file: string) {
          return readFileSync(file);
        },
        async remove(file: string) {
          removed.push(file);
          rmSync(file, { force: true });
        },
      },
      process: {
        async run({ argv }: { argv: string[] }, { cwd }: { cwd: string }) {
          return {
            exitCode:
              uploads.length > 1
                ? 1
                : spawnSync(argv[0], argv.slice(1), { cwd }).status,
          };
        },
      },
    },
  ]);
  return { uploads, removed };
}

afterEach(() => {
  vi.unstubAllEnvs();
  store.clear();
});

it('retains the last snapshot across a corrupt upload and a failed database write, then cleans up on retry', async () => {
  const workspace = mkdtempSync(join(tmpdir(), 'origin-storage-'));
  mockToolbox('machine');
  const save = () =>
    saveBackup(
      'session',
      { name: 'machine', workspace },
      project,
      AbortSignal.timeout(5000),
    );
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
    forgetToolbox('machine');
    rmSync(workspace, { recursive: true, force: true });
  }
});

it('restores a multi-megabyte archive in one upload and cleans up when verification fails', async () => {
  const workspace = mkdtempSync(join(tmpdir(), 'origin-restore-'));
  const source = mkdtempSync(join(tmpdir(), 'origin-source-'));
  const signal = AbortSignal.timeout(10000);
  const name = 'restore-test';
  const bytes = randomBytes(2 * 1024 * 1024);
  const { uploads, removed } = mockToolbox(name);
  try {
    writeFileSync(join(source, 'data'), bytes);
    await saveBackup('restore', { name, workspace: source }, project, signal);
    const restore = () =>
      restoreBackup(
        'restore',
        project.backupAt,
        { name, workspace },
        null,
        signal,
      );
    await restore();
    expect(readFileSync(join(workspace, 'data')).equals(bytes)).toBe(true);
    expect(uploads).toHaveLength(1);
    await expect(restore()).rejects.toThrow('Could not verify');
    expect(removed.slice(1)).toEqual(uploads);
  } finally {
    forgetToolbox(name);

    for (const file of uploads) {
      rmSync(file, { force: true });
    }
    for (const dir of [source, workspace]) {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});

it('refuses to replace a backup with files from a different sandbox', async () => {
  const name = 'mismatched-sandbox';
  mockToolbox(name);
  try {
    await expect(
      saveBackup(
        'one',
        { name, workspace: '/workspace' },
        { ...project, sandboxId: 'other' },
        AbortSignal.timeout(1000),
      ),
    ).rejects.toThrow('does not match');
    expect(store.size).toBe(0);
  } finally {
    forgetToolbox(name);
  }
});
