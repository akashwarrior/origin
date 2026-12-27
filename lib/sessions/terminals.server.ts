import { z } from "zod";

export const terminalSizeSchema = z.strictObject({
  cols: z.number().int().min(1).max(1_000),
  rows: z.number().int().min(1).max(1_000),
});

export const terminalOptionsSchema = terminalSizeSchema.extend({
  follow: z
    .string()
    .regex(/^[a-z0-9][a-z0-9-]{0,39}$/)
    .optional(),
});
export type TerminalOptions = z.infer<typeof terminalOptionsSchema>;
