import 'server-only';

import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Project } from '@/generated/prisma/client';
import prisma from '@/lib/prisma';
import {
  deleteStoredObjects,
  getAssetObjectBytes,
  listStoredObjects,
  putAssetObject,
} from '@/lib/storage';
import type { Sandbox } from '@daytona/sdk/v2';
import { WORKSPACE } from './machine-image';
import { waitWithSignal } from './machine-runtime';
import { shellQuote } from './container';
import { readBytes, withTempFile } from './daytona';
import { repositoryUrl } from './git.server';

const prefix = (projectId: string) => `workspace-backups/${projectId}/`;
const backupKey = (projectId: string, at: Date) =>
  prefix(projectId) + at.getTime() + '.zip';

export async function deleteBackups(projectId: string, before?: Date) {
  const folder = prefix(projectId);
  const keys = await listStoredObjects(folder);
  const cutoff = before?.getTime();
  await deleteStoredObjects(
    keys.filter(key => {
      if (cutoff === undefined) {
        return true;
      }
      const timestamp = /^(\d+)\.zip$/.exec(key.slice(folder.length));
      return timestamp && Number(timestamp[1]) < cutoff;
    }),
  );
}

const maxSize = 64 * 1024 * 1024;
export class BackupTooLarge extends Error {}

function verifyArchive(bytes: Uint8Array) {
  const archive = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  // The final 64 bytes are a hex SHA-256 in the ZIP end record’s comment.
  const digest = createHash('sha256')
    .update(archive.subarray(0, -64))
    .digest('hex');
  if (
    archive.length < 86 ||
    archive.readUInt32LE(archive.length - 86) !== 0x06054b50 ||
    archive.toString('utf8', archive.length - 64) !== digest
  ) {
    throw new Error('Incomplete workspace backup.');
  }
  return digest;
}

function command(action: 'save' | 'restore', repository: string | null) {
  const source = readFileSync(
    join(process.cwd(), 'lib/sessions/workspace/backup.py'),
    'utf8',
  );
  return [
    'python3',
    '-I',
    '-c',
    source,
    action,
    repository?.split('/')[1] ?? '',
    repository ? repositoryUrl(repository) : '',
  ]
    .map(shellQuote)
    .join(' ');
}

// Keep the old object until a complete replacement is ready. Never unpack
// sandbox-controlled files or run their Git commands on the application host.
export async function saveBackup(
  projectId: string,
  sandbox: Sandbox,
  project: Pick<
    Project,
    'machineState' | 'restorePending' | 'backupAt' | 'repository' | 'sandboxId'
  >,
  signal: AbortSignal,
) {
  if (project.machineState !== 'RUNNING' || project.restorePending) {
    return;
  }
  const backupAt = new Date(
    Math.max(Date.now(), (project.backupAt?.getTime() ?? 0) + 1),
  );
  if (sandbox.id !== project.sandboxId) {
    throw new Error(
      'The active sandbox does not match the workspace being backed up.',
    );
  }
  const archive = await withTempFile(sandbox, async file => {
    const { exitCode } = await sandbox.process.run(
      {
        argv: [
          'bash',
          '-c',
          `${command('save', project.repository)} > ${file}`,
        ],
      },
      { cwd: WORKSPACE, executionTimeoutSeconds: 180, signal },
    );
    if (exitCode === 42) {
      throw new BackupTooLarge();
    }
    if (exitCode !== 0) {
      throw new Error('Workspace backup unavailable.');
    }
    const bytes = await readBytes(sandbox, file, maxSize, signal);
    if (!bytes) {
      throw new BackupTooLarge();
    }
    return bytes;
  });
  const digest = verifyArchive(archive);
  const key = backupKey(projectId, backupAt);
  await putAssetObject(key, 'application/zip', archive, signal);
  if (verifyArchive(await getAssetObjectBytes(key, signal)) !== digest) {
    throw new Error('Stored workspace backup did not match.');
  }
  // The database pointer changes only after the new object survives a round trip.
  // A timeout can leave an unreferenced object, so sweep older versions on success.
  const saved = await prisma.project.updateMany({
    where: {
      id: projectId,
      sandboxId: project.sandboxId,
      backupAt: project.backupAt,
      restorePending: false,
      machineState: 'RUNNING',
    },
    data: { backupAt, backupFailed: false, machineError: null },
  });
  if (saved.count) {
    await deleteBackups(projectId, backupAt).catch(error =>
      console.error('Backup cleanup failed', projectId, error),
    );
  }
}

export async function restoreBackup(
  projectId: string,
  backupAt: Date,
  sandbox: Sandbox,
  repository: string | null,
  signal: AbortSignal,
) {
  const bytes = await getAssetObjectBytes(
    backupKey(projectId, backupAt),
    signal,
  );
  if (bytes.byteLength > maxSize) {
    throw new BackupTooLarge();
  }
  verifyArchive(bytes);
  await withTempFile(sandbox, async file => {
    await waitWithSignal(sandbox.fs.writeBytes(file, bytes), signal);
    const restore = `${command('restore', repository)} ${file}`;
    const { exitCode } = await sandbox.process.run(
      { argv: ['bash', '-c', restore] },
      { cwd: WORKSPACE, executionTimeoutSeconds: 180, signal },
    );
    if (exitCode !== 0) {
      throw new Error(
        'Could not verify the restored workspace. Your backup is still saved. Retry from the workspace panel.',
      );
    }
  });
}
