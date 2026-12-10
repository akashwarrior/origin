import { HttpError, parseJson, route } from "@/lib/http.server";
import { requireProject } from "@/lib/projects/access.server";
import { createTerminal, listTerminals, terminalOptionsSchema } from "@/lib/sessions/terminals.server";
import { errorMessage } from "@/lib/utils";

export const maxDuration = 300;


/** Open shells on the session's machine. */
export const GET = route(async (request, { params }: RouteContext<"/api/projects/[id]/terminals">) => {
  const project = await requireProject(request, (await params).id);
  return Response.json({ terminals: listTerminals(project.id) });
});

/** Opens a new shell, or a view of a background process's log, booting or waking the machine if needed. */
export const POST = route(async (request, { params }: RouteContext<"/api/projects/[id]/terminals">) => {
  const project = await requireProject(request, (await params).id);
  const options = await parseJson(request, terminalOptionsSchema);
  try {
    return Response.json(await createTerminal(project.id, options), { status: 201 });
  } catch (error) {
    throw new HttpError(409, errorMessage(error, "Could not open a terminal"));
  }
});
