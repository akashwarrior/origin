import { z } from "zod";

import { compactAtSchema, resolveCompactAt } from "@/ai/context/budget";
import { DEFAULT_SUBAGENT_DEPTH, MAX_SUBAGENT_DEPTH } from "@/ai/subagent-limits";
import { parseJson, requireUserId, route } from "@/lib/http.server";
import prisma from "@/lib/prisma";

/** The user's defaults for new and existing sessions that don't set their own. */
const settingsSchema = z.strictObject({
  compactAt: compactAtSchema.nullable().optional(),
  /** How deep subagents may nest; 0 turns them off. Null goes back to the default. */
  subagentDepth: z.number().int().min(0).max(MAX_SUBAGENT_DEPTH).nullable().optional(),
});

async function read(userId: string) {
  const user = await prisma.user.findUniqueOrThrow({
    where: { id: userId },
    select: { compactAt: true, subagentDepth: true },
  });
  return {
    compactAt: resolveCompactAt(null, user.compactAt),
    custom: user.compactAt !== null,
    subagentDepth: user.subagentDepth ?? DEFAULT_SUBAGENT_DEPTH,
  };
}

export const GET = route(async (request) => Response.json(await read(await requireUserId(request))));

export const PATCH = route(async (request) => {
  const userId = await requireUserId(request);
  const { compactAt, subagentDepth } = await parseJson(request, settingsSchema, "Invalid settings");
  await prisma.user.update({
    where: { id: userId },
    data: {
      ...(compactAt !== undefined && { compactAt }),
      ...(subagentDepth !== undefined && { subagentDepth }),
    },
  });
  return Response.json(await read(userId));
});
