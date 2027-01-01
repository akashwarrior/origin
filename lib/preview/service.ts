import { request } from 'node:http';
import type { Duplex } from 'node:stream';

import prisma from '@/lib/prisma';
import { workspaceController } from '@/lib/sessions/controller';
import { machineName } from '@/lib/sessions/machine-runtime';

import type { PreviewDependencies } from './access';
import { createPreviewServer } from './proxy';
import { previewStore } from './redis';
import { previewConfig, type Target } from './target';

export function previewDependencies(): PreviewDependencies {
  return {
    config: previewConfig(),
    store: previewStore,
    async active({ sessionId, target }) {
      // Checking the original login also invalidates grants after logout and password resets.
      return prisma.project.findFirst({
        where: {
          id: target.projectId,
          machineState: 'RUNNING',
          user: {
            sessions: {
              some: { id: sessionId, expiresAt: { gt: new Date() } },
            },
          },
        },
        select: { sandboxId: true },
      });
    },
  };
}

async function connectDocker({ projectId, port }: Target) {
  const { origin, headers } = await workspaceController(machineName(projectId));
  return new Promise<Duplex>((resolve, reject) => {
    const req = request(origin, {
      method: 'CONNECT',
      path: '127.0.0.1:' + port,
      headers,
      agent: false,
    });
    req.setTimeout(15_000, () =>
      req.destroy(new Error('Preview connection timed out')),
    );
    req.once('error', reject);
    req.once('connect', (response, socket, head) => {
      if (response.statusCode !== 200) {
        socket.destroy();
        reject(new Error('Preview connection failed'));
        return;
      }
      socket.setTimeout(0);
      if (head.length) {
        socket.unshift(head);
      }
      resolve(socket);
    });
    req.end();
  });
}

export function startPreviewService() {
  const deps = previewDependencies();
  const server = createPreviewServer({ ...deps, connect: connectDocker });
  server.listen(Number(deps.config.domain.port || 80), '127.0.0.1');
  return server;
}
