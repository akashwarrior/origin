import { z } from "zod";

import {
  getPullRequestSummary,
  parsePullRefParams,
  updatePullRequestFields,
} from "@/lib/github/pull-request-review.server";
import { parseJson, requireUserId, route } from "@/lib/http.server";

const patchSchema = z.strictObject({
  title: z.string().trim().min(1).max(256).optional(),
  body: z.string().max(65_536).optional(),
  draft: z.boolean().optional(),
});

export const GET = route(
  async (request, { params }: RouteContext<"/api/github/pulls/[owner]/[repo]/[number]">) => {
    const userId = await requireUserId(request);
    const ref = parsePullRefParams(await params);
    return Response.json(await getPullRequestSummary(userId, ref), {
      headers: { "Cache-Control": "private, no-store" },
    });
  },
);

export const PATCH = route(
  async (request, { params }: RouteContext<"/api/github/pulls/[owner]/[repo]/[number]">) => {
    const userId = await requireUserId(request);
    const ref = parsePullRefParams(await params);
    const patch = await parseJson(request, patchSchema, "Invalid pull request update");
    await updatePullRequestFields(userId, ref, patch);
    return new Response(null, { status: 204 });
  },
);
