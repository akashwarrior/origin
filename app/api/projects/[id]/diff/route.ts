import { z } from 'zod';

import { HttpError, parseSearchParams, route } from '@/lib/http.server';
import { requireProject } from '@/lib/projects/access.server';
import { machineDiff, machineFileDiff } from '@/lib/sessions/changes.server';
import { runningMachine } from '@/lib/sessions/machine.server';

export const maxDuration = 120;

const relative = z
  .string()
  .min(1)
  .max(4096)
  .refine(
    path =>
      !path.startsWith('/') &&
      !path.includes('\0') &&
      !path.split('/').includes('..'),
  );
const querySchema = z.union([
  z.strictObject({}),
  z.strictObject({ repo: relative, path: relative }),
]);

/** Changes in every repository on the machine. Reads only a running machine; it never boots one. */
export const GET = route(
  async (request, { params }: RouteContext<'/api/projects/[id]/diff'>) => {
    const project = await requireProject(request, (await params).id);
    const query = parseSearchParams(request, querySchema);
    const machine =
      project.machineState === 'RUNNING'
        ? await runningMachine(project.id)
        : null;
    if (!machine) {
      if ('path' in query) {
        throw new HttpError(409, 'Wake the machine to load changes.');
      }
      return Response.json({ available: false, repos: [], truncated: false });
    }
    const diff =
      'path' in query
        ? await machineFileDiff(machine, query.repo, query.path, request.signal)
        : await machineDiff(machine, request.signal);
    return Response.json(
      { available: true, ...diff },
      { headers: { 'Cache-Control': 'private, no-store' } },
    );
  },
);
