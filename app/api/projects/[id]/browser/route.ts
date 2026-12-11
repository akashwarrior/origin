import { z } from "zod";

import { parseJson, route } from "@/lib/http.server";
import { requireProject } from "@/lib/projects/access.server";
import {
  BROWSER_VIEWPORT,
  closeProjectBrowser,
  getBrowser,
  handleUserBrowserAction,
} from "@/lib/sessions/browser.server";
import { listActivePorts } from "@/lib/sessions/machine.server";

export const maxDuration = 60;

const browserActionSchema = z.discriminatedUnion("type", [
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
    x: z.number().min(0).max(4_000),
    y: z.number().min(0).max(4_000),
    button: z.enum(["left", "right", "middle"]).optional(),
    clickCount: z.number().int().min(1).max(3).optional(),
  }),
  z.strictObject({
    type: z.literal("wheel"),
    x: z.number().min(0).max(4_000),
    y: z.number().min(0).max(4_000),
    deltaX: z.number().min(-4_000).max(4_000),
    deltaY: z.number().min(-4_000).max(4_000),
  }),
  z.strictObject({ type: z.literal("key"), key: z.string().min(1).max(64) }),
  z.strictObject({ type: z.literal("text"), text: z.string().min(1).max(4_000) }),
  z.strictObject({
    type: z.literal("inspect"),
    x: z.number().min(0).max(4_000),
    y: z.number().min(0).max(4_000),
  }),
  z.strictObject({
    type: z.literal("style"),
    selector: z.string().min(1).max(500),
    styles: z.record(z.string().min(1).max(64), z.string().max(200)),
  }),
  z.strictObject({
    type: z.literal("reset-style"),
    selector: z.string().min(1).max(500),
  }),
]);

/** Returns current browser status, active container ports, and buffered console logs. */
export const GET = route(async (request, { params }: RouteContext<"/api/projects/[id]/browser">) => {
  const project = await requireProject(request, (await params).id);
  const existing = getBrowser(project.id);
  const ports = await listActivePorts(project.id, request.signal).catch(() => []);
  return Response.json(
    {
      running: Boolean(existing),
      url: existing?.url ?? "",
      title: existing?.title ?? "",
      width: existing?.viewport.width ?? BROWSER_VIEWPORT.width,
      height: existing?.viewport.height ?? BROWSER_VIEWPORT.height,
      ports,
      logs: existing?.logs.slice(-40) ?? [],
    },
    { headers: { "Cache-Control": "private, no-store" } },
  );
});

/** Dispatches a user interaction (navigation, resize, mouse, keyboard, visual element inspect/style). */
export const POST = route(async (request, { params }: RouteContext<"/api/projects/[id]/browser">) => {
  const project = await requireProject(request, (await params).id);
  const action = await parseJson(request, browserActionSchema);
  const result = await handleUserBrowserAction(project.id, action);
  if (result !== null) {
    return Response.json(result, { headers: { "Cache-Control": "private, no-store" } });
  }
  return new Response(null, { status: 204 });
});

/** Closes the session's Chromium instance to release container memory. */
export const DELETE = route(async (request, { params }: RouteContext<"/api/projects/[id]/browser">) => {
  const project = await requireProject(request, (await params).id);
  await closeProjectBrowser(project.id);
  return new Response(null, { status: 204 });
});
