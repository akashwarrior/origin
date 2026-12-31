import type { NextRequest } from 'next/server';
import { z } from 'zod';
import {
  workspaceStream,
  HttpError,
  parseJson,
  parseSearchParams,
  route,
} from '@/lib/http.server';
import { requireProject } from '@/lib/projects/access.server';
import {
  hostedTerminal,
  terminalInputSchema,
} from '@/lib/sessions/terminals.server';
import { workspaceRequest } from '@/lib/sessions/controller';
import { machineName, usesDaytona } from '@/lib/sessions/machine-runtime';
import { touchMachine } from '@/lib/sessions/machine.server';

export const maxDuration = 300;

const cursorSchema = z.object({
  after: z.coerce.number().int().nonnegative().default(0),
});

async function handle(
  request: NextRequest,
  { params }: RouteContext<'/api/projects/[id]/terminals/[terminalId]'>,
) {
  const { id, terminalId } = await params;
  const project = await requireProject(request, id);
  const name = machineName(id);
  if (
    project.machineState !== 'RUNNING' ||
    !(usesDaytona
      ? /^p_[a-zA-Z0-9_-]+$/.test(terminalId)
      : z.uuid().safeParse(terminalId).success)
  ) {
    throw new HttpError(404, 'Terminal not found');
  }
  if (usesDaytona) {
    return hostedTerminal(name, terminalId, request);
  }
  const input =
    request.method === 'POST'
      ? await parseJson(request, terminalInputSchema)
      : request.method === 'DELETE'
        ? { close: true }
        : {
            after:
              Number(request.headers.get('last-event-id')) ||
              parseSearchParams(request, cursorSchema).after,
          };
  touchMachine(id);
  const response = await workspaceRequest(
    name,
    'terminal',
    { id: terminalId, ...input },
    request.signal,
  );
  if (!response.ok) {
    throw new HttpError(response.status, 'Terminal unavailable');
  }
  if (request.method === 'GET') {
    return workspaceStream(response);
  }
  await response.body?.cancel();
  return new Response(null, { status: 204 });
}

export const GET = route(handle);
export const POST = GET;
export const DELETE = GET;
