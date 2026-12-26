import { z } from "zod";

import {
  discardPendingReview,
  parsePullRefParams,
  submitPullRequestReview,
} from "@/lib/github/pull-request-review.server";
import { parseJson, requireUserId, route } from "@/lib/http.server";

const submitSchema = z.strictObject({
  commitSha: z.string().regex(/^[0-9a-f]{40}$/i),
  event: z.enum(["APPROVE", "REQUEST_CHANGES", "COMMENT"]),
  body: z.string().max(65_536).nullable().default(null),
});

export const POST = route(
  async (request, { params }: RouteContext<"/api/github/pulls/[owner]/[repo]/[number]/review">) => {
    const userId = await requireUserId(request);
    const ref = parsePullRefParams(await params);
    const payload = await parseJson(request, submitSchema, "Invalid review");
    await submitPullRequestReview(userId, ref, payload);
    return new Response(null, { status: 204 });
  },
);

export const DELETE = route(
  async (request, { params }: RouteContext<"/api/github/pulls/[owner]/[repo]/[number]/review">) => {
    const userId = await requireUserId(request);
    const ref = parsePullRefParams(await params);
    await discardPendingReview(userId, ref);
    return new Response(null, { status: 204 });
  },
);
