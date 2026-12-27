import { workspaceStream, route } from "@/lib/http.server";
import { requireProject } from "@/lib/projects/access.server";
import { ensureMachine, listActivePorts } from "@/lib/sessions/machine.server";
import { workspaceRequest } from "@/lib/sessions/controller";

export const maxDuration = 300;

/** Live screencast + URL/title stream for the session's headless Chromium browser over SSE. */
export const GET = route(async (request, { params }: RouteContext<"/api/projects/[id]/browser/stream">) => {
  const project = await requireProject(request, (await params).id);
  const machine = await ensureMachine(project.id, request.signal);
  const initialUrl = (await listActivePorts(project.id, request.signal))[0]?.url;
  return workspaceStream(await workspaceRequest(machine.name, "watch", { initialUrl }, request.signal));
});
