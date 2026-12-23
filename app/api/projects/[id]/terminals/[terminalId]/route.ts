import { z } from "zod";

import { eventStream, HttpError, parseJson, route } from "@/lib/http.server";
import { requireProject } from "@/lib/projects/access.server";
import {
  closeTerminal,
  getTerminal,
  resizeTerminal,
  subscribeTerminal,
  terminalSizeSchema,
  writeTerminal,
} from "@/lib/sessions/terminals.server";

const inputSchema = z.union([
  z.strictObject({ input: z.string().max(64 * 1024) }),
  z.strictObject({ resize: terminalSizeSchema }),
]);

async function requireTerminal(request: Request, params: Promise<{ id: string; terminalId: string }>) {
  const { id, terminalId } = await params;
  const project = await requireProject(request, id);
  const terminal = getTerminal(project.id, terminalId);
  if (!terminal) throw new HttpError(404, "Terminal not found");
  return terminal;
}

/** The shell's output as server-sent events: base64 chunks, then an `exit` event. */
export const GET = route(
  async (request, { params }: RouteContext<"/api/projects/[id]/terminals/[terminalId]">) => {
    const terminal = await requireTerminal(request, params);
    return eventStream(request, (send, close) =>
      subscribeTerminal(terminal, (event) => {
        if (event.type === "output") return send(`data: ${event.data.toString("base64")}\n\n`);
        send(`event: exit\ndata: ${event.code ?? ""}\n\n`);
        close();
      }),
    );
  },
);

/** Keystrokes (`input`) or a new window size (`resize`). */
export const POST = route(
  async (request, { params }: RouteContext<"/api/projects/[id]/terminals/[terminalId]">) => {
    const terminal = await requireTerminal(request, params);
    const body = await parseJson(request, inputSchema);
    if ("input" in body) writeTerminal(terminal, body.input);
    else await resizeTerminal(terminal, body.resize);
    return new Response(null, { status: 204 });
  },
);

export const DELETE = route(
  async (request, { params }: RouteContext<"/api/projects/[id]/terminals/[terminalId]">) => {
    closeTerminal(await requireTerminal(request, params));
    return new Response(null, { status: 204 });
  },
);
