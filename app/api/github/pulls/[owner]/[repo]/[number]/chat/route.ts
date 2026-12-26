import { z } from "zod";

import { PR_CHAT_MESSAGE_LIMIT } from "@/lib/github/pull-request-review";
import { streamPrChat } from "@/lib/github/pr-chat.server";
import { parsePullRefParams } from "@/lib/github/pull-request-review.server";
import { parseJson, requireUserId, route } from "@/lib/http.server";

export const maxDuration = 120;

const chatSchema = z.object({
  messages: z
    .array(
      z
        .object({
          role: z.enum(["user", "assistant"]),
          parts: z
            .array(z.object({ type: z.string(), text: z.string().optional() }).passthrough())
            .default([]),
        })
        .passthrough(),
    )
    .min(1)
    .max(PR_CHAT_MESSAGE_LIMIT),
});

export const POST = route(
  async (request, { params }: RouteContext<"/api/github/pulls/[owner]/[repo]/[number]/chat">) => {
    const userId = await requireUserId(request);
    const ref = parsePullRefParams(await params);
    const { messages } = await parseJson(request, chatSchema, "Invalid chat request");
    const history = messages
      .map((m) => ({
        role: m.role,
        text: m.parts
          .filter((p) => p.type === "text" && typeof p.text === "string")
          .map((p) => p.text!)
          .join("\n")
          .trim(),
      }))
      .filter((m) => m.text.length > 0);
    if (!history.length) return Response.json({ error: "Message is empty" }, { status: 400 });
    return streamPrChat(userId, ref, history, request.signal);
  },
);
