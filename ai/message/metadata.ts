import { z } from "zod";

/**
 * Per-message metadata. A subagent thread's user messages are briefs from the agent that started
 * it; a report is a subagent's result delivered to its parent, shown as a line rather than a bubble.
 */
const messageMetadataSchema = z.object({
  kind: z.enum(["brief", "report"]).optional(),
  /** For a brief: who sent it ("Main" or "Subagent 1"). */
  from: z.string().optional(),
  /** For a report: the subagent it came from. */
  subagent: z
    .object({
      threadId: z.string(),
      name: z.string(),
      title: z.string(),
      status: z.enum(["done", "stopped", "failed"]),
    })
    .optional(),
  /** When it was sent (ms since epoch), for showing; the server sets it from the stored message. */
  createdAt: z.number().int().nonnegative().optional(),
  updatedAt: z.number().int().nonnegative().optional(),
  /** For a user message: the message it replies to, and the text quoted from it. */
  replyTo: z
    .object({
      messageId: z.string().min(1).max(100),
      role: z.enum(["user", "assistant"]),
      text: z.string().min(1).max(2_000),
    })
    .optional(),
});

export type ReplyTo = NonNullable<
  z.infer<typeof messageMetadataSchema>["replyTo"]
>;

export const metadataSchema = messageMetadataSchema.optional().nullable();

export type Metadata = z.infer<typeof messageMetadataSchema>;
