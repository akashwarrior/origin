import type { NextRequest } from 'next/server';
import { HttpError, route } from '@/lib/http.server';
import { requireProject } from '@/lib/projects/access.server';
import { machineName, usesDaytona } from '@/lib/sessions/machine-runtime';
import { touchMachine } from '@/lib/sessions/machine.server';
import { hostedTerminal, localTerminal } from '@/lib/sessions/terminals.server';

export const maxDuration = 300;

const validId = usesDaytona ? /^p_[a-zA-Z0-9_-]+$/ : /^proc_[a-zA-Z0-9_-]+$/;

async function handle(
  request: NextRequest,
  { params }: RouteContext<'/api/projects/[id]/terminals/[terminalId]'>,
) {
  const { id, terminalId } = await params;
  const { project } = await requireProject(request, id);
  if (project.machineState !== 'RUNNING' || !validId.test(terminalId)) {
    throw new HttpError(404, 'Terminal not found');
  }
  const name = machineName(id);
  if (usesDaytona) {
    return hostedTerminal(name, terminalId, request);
  }
  touchMachine(id);
  return localTerminal(name, terminalId, request);
}

export const GET = route(handle);
export const POST = GET;
export const DELETE = GET;
