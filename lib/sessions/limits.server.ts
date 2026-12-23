import "server-only";

import { HttpError } from "@/lib/http.server";
import prisma from "@/lib/prisma";
import { chatStreams } from "@/lib/project-chat/streams.server";

const limits = { sessions: 10, runs: 30, reviews: 20 };

export async function checkFrequency(userId: string, action: keyof typeof limits) {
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
  if (Number(count) > limits[action])
    throw new HttpError(429, "Too many requests. Wait a minute and try again.");
}

export async function reserveMachine(projectId: string) {
  const max = Number(process.env.MAX_ACTIVE_MACHINES ?? 3);
  if (!Number.isSafeInteger(max) || max < 1) throw new Error("Invalid MAX_ACTIVE_MACHINES.");
  await prisma.$transaction(async (tx) => {
    const { userId } = await tx.project.findUniqueOrThrow({
      where: { id: projectId },
      select: { userId: true },
    });
    await tx.$queryRaw`SELECT id FROM "user" WHERE id = ${userId} FOR UPDATE`;
    const count = await tx.project.count({
      where: { userId, id: { not: projectId }, machineState: { in: ["RUNNING", "BOOTING"] } },
    });
    if (count >= max)
      throw new HttpError(429, `You can run ${max} machines at once. Put another session to sleep first.`);
    await tx.project.update({
      where: { id: projectId },
      data: { machineState: "BOOTING", machineError: null },
    });
  });
}
