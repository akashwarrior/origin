import { auth } from "@/lib/auth";
import { route } from "@/lib/http.server";
import { authorizePreview, isPreviewId } from "@/lib/preview/access";
import { previewStore } from "@/lib/preview/redis";
import { previewConfig } from "@/lib/preview/target";
import { getOwnedProject } from "@/lib/projects/access.server";
import { listActivePorts } from "@/lib/sessions/machine.server";

const headers = { "Cache-Control": "private, no-store", "Referrer-Policy": "no-referrer" };
const redirect = (location: string) => new Response(null, { status: 303, headers: { ...headers, location } });

// This browser navigation must reach sign-in even without an app cookie.
export const GET = route(async (request, { params }: RouteContext<"/preview/[id]">) => {
  const { id } = await params;
  const unavailable = () =>
    new Response("Preview unavailable. Open it again from your Origin session.", { status: 404, headers });
  if (!isPreviewId(id)) return unavailable();
  const config = previewConfig();
  const session = await auth.api.getSession({ headers: request.headers });
  if (!session) return redirect(new URL("/login?preview=" + id, config.app).href);
  const location = await authorizePreview(
    await previewStore(),
    config,
    id,
    session.session.id,
    async ({ projectId, port }) => {
      const project = await getOwnedProject(projectId, session.user.id);
      if (project?.machineState !== "RUNNING") return false;
      const ports = await listActivePorts(projectId, request.signal);
      return ports.some((entry) => entry.port === port);
    },
  );
  return location ? redirect(location) : unavailable();
});
