import { PrismaPg } from '@prisma/adapter-pg';
import { Prisma, PrismaClient } from '../../../generated/prisma/client.ts';
import type { ModelMessage } from '../../../ai/model/messages.ts';
import { compressMessages } from '../../../lib/project-chat/compression.ts';

const connectionString = process.env.DIRECT_URL;
if (!connectionString) {
  throw new Error('Set DIRECT_URL to the database being upgraded.');
}
const db = new PrismaClient({ adapter: new PrismaPg({ connectionString }) });

async function convert(
  tx: Prisma.TransactionClient,
  table: Prisma.Sql,
  key: Prisma.Sql,
  column: Prisma.Sql,
) {
  let cursor = Prisma.empty;
  while (true) {
    const rows: { id: string; messages: ModelMessage[] }[] = await tx.$queryRaw`
      SELECT ${key} AS id, ${column} AS messages FROM ${table}
      WHERE jsonb_typeof(${column}) = 'array' ${cursor}
      ORDER BY ${key} LIMIT 16
    `;
    for (const { id, messages } of rows) {
      const encoded = await compressMessages(messages);
      await tx.$executeRaw`
        UPDATE ${table} SET ${column} = to_jsonb(${encoded}::text) WHERE ${key} = ${id}
      `;
    }
    if (rows.length < 16) {
      return;
    }
    cursor = Prisma.sql`AND ${key} > ${rows[rows.length - 1].id}`;
  }
}

try {
  await db.$transaction(
    async tx => {
      await tx.$executeRaw`LOCK TABLE "ChatMessage", "ContextCheckpoint" IN SHARE ROW EXCLUSIVE MODE`;
      await convert(
        tx,
        Prisma.sql`"ChatMessage"`,
        Prisma.sql`id`,
        Prisma.sql`"modelParts"`,
      );
      await convert(
        tx,
        Prisma.sql`"ContextCheckpoint"`,
        Prisma.sql`"threadId"`,
        Prisma.sql`"checkpointMessages"`,
      );
    },
    { timeout: 600_000 },
  );
} finally {
  await db.$disconnect();
}
