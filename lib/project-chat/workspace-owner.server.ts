import 'server-only';

import type { Prisma } from '@/generated/prisma/client';
import type { MachineState } from '@/generated/prisma/enums';
import prisma from '@/lib/prisma';
import { deleteBackups } from '@/lib/sessions/backup.server';
import { usesDaytona } from '@/lib/sessions/machine-runtime';
import { removeMachine, sleepMachine } from '@/lib/sessions/machine.server';
import { deleteStoredObjects, UPLOAD_RECHECK_MS } from '@/lib/storage';
import { liveRun } from './runs.server';
import { errorResponse, HttpError } from '@/lib/http.server';

/** Serialize short changes to the session's run tree, including deletion, across app processes. */
export async function lockWorkspace(
  tx: Prisma.TransactionClient,
  projectId: string,
) {
  const rows = await tx.$queryRaw<
    { machineState: MachineState }[]
  >`SELECT "machineState" FROM "Project" WHERE id = ${projectId} FOR UPDATE`;
  if (!rows.length) {
    throw new HttpError(404, 'Session not found');
  }
  return rows[0].machineState;
}

export function workspaceBusy() {
  return errorResponse(
    409,
    'The session is busy. Try again when the current operation finishes.',
  );
}

function idleThreads() {
  return { none: { runs: { some: liveRun() } } };
}

// A run can start during backup. Recheck under the same lock used to admit runs.
export function claimIdleStop(
  project: Prisma.ProjectWhereInput & { id: string },
) {
  return prisma.$transaction(async tx => {
    await lockWorkspace(tx, project.id);
    const claim = await tx.project.updateMany({
      where: { ...project, threads: idleThreads() },
      data: { machineState: 'STOPPING', machineCheckedAt: new Date() },
    });
    return claim.count > 0;
  });
}

export async function sleepOverBudgetMachines(userId: string) {
  const running = { userId, machineState: 'RUNNING' as const };
  const projects = await prisma.project.findMany({
    where: { ...running, threads: idleThreads() },
    select: { id: true, sandboxId: true, bootStartedAt: true },
  });
  await Promise.all(
    projects.map(async project => {
      try {
        await sleepMachine(project.id, () =>
          claimIdleStop({ ...project, ...running }),
        );
      } catch (error) {
        console.error(
          'Could not stop over-budget workspace',
          project.id,
          error,
        );
      }
    }),
  );
}

export async function deleteWorkspace(projectId: string) {
  const job = await prisma.$transaction(async tx => {
    await lockWorkspace(tx, projectId);
    const busy = await tx.chatRun.findFirst({
      where: { thread: { projectId }, ...liveRun() },
      select: { id: true },
    });
    if (busy) {
      return null;
    }
    const assets = await tx.asset.findMany({
      where: { projectId },
      select: { objectKey: true, createdAt: true },
    });
    const recheck = assets.some(
      ({ createdAt }) => Date.now() - createdAt.getTime() < UPLOAD_RECHECK_MS,
    );
    const objectKeys = assets.map(({ objectKey }) => objectKey);
    await tx.workspaceCleanup.create({
      data: {
        projectId,
        objectKeys,
        retryAt: new Date(Date.now() + (recheck ? UPLOAD_RECHECK_MS : 60_000)),
      },
    });
    await tx.project.delete({ where: { id: projectId } });
    return { projectId, objectKeys, recheck };
  });
  if (!job) {
    return workspaceBusy();
  }
  try {
    await cleanWorkspace(job, job.recheck);
    return new Response(null, { status: 204 });
  } catch (error) {
    console.error('Session cleanup will retry', projectId, error);
    return Response.json({ cleanupPending: true }, { status: 202 });
  }
}

async function cleanWorkspace(
  { projectId, objectKeys }: { projectId: string; objectKeys: string[] },
  recheck = false,
) {
  // Wait for any in-flight backup holding the machine lease before deleting its object.
  await removeMachine(projectId);
  if (usesDaytona) {
    await deleteBackups(projectId);
  }
  await deleteStoredObjects(objectKeys);
  if (!recheck) {
    await prisma.workspaceCleanup.deleteMany({ where: { projectId } });
  }
}

export async function retryWorkspaceCleanup() {
  const due = await prisma.workspaceCleanup.findMany({
    where: { retryAt: { lte: new Date() } },
    orderBy: { retryAt: 'asc' },
    take: 10,
  });
  for (const job of due) {
    // Only one server takes this attempt. A crash leaves the job available for the next pass.
    const claimed = await prisma.workspaceCleanup.updateMany({
      where: { projectId: job.projectId, retryAt: job.retryAt },
      data: { retryAt: new Date(Date.now() + 300_000) },
    });
    if (!claimed.count) {
      continue;
    }
    try {
      await cleanWorkspace(job);
    } catch (error) {
      console.error('Session cleanup failed', job.projectId, error);
    }
  }
}
