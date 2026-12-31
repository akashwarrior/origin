import { z } from 'zod';
import { ProcessNotFoundError } from '@daytona/sdk/v2';
import { HttpError, parseJson } from '@/lib/http.server';
import { daytonaToolbox, signedTerminalUrl } from './daytona';
import { WORKSPACE } from './machine-image';

const size = z.number().int().min(1).max(1_000);
export const openTerminalSchema = z.strictObject({ cols: size, rows: size });
export type TerminalOptions = z.infer<typeof openTerminalSchema>;

export const terminalInputSchema = z.union([
  z.strictObject({ input: z.string().max(64 * 1024) }),
  z.strictObject({ resize: openTerminalSchema }),
]);

const tag = 'origin-shell';
export async function hostedTerminals(name: string) {
  const { sandbox } = await daytonaToolbox(name);
  const { items } = await sandbox.pty.list();
  return items
    .filter(p => p.tag === tag && p.state !== 'terminal')
    .map(p => ({ id: p.id, createdAt: Date.parse(p.createdAt) }));
}

export async function createHostedTerminal(
  name: string,
  terminal: TerminalOptions,
) {
  if ((await hostedTerminals(name)).length >= 8) {
    throw new HttpError(409, 'A session can have at most 8 open terminals.');
  }
  const { sandbox } = await daytonaToolbox(name);
  const shell = await sandbox.pty.start('bash -i', {
    tag,
    terminal,
    cwd: WORKSPACE,
    env: { GIT_TERMINAL_PROMPT: '0', COREPACK_ENABLE_DOWNLOAD_PROMPT: '0' },
  });
  return { id: shell.id };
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
    if (info.id !== id || info.tag !== tag || info.state === 'terminal') {
      throw new HttpError(404, 'Terminal not found');
    }
    if (request.method === 'GET') {
      const url = await signedTerminalUrl(sandbox.id, id);
      return Response.json(
        { url },
        { headers: { 'Cache-Control': 'private, no-store' } },
      );
    }
    if (request.method === 'DELETE') {
      await shell.kill();
    } else {
      const { resize } = await parseJson(
        request,
        z.strictObject({ resize: openTerminalSchema }),
      );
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
