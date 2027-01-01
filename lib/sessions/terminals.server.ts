import { ProcessNotFoundError } from '@daytona/sdk/v2';
import {
  ProcessOutputLostError,
  SandboxError,
  type Attachment,
  type Process,
} from '@docker/sandbox-sdk';
import type { NextRequest } from 'next/server';
import { z } from 'zod';

import {
  HttpError,
  parseJson,
  parseSearchParams,
  privateJson,
} from '@/lib/http.server';
import { daytonaToolbox, signedAccessUrl } from './daytona';
import { localSandbox } from './docker-machine.server';
import { WORKSPACE } from './machine-image';
import { usesDaytona } from './machine-runtime';

const size = z.int().min(1).max(1_000);
export const openTerminalSchema = z.strictObject({ cols: size, rows: size });
type TerminalOptions = z.infer<typeof openTerminalSchema>;

const resizeSchema = z.strictObject({ resize: openTerminalSchema });
const terminalInputSchema = z.union([
  z.strictObject({ input: z.string().max(64 * 1024) }),
  resizeSchema,
]);

const SHELL_TAG = 'origin-shell';

export async function sessionTerminals(name: string, signal: AbortSignal) {
  if (usesDaytona) {
    const { sandbox } = await daytonaToolbox(name);
    const { items } = await sandbox.pty.list();
    return {
      terminals: items
        .filter(shell => shell.tag === SHELL_TAG && shell.state !== 'terminal')
        .map(({ id, createdAt }) => ({ id, createdAt: Date.parse(createdAt) })),
      start: (terminal: TerminalOptions) =>
        sandbox.pty.start('bash -i', {
          tag: SHELL_TAG,
          terminal,
          cwd: WORKSPACE,
        }),
    };
  }
  const sandbox = await localSandbox(name);
  const shells = sandbox.processes({
    tag: SHELL_TAG,
    status: 'running',
    signal,
  });
  return {
    terminals: await Array.fromAsync(shells, shell => ({
      id: shell.id,
      createdAt: shell.createdAt?.getTime() ?? 0,
    })),
    start: (pty: TerminalOptions) =>
      sandbox.command('bash', '-i').start({
        tag: SHELL_TAG,
        pty,
        workingDir: WORKSPACE,
        signal,
      }),
  };
}

export async function hostedTerminal(
  name: string,
  id: string,
  request: Request,
) {
  const { sandbox } = await daytonaToolbox(name);
  const shell = sandbox.pty.connect(id);
  try {
    const info = await shell.get();
    if (info.id !== id || info.tag !== SHELL_TAG || info.state === 'terminal') {
      throw new HttpError(404, 'Terminal not found');
    }
    if (request.method === 'GET') {
      const url = await signedAccessUrl(sandbox.id, {
        operation: 'process_attach',
        processId: id,
      });
      return privateJson({ url });
    }
    if (request.method === 'DELETE') {
      await shell.kill();
    } else {
      const { resize } = await parseJson(request, resizeSchema);
      await shell.resize(resize.cols, resize.rows);
    }
    return new Response(null, { status: 204 });
  } catch (error) {
    if (error instanceof ProcessNotFoundError) {
      throw new HttpError(404, 'Terminal not found');
    }
    throw error;
  }
}

const cursor = z
  .string()
  .refine(value => /^\d{1,20}$/.test(value) && BigInt(value) < 2n ** 64n);
const cursorSchema = z.object({ after: cursor.optional() });

// Share the live SDK attachment with input requests. Docker owns the shell and scrollback.
const viewers = new Set<{ name: string; id: string; pty: Attachment }>();

export async function localTerminal(
  name: string,
  id: string,
  request: NextRequest,
) {
  if (request.method === 'POST') {
    const input = await parseJson(request, terminalInputSchema);
    const viewer = viewers.values().find(v => v.name === name && v.id === id);
    if ('resize' in input) {
      await viewer?.pty.resize(input.resize);
    } else {
      if (!viewer) {
        throw new HttpError(409, 'Terminal disconnected');
      }
      await new Promise<void>((resolve, reject) => {
        viewer.pty
          .stdin()
          .write(input.input, error => (error ? reject(error) : resolve()));
      });
    }
    return new Response(null, { status: 204 });
  }

  const { after } = parseSearchParams(request, cursorSchema);
  const last = request.headers.get('last-event-id');
  if (last !== null && !cursor.safeParse(last).success) {
    throw new HttpError(400, 'Invalid terminal cursor');
  }
  const resumeFrom = last ?? after;
  const sandbox = await localSandbox(name);
  const { signal } = request;
  try {
    const shell = await sandbox.process(id, { signal });
    if (shell.tag !== SHELL_TAG || shell.status !== 'running') {
      throw new HttpError(404, 'Terminal not found');
    }
    if (request.method === 'DELETE') {
      await shell.signal('kill', { signal });
      return new Response(null, { status: 204 });
    }
    const pty = await shell.attach({ resumeFrom, signal });
    return terminalStream(name, shell, pty, signal);
  } catch (error) {
    if (error instanceof SandboxError && error.isNotFound) {
      throw new HttpError(404, 'Terminal not found');
    }
    throw error;
  }
}

function terminalStream(
  name: string,
  shell: Process,
  pty: Attachment,
  signal: AbortSignal,
) {
  const viewer = { name, id: shell.id, pty };
  const events = pty[Symbol.asyncIterator]();
  function close() {
    if (viewers.delete(viewer)) {
      signal.removeEventListener('abort', close);
      pty.close();
    }
  }
  const stream = new ReadableStream<string>({
    start(controller) {
      viewers.add(viewer);
      signal.addEventListener('abort', close, { once: true });
      controller.enqueue('retry: 500\n\n');
    },
    async pull(controller) {
      try {
        const { value, done } = await events.next();
        if (done || value.type === 'exited') {
          controller.enqueue('event: exit\ndata: exit\n\n');
          controller.close();
          close();
        } else if (value.type === 'output') {
          controller.enqueue(
            `id: ${value.streamSequence}\ndata: ${Buffer.from(value.data).toString('base64')}\n\n`,
          );
        } else {
          controller.enqueue(': keep-alive\n\n');
        }
      } catch (error) {
        close();
        if (!(
          error instanceof ProcessOutputLostError ||
          (error instanceof SandboxError && error.isFailedPrecondition)
        )) {
          throw error;
        }
        // Docker reports the oldest retained cursor only on a valid attachment.
        await shell.refresh({ signal });
        await using live = await shell.attach({
          resumeFrom: shell.lastStreamSequence,
          signal,
        });
        const { value } = await live[Symbol.asyncIterator]().next();
        const after =
          value?.type === 'retention'
            ? value.oldestAvailableCursor
            : shell.lastStreamSequence;
        controller.enqueue(`id: ${after}\nevent: reset\ndata: reset\n\n`);
        controller.close();
      }
    },
    cancel: close,
  });
  return new Response(stream.pipeThrough(new TextEncoderStream()), {
    headers: {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'private, no-store, no-transform',
      'X-Accel-Buffering': 'no',
    },
  });
}
