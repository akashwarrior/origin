import { randomUUID } from 'node:crypto';

import { HttpError, privateJson } from '@/lib/http.server';
import { previewStore } from '@/lib/preview/redis';
import { previewConfig } from '@/lib/preview/target';
import { projectRoute } from '@/lib/projects/access.server';
import { prepareLocalDesktop } from '@/lib/sessions/docker-machine.server';
import { exec } from '@/lib/sessions/container';
import { ensureDesktop, signedAccessUrl } from '@/lib/sessions/daytona';
import { usesDaytona } from '@/lib/sessions/machine-runtime';
import { ensureMachine } from '@/lib/sessions/machine.server';

export const POST = projectRoute(async (request, project, session) => {
  const machine = await ensureMachine(project.id, request.signal);
  if (usesDaytona) {
    const url = await signedAccessUrl(await ensureDesktop(machine.name), {
      operation: 'desktop',
    });
    return privateJson({ url });
  }

  await prepareLocalDesktop(machine.name);
  const result = await exec(machine, 'origin-desktop', {
    timeoutMs: 15_000,
    signal: request.signal,
  });
  if (result.exitCode !== 0) {
    throw new HttpError(502, 'Could not start the local desktop.');
  }
  const ticket = randomUUID();
  const grant = {
    sessionId: session.id,
    target: { projectId: project.id, port: 5900 },
  };
  const store = await previewStore();
  await store.set('desktop:' + ticket, JSON.stringify(grant), { EX: 30 });
  const { domain } = previewConfig();
  const protocol = domain.protocol === 'https:' ? 'wss' : 'ws';
  return privateJson({
    url: `${protocol}://${domain.host}/desktop/${ticket}`,
  });
});
