import { z } from "zod";
import { BACKGROUND_NAME } from "@/ai/environment";

import { parseSearchParams, route } from "@/lib/http.server";
import { requireProject } from "@/lib/projects/access.server";
import { listBackgroundProcesses, stopBackgroundProcess } from "@/lib/sessions/machine.server";

/** The agent's background processes on the session's machine: none while it sleeps. */
export const GET = route(async (request, { params }: RouteContext<"/api/projects/[id]/processes">) => {
  const project = await requireProject(request, (await params).id);
  return Response.json({ processes: await listBackgroundProcesses(project.id, request.signal) });
});

const stopSchema = z.object({ name: z.string().regex(BACKGROUND_NAME) });

/** Stops one of them (`?name=`), with everything it started. */
export const DELETE = route(async (request, { params }: RouteContext<"/api/projects/[id]/processes">) => {
  const project = await requireProject(request, (await params).id);
  const { name } = parseSearchParams(request, stopSchema);
  await stopBackgroundProcess(project.id, name);
  return new Response(null, { status: 204 });
});
