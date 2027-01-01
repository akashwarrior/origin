import { z } from 'zod';

import { HttpError, parseSearchParams, privateJson } from '@/lib/http.server';
import { projectRoute } from '@/lib/projects/access.server';
import { machineDiff, machineFileDiff } from '@/lib/sessions/changes.server';
import { runningMachine } from '@/lib/sessions/machine.server';

import { workspacePath } from '../workspace-path';

export const maxDuration = 120;

const querySchema = z.union([
  z.strictObject({}),
  z.strictObject({
    repo: z.union([z.literal('.'), workspacePath]),
    path: workspacePath,
  }),
]);

export const GET = projectRoute(async (request, project) => {
  const query = parseSearchParams(request, querySchema);
  const machine =
    project.machineState === 'RUNNING'
      ? await runningMachine(project.id)
      : null;
  if (!machine) {
    if ('path' in query) {
      throw new HttpError(409, 'Wake the machine to load changes.');
    }
    return privateJson({ available: false, repos: [], truncated: false });
  }
  const diff =
    'path' in query
      ? await machineFileDiff(machine, query.repo, query.path, request.signal)
      : await machineDiff(machine, request.signal);
  return privateJson({ available: true, ...diff });
});
