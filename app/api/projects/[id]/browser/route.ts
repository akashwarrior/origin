import { z } from 'zod';

import { HttpError, parseJson, privateJson, route } from '@/lib/http.server';
import { issuePreview } from '@/lib/preview/access';
import { previewStore } from '@/lib/preview/redis';
import {
  previewConfig,
  previewablePort,
  workspacePort,
} from '@/lib/preview/target';
import { projectRoute, requireProject } from '@/lib/projects/access.server';
import { ensureMachine, listActivePorts } from '@/lib/sessions/machine.server';

const previewSchema = z.strictObject({ url: z.url().max(2000) });

export const GET = projectRoute(async (request, project) => {
  const ports =
    project.machineState === 'RUNNING'
      ? await listActivePorts(project.id, request.signal)
      : [];
  return privateJson({ ports });
});

export const POST = route(
  async (request, { params }: RouteContext<'/api/projects/[id]/browser'>) => {
    const config = previewConfig();
    if (request.headers.get('origin') !== config.app.origin) {
      throw new HttpError(403, 'Open previews from Origin.');
    }
    const { project, session } = await requireProject(
      request,
      (await params).id,
    );
    const { url } = await parseJson(request, previewSchema);
    const app = new URL(url);
    const port = workspacePort(app);
    if (
      !port ||
      !previewablePort(port) ||
      app.username ||
      app.password ||
      app.pathname.startsWith('//')
    ) {
      throw new HttpError(
        400,
        'Enter a workspace URL such as http://localhost:3000.',
      );
    }
    if (project.machineState !== 'RUNNING') {
      await ensureMachine(project.id, request.signal);
    }
    const { location } = await issuePreview(
      await previewStore(),
      config,
      { projectId: project.id, port },
      app.pathname + app.search + app.hash,
      session.id,
    );
    return privateJson({ location });
  },
);
