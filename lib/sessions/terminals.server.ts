import { z } from "zod";
import { BACKGROUND_NAME } from "@/ai/environment";

export const terminalSizeSchema = z.strictObject({
  cols: z.number().int().min(1).max(1_000),
  rows: z.number().int().min(1).max(1_000),
});

export const terminalOptionsSchema = terminalSizeSchema.extend({
  follow: z.string().regex(BACKGROUND_NAME).optional(),
});
export type TerminalOptions = z.infer<typeof terminalOptionsSchema>;
