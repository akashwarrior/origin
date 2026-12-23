import { z } from "zod";

import { schedulePulls } from "@/lib/github/session-pulls.server";
import { mergePullRequest, parsePullRefParams } from "@/lib/github/pull-request-review.server";
import { parseJson, requireUserId, route } from "@/lib/http.server";

type Params = { params: Promise<{ owner: string; repo: string; number: string }> };

const mergeSchema = z.strictObject({
  sha: z.string().regex(/^[0-9a-f]{40}$/i),
  method: z.enum(["squash", "merge", "rebase"]).default("squash"),
});

export const POST = route(async (request, { params }: Params) => {
  const userId = await requireUserId(request);
  const ref = parsePullRefParams(await params);
  const { method, sha } = await parseJson(request, mergeSchema, "Invalid merge options");
  await mergePullRequest(userId, ref, sha, method);
  await schedulePulls(`${ref.owner}/${ref.repo}`, { number: ref.number }).catch(() =>
    console.error("Could not schedule merged PR refresh"),
  );
  return new Response(null, { status: 204 });
});
