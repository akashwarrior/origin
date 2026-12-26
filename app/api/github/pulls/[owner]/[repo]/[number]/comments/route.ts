import { z } from "zod";

import {
  addConversationComment,
  createInlineComment,
  parsePullRefParams,
  replyToInlineComment,
} from "@/lib/github/pull-request-review.server";
import { parseJson, requireUserId, route } from "@/lib/http.server";

const bodySchema = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("conversation"),
    body: z.string().trim().min(1).max(65_536),
  }),
  z.strictObject({
    kind: z.literal("inline"),
    body: z.string().trim().min(1).max(65_536),
    commitSha: z.string().regex(/^[0-9a-f]{40}$/i),
    path: z.string().min(1).max(4_096),
    line: z.number().int().positive(),
    side: z.enum(["additions", "deletions"]),
    startLine: z.number().int().positive().nullable().default(null),
    pending: z.boolean().default(true),
  }),
  z.strictObject({
    kind: z.literal("reply"),
    commentId: z.string().min(1).max(100),
    body: z.string().trim().min(1).max(65_536),
  }),
]);

export const POST = route(
  async (request, { params }: RouteContext<"/api/github/pulls/[owner]/[repo]/[number]/comments">) => {
    const userId = await requireUserId(request);
    const ref = parsePullRefParams(await params);
    const payload = await parseJson(request, bodySchema, "Invalid comment");
    if (payload.kind === "conversation") {
      const comment = await addConversationComment(userId, ref, payload.body);
      return Response.json({ comment }, { status: 201 });
    }
    if (payload.kind === "reply") {
      await replyToInlineComment(userId, ref, payload.commentId, payload.body);
      return new Response(null, { status: 204 });
    }
    await createInlineComment(userId, ref, payload);
    return new Response(null, { status: 204 });
  },
);
