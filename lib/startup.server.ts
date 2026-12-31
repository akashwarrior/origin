import 'server-only';

import { localPreview } from './preview/target';
import { startPreviewService } from './preview/service';
import prisma from './prisma';
import {
  expiredRun,
  recoverInterruptedRuns,
  RUN_LEASE_MS,
} from './project-chat/runs.server';
import {
  recoverSubagents,
  strandedThreads,
} from './project-chat/subagents.server';
import { retryWorkspaceCleanup } from './project-chat/workspace-owner.server';
import { expireProjectUploads } from './projects/uploads.server';

async function recoverSessions() {
  const projects = await prisma.project.findMany({
    where: {
      threads: {
        some: { OR: [...strandedThreads(), { runs: { some: expiredRun() } }] },
      },
    },
    select: { id: true },
  });

  for (const { id } of projects) {
    try {
      await recoverInterruptedRuns(id);
      await recoverSubagents(id);
    } catch (error) {
      console.error('Session recovery failed', id, error);
    }
  }
}

function recover() {
  const checkSessions = () =>
    recoverSessions().catch(error =>
      console.error('Session recovery failed', error),
    );
  void checkSessions();
  // A quick restart can leave a dead worker's lease valid on the first pass.
  setTimeout(checkSessions, RUN_LEASE_MS).unref();
  void cleanup();
}

async function cleanup() {
  await Promise.all([
    expireProjectUploads().catch(error =>
      console.error('Upload cleanup failed', error),
    ),
    retryWorkspaceCleanup().catch(error =>
      console.error('Workspace cleanup failed', error),
    ),
  ]);
  setTimeout(cleanup, 60_000).unref();
}

export function startServerTasks() {
  // Next.js can reload this module during development. Only start one listener and cleanup loop.
  const server = globalThis as typeof globalThis & {
    originTasksStarted?: boolean;
  };
  if (server.originTasksStarted) {
    return;
  }
  if (process.env.NODE_ENV === 'development' && localPreview()) {
    startPreviewService().on('error', error =>
      console.error('Preview proxy unavailable', error),
    );
  }
  server.originTasksStarted = true;
  setTimeout(recover, 5_000).unref();
}
