import { z } from 'zod';

import { isRepositoryName } from '@/lib/github/repository-name';
import {
  decimalParam,
  parseJson,
  parseSearchParams,
  privateJson,
  requireUserId,
  route,
} from '@/lib/http.server';
import { createSession } from '@/lib/project-chat/run.server';
import { checkFrequency } from '@/lib/sessions/limits.server';
import { DEFAULT_MACHINE, machineConfigSchema } from '@/lib/sessions/machines';
import { UNTITLED_SESSION } from '@/lib/sessions/session-title.server';
import { listAgentSessions } from '@/lib/sessions/sessions.server';
import { checkUsageLimit } from '@/lib/sessions/usage.server';

const listSchema = z.object({
  cursor: z.string().max(64).optional(),
  limit: decimalParam.pipe(z.int().min(1).max(50)).optional(),
  query: z.string().trim().max(120).default(''),
});

const createSchema = z.strictObject({
  prompt: z.string().trim().min(1).max(200_000).optional(),
  title: z.string().trim().min(1).max(120).optional(),
  machine: machineConfigSchema.default(DEFAULT_MACHINE),
  repository: z
    .strictObject({
      fullName: z
        .string()
        .max(200)
        .refine(isRepositoryName, 'Invalid repository'),
      // Git's ref rules, roughly: no spaces, control characters, "..", or a leading "-".
      branch: z
        .string()
        .min(1)
        .max(255)
        .regex(
          /^(?!-)(?!.*\.\.)[^\s~^:?*\[\\\x00-\x1f\x7f]+$/,
          'Invalid branch',
        ),
    })
    .optional(),
});

/** Pinned sessions first, then by recent activity. */
export const GET = route(async request => {
  const userId = await requireUserId(request);
  const options = parseSearchParams(
    request,
    listSchema,
    'Invalid query parameters',
  );
  return privateJson(await listAgentSessions(userId, options));
});

export const POST = route(async request => {
  const start = performance.now();
  const userId = await requireUserId(request);
  const authenticated = performance.now();
  const {
    title = UNTITLED_SESSION,
    machine,
    repository,
    prompt,
  } = await parseJson(request, createSchema);
  const validated = performance.now();
  await checkFrequency(userId, 'sessions');
  await Promise.all([
    checkUsageLimit(userId),
    prompt && checkFrequency(userId, 'runs'),
  ]);
  const admitted = performance.now();
  const session = await createSession(userId, {
    title,
    prompt,
    machine,
    repository: repository?.fullName ?? null,
    branch: repository?.branch ?? null,
  });
  return Response.json(session, {
    status: 201,
    headers: {
      'Cache-Control': 'private, no-store',
      'Server-Timing': [
        `auth;dur=${Math.round(authenticated - start)}`,
        `parse;dur=${Math.round(validated - authenticated)}`,
        `limits;dur=${Math.round(admitted - validated)}`,
        `create;dur=${Math.round(performance.now() - admitted)}`,
      ].join(', '),
    },
  });
});
