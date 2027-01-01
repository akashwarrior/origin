import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '../../../generated/prisma/client.ts';
import {
  splitReply,
  type ChatPart,
} from '../../../lib/project-chat/activity.ts';

const connectionString = process.env.DIRECT_URL;
if (!connectionString) {
  throw new Error('Set DIRECT_URL to the database being upgraded.');
}
const db = new PrismaClient({ adapter: new PrismaPg({ connectionString }) });

try {
  await db.$transaction(
    async tx => {
      await tx.$executeRaw`LOCK TABLE "ChatMessage", "ChatRun" IN SHARE ROW EXCLUSIVE MODE`;
      if (await tx.chatRun.count({ where: { status: 'RUNNING' } })) {
        throw new Error(
          'Finish queued and active runs before moving activity.',
        );
      }
      let cursor: string | undefined;
      for (;;) {
        const replies = await tx.chatMessage.findMany({
          where: { role: 'ASSISTANT', id: { gt: cursor } },
          orderBy: { id: 'asc' },
          take: 20,
          select: {
            id: true,
            parts: true,
            responseOf: { select: { id: true } },
          },
        });
        if (!replies.length) {
          break;
        }
        for (const reply of replies) {
          const { summary, activityByRun } = splitReply(
            reply.parts as ChatPart[],
          );
          for (const { id } of reply.responseOf) {
            const steps = activityByRun.get(id) ?? [];
            await tx.$executeRaw`
              UPDATE "ChatRun" SET "failedActivity" = ${JSON.stringify(steps)}::jsonb
              WHERE id = ${id} AND "failedActivity" IS NULL
            `;
            activityByRun.delete(id);
          }
          if (activityByRun.size) {
            throw new Error(
              `Cannot match activity to a run for reply ${reply.id}`,
            );
          }
          await tx.$executeRaw`
            UPDATE "ChatMessage" SET parts = ${JSON.stringify(summary)}::jsonb
            WHERE id = ${reply.id}
          `;
          cursor = reply.id;
        }
      }
    },
    { timeout: 600_000 },
  );
} finally {
  await db.$disconnect();
}
