import 'server-only';

import type { MachineState } from '@/generated/prisma/enums';
import { HttpError } from '@/lib/http.server';
import prisma from '@/lib/prisma';
import { chatStreams } from '@/lib/project-chat/streams.server';
import { DAYTONA_BOOT_GRACE_MS, usesDaytona } from './machine-runtime';

const limits = { sessions: 10, runs: 30, reviews: 20 };

export async function checkFrequency(
  userId: string,
  action: keyof typeof limits,
) {
  // One atomic increment and expiration across app processes. Never leave a counter without a TTL.
  const { redis } = await chatStreams();
  const count = await redis.eval(
    `
    local total = redis.call('INCR', KEYS[1])
    if total == 1 then redis.call('EXPIRE', KEYS[1], 60) end
    return total
  `,
    { keys: [`origin:rate:${action}:${userId}`] },
  );
  if (Number(count) > limits[action]) {
    throw new HttpError(429, 'Too many requests. Wait a minute and try again.');
  }
}

function tryReserve(projectId: string, max: number) {
  return prisma.$transaction(async tx => {
    const [owner] = await tx.$queryRaw<{ id: string }[]>`
      SELECT id FROM "user" WHERE id = (SELECT "userId" FROM "Project" WHERE id = ${projectId}) FOR UPDATE
    `;
    if (!owner) {
      throw new HttpError(404, 'Project not found.');
    }
    const active = await tx.project.findMany({
      where: {
        userId: owner.id,
        id: { not: projectId },
        machineState: { in: ['RUNNING', 'BOOTING', 'STOPPING'] },
      },
      select: {
        id: true,
        machineState: true,
        bootStartedAt: true,
        sandboxId: true,
      },
    });
    if (active.length >= max) {
      return active;
    }
    await tx.project.update({
      where: { id: projectId },
      data: {
        machineState: 'BOOTING',
        bootStartedAt: new Date(),
        machineError: null,
      },
    });
    return null;
  });
}

// Building local tools can take up to 30 minutes before the first sandbox starts.
const BOOT_GRACE_MS = usesDaytona ? DAYTONA_BOOT_GRACE_MS : 40 * 60_000;
export type InspectMachine = (id: string) => Promise<MachineState | null>;

export async function reserveMachine(
  projectId: string,
  inspect: InspectMachine,
) {
  const max = Number(process.env.MAX_ACTIVE_MACHINES || 3);
  if (!Number.isSafeInteger(max) || max < 1) {
    throw new Error('Invalid MAX_ACTIVE_MACHINES.');
  }
  const active = await tryReserve(projectId, max);
  if (!active) {
    return;
  }

  // Probe outside the account lock. Match the original boot so a concurrent wake keeps its slot.
  await Promise.all(
    active.map(async machine => {
      if (
        machine.machineState === 'BOOTING' &&
        machine.bootStartedAt &&
        Date.now() - machine.bootStartedAt.getTime() < BOOT_GRACE_MS
      ) {
        return;
      }
      const state = await inspect(machine.id).catch(() => null);
      if (state !== 'SLEEPING' && state !== 'MISSING') {
        return;
      }
      const incomplete =
        machine.machineState === 'BOOTING' &&
        machine.bootStartedAt &&
        machine.sandboxId;
      let machineState: MachineState = state;
      let machineError = null;
      if (state === 'MISSING') {
        machineState = machine.sandboxId ? 'MISSING' : 'FAILED';
        machineError = 'The machine is missing.';
      } else if (incomplete) {
        machineState = 'FAILED';
        machineError =
          'Workspace setup was interrupted. Try starting it again.';
      }
      await prisma.project.updateMany({
        where: machine,
        data: { machineState, machineError, bootStartedAt: null },
      });
    }),
  );
  if (await tryReserve(projectId, max)) {
    throw new HttpError(
      429,
      `You can run ${max} machines at once. Put another session to sleep first.`,
    );
  }
}
