import { z } from 'zod';

/**
 * Per-message metadata. A subagent thread's user messages are briefs from the agent that started
 * it; a report is a subagent's result delivered to its parent, shown as a line rather than a bubble.
 */
const messageMetadataSchema = z.object({
  kind: z.enum(['brief', 'report']).optional(),
  subagent: z.object({ threadId: z.string() }).optional(),
  /** When it was sent (ms since epoch), for showing; the server sets it from the stored message. */
  createdAt: z.number().int().nonnegative().optional(),
  updatedAt: z.number().int().nonnegative().optional(),
  /** For a user message: the message it replies to, and the text quoted from it. */
  replyTo: z
    .object({
      messageId: z.string().min(1).max(100),
      role: z.enum(['user', 'assistant']),
      text: z.string().min(1).max(2_000),
    })
    .optional(),
});

export type ReplyTo = NonNullable<
  z.infer<typeof messageMetadataSchema>['replyTo']
>;

export const userMetadataSchema = messageMetadataSchema
  .pick({ replyTo: true, createdAt: true })
  .strict()
  .nullish();

export type Metadata = z.infer<typeof messageMetadataSchema>;
