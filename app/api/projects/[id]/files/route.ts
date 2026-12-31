import { after } from 'next/server';
import { z } from 'zod';

import { imageMediaType } from '@/lib/assets';
import {
  HttpError,
  parseJson,
  parseSearchParams,
  route,
} from '@/lib/http.server';
import { machineGitStatus } from '@/lib/sessions/changes.server';
import {
  FileConflict,
  MAX_READ_BYTES,
  readFile,
  readFileBytes,
} from '@/lib/sessions/container';
import { requireProject } from '@/lib/projects/access.server';
import {
  backupWorkspace,
  listMachineFiles,
  runningMachine,
  searchMachineFiles,
  writeMachineFile,
  WORKSPACE,
} from '@/lib/sessions/machine.server';
import { errorMessage } from '@/lib/utils';

const filePath = z
  .string()
  .min(1)
  .max(1_000)
  .refine(
    path =>
      !path.includes('\0') &&
      !path.startsWith('/') &&
      !path.split('/').includes('..'),
  );
const querySchema = z.union([
  z.strictObject({}),
  z.strictObject({ path: filePath, raw: z.literal('1').optional() }),
  z.strictObject({
    q: z
      .string()
      .max(200)
      .refine(q => Boolean(q.trim()) && !q.includes('\0')),
  }),
]);

const saveSchema = z.strictObject({
  path: filePath,
  revision: z.string().regex(/^[0-9a-f]{64}$/),
  content: z
    .string()
    .refine(value => Buffer.byteLength(value) <= MAX_READ_BYTES),
});

/**
 * The machine's /workspace: the tree with git status (no params), one file's text (`path`), its bytes
 * for previews (`path` + `raw=1`), or a text search (`q`). Reads only a running machine; it never boots one.
 */
export const GET = route(
  async (request, { params }: RouteContext<'/api/projects/[id]/files'>) => {
    const query = parseSearchParams(
      request,
      querySchema,
      'Invalid file request',
    );
    const project = await requireProject(request, (await params).id);
    const noStore = { 'Cache-Control': 'private, no-store' };

    const machine =
      project.machineState === 'RUNNING'
        ? await runningMachine(project.id)
        : null;
    if (!machine) {
      if ('path' in query || 'q' in query) {
        throw new HttpError(
          409,
          'The machine is asleep. Wake it to browse files.',
        );
      }
      return Response.json({ available: false, files: [], status: {} });
    }
    if ('q' in query) {
      return Response.json(
        await searchMachineFiles(machine, query.q, request.signal),
        { headers: noStore },
      );
    }
    if ('path' in query) {
      const path = query.path;
      try {
        if (query.raw) {
          const bytes = await readFileBytes(
            machine,
            path,
            15 * 1024 * 1024,
            request.signal,
          );
          return new Response(new Uint8Array(bytes), {
            headers: {
              ...noStore,
              'Content-Type':
                imageMediaType(path) ?? 'application/octet-stream',
              // Served from the app's origin, so never let a file run as a page.
              'Content-Security-Policy':
                "default-src 'none'; style-src 'unsafe-inline'; sandbox",
              'X-Content-Type-Options': 'nosniff',
            },
          });
        }
        const file = await readFile(machine, path, request.signal);
        return Response.json(
          { path: query.path, content: file.content, revision: file.revision },
          { headers: noStore },
        );
      } catch (error) {
        throw new HttpError(
          422,
          errorMessage(error, 'Could not read the file'),
        );
      }
    }
    const [files, status] = await Promise.all([
      listMachineFiles(machine, request.signal),
      machineGitStatus(machine, request.signal),
    ]);
    return Response.json(
      { available: true, files, status },
      { headers: noStore },
    );
  },
);

export const PUT = route(
  async (request, { params }: RouteContext<'/api/projects/[id]/files'>) => {
    const project = await requireProject(request, (await params).id);
    if (project.machineState !== 'RUNNING') {
      throw new HttpError(409, 'The machine is asleep. Wake it to save.');
    }
    const { path, content, revision } = await parseJson(request, saveSchema);
    try {
      const saved = await writeMachineFile(
        project.id,
        WORKSPACE + '/' + path,
        content,
        request.signal,
        revision,
      );
      after(() => backupWorkspace(project.id));
      return Response.json({ revision: saved.revision });
    } catch (error) {
      if (error instanceof FileConflict) {
        throw new HttpError(409, error.message);
      }
      throw error;
    }
  },
);
