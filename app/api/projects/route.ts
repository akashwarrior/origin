import { after } from "next/server";
import { z } from "zod";

import { HttpError, parseJson, parseSearchParams, requireUserId, route } from "@/lib/http.server";
import { checkFrequency } from "@/lib/sessions/limits.server";
import { usageLimitReached } from "@/lib/sessions/usage.server";
import { DEFAULT_MACHINE, machineConfigSchema } from "@/lib/sessions/machines";
import { createSession } from "@/lib/project-chat/run.server";
import { listSessions } from "@/lib/sessions/sessions.server";
import { UNTITLED_SESSION } from "@/lib/sessions/session-title.server";
import { maintainWhileActive } from "@/lib/startup.server";

const listSchema = z.object({
  cursor: z.string().max(64).optional(),
  limit: z.coerce.number().int().min(1).max(50).default(30),
  query: z.string().trim().max(120).default(""),
});

const createSchema = z.strictObject({
  prompt: z.string().trim().min(1).max(200_000).optional(),
  title: z.string().trim().min(1).max(120).optional(),
  machine: machineConfigSchema.default(DEFAULT_MACHINE),
  /** The repository to start from: cloned on this branch when the session's machine is created. */
  repository: z
    .strictObject({
      fullName: z
        .string()
        .regex(/^[A-Za-z0-9-]+\/(?!\.{1,2}$)[A-Za-z0-9._-]+$/, "Invalid repository")
        .max(200),
      // Git's ref rules, roughly: no spaces, control characters, "..", or a leading "-".
      branch: z
        .string()
        .min(1)
        .max(255)
        .regex(/^(?!-)(?!.*\.\.)[^\s~^:?*\[\\\x00-\x1f\x7f]+$/, "Invalid branch"),
    })
    .optional(),
});

/** Pinned sessions first, then by recent activity. */
export const GET = route(async (request) => {
  const userId = await requireUserId(request);
  const options = parseSearchParams(request, listSchema, "Invalid query parameters");
  if (process.env.VERCEL === "1" && !options.cursor) after(maintainWhileActive);
  return Response.json(await listSessions(userId, options));
});

export const POST = route(async (request) => {
  const userId = await requireUserId(request);
  const { title = UNTITLED_SESSION, machine, repository, prompt } = await parseJson(request, createSchema);
  await checkFrequency(userId, "sessions");
  const overLimit = await usageLimitReached(userId);
  if (overLimit) throw new HttpError(429, overLimit);
  if (prompt) await checkFrequency(userId, "runs");
  return Response.json(
    await createSession(userId, {
      title,
      prompt,
      machine,
      repository: repository?.fullName ?? null,
      branch: repository?.branch ?? null,
    }),
    { status: 201 },
  );
});
