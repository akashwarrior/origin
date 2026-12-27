import { HttpError, parseJson, route } from "@/lib/http.server";
import { requireProject } from "@/lib/projects/access.server";
import { machineName } from "@/lib/sessions/machine-runtime";
import { ensureMachine } from "@/lib/sessions/machine.server";
import { workspaceJson } from "@/lib/sessions/controller";
import { terminalOptionsSchema } from "@/lib/sessions/terminals.server";
import { errorMessage } from "@/lib/utils";

export const maxDuration = 300;

export const GET = route(async (request, { params }: RouteContext<"/api/projects/[id]/terminals">) => {
  const project = await requireProject(request, (await params).id);
  return Response.json({
    terminals:
      project.machineState === "RUNNING"
        ? await workspaceJson(machineName(project.id), "terminals", {}, request.signal).catch(() => [])
        : [],
  });
});

/** Opens a new shell, or a view of a background process's log, booting or waking the machine if needed. */
export const POST = route(async (request, { params }: RouteContext<"/api/projects/[id]/terminals">) => {
  const project = await requireProject(request, (await params).id);
  const options = await parseJson(request, terminalOptionsSchema);
  try {
    const machine = await ensureMachine(project.id, request.signal);
    return Response.json(await workspaceJson(machine.name, "create", options, request.signal), {
      status: 201,
    });
  } catch (error) {
    throw new HttpError(409, errorMessage(error, "Could not open a terminal"));
  }
});
