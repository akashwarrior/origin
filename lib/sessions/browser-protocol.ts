import { z } from "zod";

export const BROWSER_VIEWPORT = { width: 1280, height: 800 };
export type BrowserViewport = typeof BROWSER_VIEWPORT;
export type BrowserStatus = BrowserViewport & {
  type: "status";
  running: boolean;
  url: string;
  title: string;
};
export type BrowserFrame = BrowserViewport & { type: "frame"; data: string };
export type BrowserStreamEvent = BrowserStatus | BrowserFrame | { type: "closed" };

const coordinate = z.number().min(0).max(4_000);
const point = { x: coordinate, y: coordinate };
const selector = z.string().min(1).max(500);

export const browserActionSchema = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("navigate"), url: z.string().trim().min(1).max(2_000) }),
  z.strictObject({ type: z.literal("back") }),
  z.strictObject({ type: z.literal("forward") }),
  z.strictObject({ type: z.literal("reload") }),
  z.strictObject({
    type: z.literal("resize"),
    width: z.number().min(320).max(2_400),
    height: z.number().min(240).max(1_600),
  }),
  z.strictObject({
    type: z.literal("click"),
    ...point,
    button: z.enum(["left", "right", "middle"]).optional(),
    clickCount: z.number().int().min(1).max(3).optional(),
  }),
  z.strictObject({
    type: z.literal("wheel"),
    ...point,
    deltaX: z.number().min(-4_000).max(4_000),
    deltaY: z.number().min(-4_000).max(4_000),
  }),
  z.strictObject({ type: z.literal("key"), key: z.string().min(1).max(64) }),
  z.strictObject({ type: z.literal("text"), text: z.string().min(1).max(4_000) }),
  z.strictObject({
    type: z.literal("inspect"),
    ...point,
  }),
  z.strictObject({
    type: z.literal("style"),
    selector,
    styles: z.record(z.string().min(1).max(64), z.string().max(200)),
  }),
  z.strictObject({
    type: z.literal("reset-style"),
    selector,
  }),
]);

export type BrowserAction = z.infer<typeof browserActionSchema>;
