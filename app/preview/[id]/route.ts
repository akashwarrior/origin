import { auth } from '@/lib/auth';
import { route } from '@/lib/http.server';
import { authorizePreview, isPreviewId } from '@/lib/preview/access';
import { previewStore } from '@/lib/preview/redis';
import { previewTiming } from '@/lib/preview/timing.server';
import { previewConfig } from '@/lib/preview/target';
import { getOwnedProject } from '@/lib/projects/access.server';
import { usesDaytona } from '@/lib/sessions/machine-runtime';

const headers = {
  'Cache-Control': 'private, no-store',
  'Referrer-Policy': 'no-referrer',
};
const redirect = (location: string) =>
  new Response(null, { status: 303, headers: { ...headers, location } });

// This browser navigation must reach sign-in even without an app cookie.
export const GET = route(
  async (request, { params }: RouteContext<'/preview/[id]'>) => {
    const { id } = await params;
    const unavailable = () =>
      new Response(
        'Preview unavailable. Open it again from your Origin session.',
        { status: 404, headers },
      );
    if (!isPreviewId(id)) {
      return unavailable();
    }
    const config = previewConfig();
    const start = performance.now();
    const session = await auth.api.getSession({ headers: request.headers });
    if (!session) {
      return redirect(new URL('/login?preview=' + id, config.app).href);
    }
    const signedIn = performance.now();
    const grant = await authorizePreview(
      await previewStore(),
      config,
      id,
      session.session.id,
      async ({ projectId, port }) => {
        const project = await getOwnedProject(projectId, session.user.id);
        if (project?.machineState !== 'RUNNING') {
          return false;
        }
        // Daytona routes the requested port directly. Only local Docker needs discovery here.
        if (usesDaytona) {
          return true;
        }
        const { listActivePorts } =
          await import('@/lib/sessions/machine.server');
        const ports = await listActivePorts(projectId, request.signal);
        return ports.some(entry => entry.port === port);
      },
    );
    if (!grant) {
      return unavailable();
    }
    const response = redirect(grant.location);
    response.headers.set(
      'server-timing',
      previewTiming(request, grant.target, 'access', {
        session: signedIn - start,
        grant: performance.now() - signedIn,
      }),
    );
    return response;
  },
);
