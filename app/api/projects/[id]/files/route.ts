import { after } from 'next/server';
import { z } from 'zod';

import { imageMediaType } from '@/lib/assets';
import {
  HttpError,
  parseJson,
  parseSearchParams,
  privateJson,
  route,
} from '@/lib/http.server';
import { projectRoute, requireProject } from '@/lib/projects/access.server';
import { machineGitStatus } from '@/lib/sessions/changes.server';
import {
  type Container,
  FileConflict,
  MAX_READ_BYTES,
  readFile,
  readFileBytes,
  writeFile,
} from '@/lib/sessions/container';
import {
  backupWorkspace,
  listMachineFiles,
  runningMachine,
  searchMachineFiles,
  ensureMachine,
} from '@/lib/sessions/machine.server';
import { errorMessage } from '@/lib/utils';

import { workspacePath } from '../workspace-path';

const filePath = workspacePath.max(1_000);
const MAX_PREVIEW_BYTES = 15 * 1024 * 1024;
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

async function fileResponse(
  machine: Container,
  path: string,
  raw: boolean,
  signal: AbortSignal,
) {
  try {
    if (!raw) {
      const { content, revision } = await readFile(machine, path, signal);
      return privateJson({ path, content, revision });
    }
    const bytes = await readFileBytes(machine, path, MAX_PREVIEW_BYTES, signal);
    return new Response(bytes, {
      headers: {
        'Cache-Control': 'private, no-store',
        'Content-Type': imageMediaType(path) ?? 'application/octet-stream',
        // Workspace files share the app's origin. Never let them execute as pages.
        'Content-Security-Policy':
          "default-src 'none'; style-src 'unsafe-inline'; sandbox",
        'X-Content-Type-Options': 'nosniff',
      },
    });
  } catch (error) {
    throw new HttpError(422, errorMessage(error, 'Could not read the file'));
  }
}

export const GET = route(
  async (request, { params }: RouteContext<'/api/projects/[id]/files'>) => {
    const query = parseSearchParams(
      request,
      querySchema,
      'Invalid file request',
    );
    const { project } = await requireProject(request, (await params).id);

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
      return privateJson({ available: false, files: [], status: {} });
    }
    if ('q' in query) {
      return privateJson(
        await searchMachineFiles(machine, query.q, request.signal),
      );
    }
    if ('path' in query) {
      return fileResponse(
        machine,
        query.path,
        query.raw === '1',
        request.signal,
      );
    }
    const [files, status] = await Promise.all([
      listMachineFiles(machine, request.signal),
      machineGitStatus(machine, request.signal),
    ]);
    return privateJson({ available: true, files, status });
  },
);

export const PUT = projectRoute(async (request, project) => {
  if (project.machineState !== 'RUNNING') {
    throw new HttpError(409, 'The machine is asleep. Wake it to save.');
  }
  const { path, content, revision } = await parseJson(request, saveSchema);
  try {
    const saved = await writeFile(
      await ensureMachine(project.id, request.signal),
      path,
      content,
      request.signal,
      revision,
    );
    after(() => backupWorkspace(project.id));
    return privateJson({ revision: saved.revision });
  } catch (error) {
    if (error instanceof FileConflict) {
      throw new HttpError(409, error.message);
    }
    throw error;
  }
});
