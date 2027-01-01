import { HttpError, parseJson, privateJson } from '@/lib/http.server';
import { projectRoute } from '@/lib/projects/access.server';
import { activeWorkspace } from '@/lib/sessions/container';
import { machineName } from '@/lib/sessions/machine-runtime';
import { ensureMachine } from '@/lib/sessions/machine.server';
import {
  sessionTerminals,
  openTerminalSchema,
} from '@/lib/sessions/terminals.server';

export const maxDuration = 300;

export const GET = projectRoute(async (request, project) => {
  if (project.machineState !== 'RUNNING') {
    return privateJson({ terminals: [] });
  }
  const { terminals } = await sessionTerminals(
    await activeWorkspace(machineName(project.id)),
    request.signal,
  );
  return privateJson({ terminals });
});

export const POST = projectRoute(async (request, project) => {
  const options = await parseJson(request, openTerminalSchema);
  const machine = await ensureMachine(project.id, request.signal);
  const { terminals, start } = await sessionTerminals(machine, request.signal);
  if (terminals.length >= 8) {
    throw new HttpError(409, 'A session can have at most 8 open terminals.');
  }
  const { id } = await start(options);
  return privateJson({ id }, 201);
});
