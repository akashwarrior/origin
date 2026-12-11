import { eventStream, route } from "@/lib/http.server";
import { requireProject } from "@/lib/projects/access.server";
import { ensureBrowser, subscribeBrowser } from "@/lib/sessions/browser.server";

export const maxDuration = 300;

/** Live screencast + URL/title stream for the session's headless Chromium browser over SSE. */
export const GET = route(async (request, { params }: RouteContext<"/api/projects/[id]/browser/stream">) => {
  const project = await requireProject(request, (await params).id);
  const session = await ensureBrowser(project.id, request.signal);
  return eventStream(request, (send, close) =>
    subscribeBrowser(session, (event) => {
      if (event.type !== "closed") return send(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`);
      send("event: closed\ndata: {}\n\n");
      close();
    }),
  );
});
