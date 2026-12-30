import { z } from "zod";
import { workspaceStream, HttpError, parseJson, route } from "@/lib/http.server";
import { requireProject } from "@/lib/projects/access.server";
import { terminalSizeSchema } from "@/lib/sessions/terminals.server";
import { workspaceRequest } from "@/lib/sessions/controller";
import { machineName } from "@/lib/sessions/machine-runtime";
import { touchMachine } from "@/lib/sessions/machine.server";

export const maxDuration = 300;
const inputSchema = z.union([
  z.strictObject({ input: z.string().max(64 * 1024) }),
  z.strictObject({ resize: terminalSizeSchema }),
]);

async function handle(
  request: Request,
  { params }: RouteContext<"/api/projects/[id]/terminals/[terminalId]">,
) {
  const { id, terminalId } = await params;
  const project = await requireProject(request, id);
  if (project.machineState !== "RUNNING" || !z.uuid().safeParse(terminalId).success) {
    throw new HttpError(404, "Terminal not found");
  }
  const input =
    request.method === "POST"
      ? await parseJson(request, inputSchema)
      : request.method === "DELETE"
        ? { close: true }
        : { after: Number(request.headers.get("last-event-id")) || 0 };
  touchMachine(id);
  const response = await workspaceRequest(
    machineName(id),
    "terminal",
    { id: terminalId, ...input },
    request.signal,
  );
  if (!response.ok) {
    throw new HttpError(response.status, "Terminal unavailable");
  }
  if (request.method === "GET") {
    return workspaceStream(response);
  }
  await response.body?.cancel();
  return new Response(null, { status: 204 });
}

export const GET = route(handle);
export const POST = GET;
export const DELETE = GET;
