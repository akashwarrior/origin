import 'server-only';

import { resolveCompactAt } from '@/ai/context/budget';
import { DEFAULT_SUBAGENT_DEPTH } from '@/ai/subagent-limits';
import prisma from '@/lib/prisma';

const select = { compactAt: true, subagentDepth: true } as const;

type Defaults = { compactAt: number | null; subagentDepth: number | null };

function resolveDefaults(user: Defaults) {
  return {
    compactAt: resolveCompactAt(null, user.compactAt),
    subagentDepth: user.subagentDepth ?? DEFAULT_SUBAGENT_DEPTH,
  };
}

export async function getAgentSettings(id: string) {
  return resolveDefaults(
    await prisma.user.findUniqueOrThrow({ where: { id }, select }),
  );
}

export async function updateAgentSettings(id: string, data: Partial<Defaults>) {
  return resolveDefaults(
    await prisma.user.update({ where: { id }, data, select }),
  );
}
