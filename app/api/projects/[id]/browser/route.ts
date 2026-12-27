import { parseJson, route } from "@/lib/http.server";
import { requireProject } from "@/lib/projects/access.server";
import { closeProjectBrowser, getBrowser, handleUserBrowserAction } from "@/lib/sessions/browser.server";
import { BROWSER_VIEWPORT, browserActionSchema } from "@/lib/sessions/browser-protocol";
import { listActivePorts } from "@/lib/sessions/machine.server";

export const maxDuration = 300;

/** Returns current browser status, active container ports, and buffered console logs. */
export const GET = route(async (request, { params }: RouteContext<"/api/projects/[id]/browser">) => {
  const project = await requireProject(request, (await params).id);
  const [existing, ports] =
    project.machineState === "RUNNING"
      ? await Promise.all([
          getBrowser(project.id, request.signal),
          listActivePorts(project.id, request.signal).catch(() => []),
        ])
      : [null, []];
  return Response.json(
    {
      running: Boolean(existing),
      url: existing?.url ?? "",
      title: existing?.title ?? "",
      width: existing?.viewport.width ?? BROWSER_VIEWPORT.width,
      height: existing?.viewport.height ?? BROWSER_VIEWPORT.height,
      ports,
      logs: existing?.logs ?? [],
    },
    { headers: { "Cache-Control": "private, no-store" } },
  );
});

/** Dispatches a user interaction (navigation, resize, mouse, keyboard, visual element inspect/style). */
export const POST = route(async (request, { params }: RouteContext<"/api/projects/[id]/browser">) => {
  const project = await requireProject(request, (await params).id);
  const action = await parseJson(request, browserActionSchema);
  const result = await handleUserBrowserAction(project.id, action, request.signal);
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
