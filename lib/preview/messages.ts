import { z } from 'zod';

const rect = z.object({
  x: z.number(),
  y: z.number(),
  width: z.number(),
  height: z.number(),
});
const css = z.string().max(512);
const element = z.object({
  rect,
  tagName: z.string().max(100),
  selector: z.string().max(500),
  text: z.string().max(140),
  isMedia: z.boolean(),
  componentHint: z.string().max(1000).optional(),
  styles: z.object({
    'font-family': css,
    'font-size': css,
    color: css,
    opacity: css,
    'background-color': css,
    'object-fit': css,
    width: css,
    height: css,
    'min-width': css,
  }),
});

export type ElementRect = z.infer<typeof rect>;
export type InspectedElement = z.infer<typeof element>;

export const previewMessage = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('inspection'),
    element: element.nullable(),
    select: z.boolean(),
    id: z.number(),
  }),
  z.object({
    type: z.literal('styled'),
    rect: rect.nullable(),
    id: z.number(),
  }),
  z.object({
    type: z.literal('page'),
    path: z
      .string()
      .max(8192)
      .regex(/^\/(?!\/)/),
    title: z.string().max(120),
  }),
  z.object({
    type: z.literal('console'),
    level: z.enum(['log', 'info', 'warn', 'error', 'pageerror', 'network']),
    text: z.string().max(600),
  }),
]);
