import { z } from 'zod';

import { compactAtSchema } from '@/ai/context/budget';
import { MAX_SUBAGENT_DEPTH } from '@/ai/subagent-limits';
import {
  parseJson,
  privateJson,
  requireUserId,
  route,
} from '@/lib/http.server';
import {
  getAgentSettings,
  updateAgentSettings,
} from '@/lib/sessions/agent-settings.server';

/** The user's defaults for new and existing sessions that don't set their own. */
const settingsSchema = z
  .strictObject({
    compactAt: compactAtSchema.nullable().optional(),
    /** How deep subagents may nest; 0 turns them off. Null goes back to the default. */
    subagentDepth: z.int().min(0).max(MAX_SUBAGENT_DEPTH).nullable().optional(),
  })
  .refine(settings => Object.keys(settings).length > 0);

export const GET = route(async request => {
  const userId = await requireUserId(request);
  return privateJson(await getAgentSettings(userId));
});

export const PATCH = route(async request => {
  const userId = await requireUserId(request);
  const data = await parseJson(request, settingsSchema, 'Invalid settings');
  return privateJson(await updateAgentSettings(userId, data));
});
