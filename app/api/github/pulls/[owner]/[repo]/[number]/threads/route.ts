import { z } from "zod";

import { parsePullRefParams, resolveReviewThread } from "@/lib/github/pull-request-review.server";
import { parseJson, requireUserId, route } from "@/lib/http.server";

type Params = { params: Promise<{ owner: string; repo: string; number: string }> };

const resolveSchema = z.strictObject({
  threadId: z.string().min(1).max(200),
  resolved: z.boolean(),
});

export const PATCH = route(async (request, { params }: Params) => {
  const userId = await requireUserId(request);
  const ref = parsePullRefParams(await params);
  const { threadId, resolved } = await parseJson(request, resolveSchema, "Invalid thread update");
  await resolveReviewThread(userId, ref, threadId, resolved);
  return new Response(null, { status: 204 });
});
