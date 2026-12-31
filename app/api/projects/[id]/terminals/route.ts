import { HttpError, parseJson, route } from '@/lib/http.server';
import { requireProject } from '@/lib/projects/access.server';
import { machineName, usesDaytona } from '@/lib/sessions/machine-runtime';
import { ensureMachine } from '@/lib/sessions/machine.server';
import { workspaceJson } from '@/lib/sessions/controller';
import {
  createHostedTerminal,
  hostedTerminals,
  openTerminalSchema,
} from '@/lib/sessions/terminals.server';
import { errorMessage } from '@/lib/utils';

export const maxDuration = 300;

export const GET = route(
  async (request, { params }: RouteContext<'/api/projects/[id]/terminals'>) => {
    const project = await requireProject(request, (await params).id);
    if (project.machineState !== 'RUNNING') {
      return Response.json({ terminals: [] });
    }
    const name = machineName(project.id);
    const terminals = usesDaytona
      ? await hostedTerminals(name)
      : await workspaceJson(name, 'terminals', {}, request.signal);
    return Response.json({ terminals });
  },
);

export const POST = route(
  async (request, { params }: RouteContext<'/api/projects/[id]/terminals'>) => {
    const project = await requireProject(request, (await params).id);
    const options = await parseJson(request, openTerminalSchema);
    const machine = await ensureMachine(project.id, request.signal);
    if (usesDaytona) {
      return Response.json(await createHostedTerminal(machine.name, options), {
        status: 201,
      });
    }
    try {
      return Response.json(
        await workspaceJson(machine.name, 'create', options, request.signal),
        {
          status: 201,
        },
      );
    } catch (error) {
      throw new HttpError(
        409,
        errorMessage(error, 'Could not open a terminal'),
      );
    }
  },
);
