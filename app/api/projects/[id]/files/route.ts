import { z } from "zod";

import { HttpError, parseJson, parseSearchParams, route } from "@/lib/http.server";
import { FileConflict } from "@/lib/sessions/container";
import { requireProject } from "@/lib/projects/access.server";
import {
  listMachineFiles,
  machineGitStatus,
  readMachineFile,
  readMachineFileBytes,
  searchMachineFiles,
  writeMachineFile,
  WORKSPACE,
} from "@/lib/sessions/machine.server";
import { errorMessage } from "@/lib/utils";

const querySchema = z.strictObject({
  path: z.string().max(1_000).optional(),
  raw: z.literal("1").optional(),
  q: z.string().max(200).optional(),
});

const saveSchema = z.strictObject({
  path: z.string().min(1).max(1_000),
  revision: z.string().regex(/^[0-9a-f]{64}$/),
  content: z.string().max(5 * 1024 * 1024),
});

const IMAGE_TYPES: Record<string, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  svg: "image/svg+xml",
  avif: "image/avif",
  ico: "image/x-icon",
  bmp: "image/bmp",
};

/** A /workspace-relative path, refusing anything that climbs out of /workspace. */
function workspacePath(path: string) {
  const clean = path.replace(/^\/workspace\/?/, "").replace(/^\/+/, "");
  if (!clean || clean.split("/").includes("..")) throw new HttpError(400, "Invalid file path");
  return `${WORKSPACE}/${clean}`;
}

async function requireRunningMachine(request: Request, id: string) {
  const project = await requireProject(request, id);
  return { project, running: project.machineState === "RUNNING" };
}

/**
 * The machine's /workspace: the tree with git status (no params), one file's text (`path`), its bytes
 * for previews (`path` + `raw=1`), or a text search (`q`). Reads only a running machine; it never boots one.
 */
export const GET = route(async (request, { params }: RouteContext<"/api/projects/[id]/files">) => {
  const query = parseSearchParams(request, querySchema, "Invalid file request");
  const { project, running } = await requireRunningMachine(request, (await params).id);
  const noStore = { "Cache-Control": "private, no-store" };

  if (!running) {
    if (query.path || query.q) throw new HttpError(409, "The machine is asleep. Wake it to browse files.");
    return Response.json({ available: false, files: [], status: {} });
  }
  if (query.q !== undefined) {
    if (!query.q.trim()) return Response.json({ matches: [], truncated: false });
    return Response.json(await searchMachineFiles(project.id, query.q, request.signal), { headers: noStore });
  }
  if (query.path) {
    const path = workspacePath(query.path);
    try {
      if (query.raw) {
        const extension = path.split(".").pop()?.toLowerCase() ?? "";
        const bytes = await readMachineFileBytes(project.id, path, request.signal);
        return new Response(new Uint8Array(bytes), {
          headers: {
            ...noStore,
            "Content-Type": IMAGE_TYPES[extension] ?? "application/octet-stream",
            // Served from the app's origin, so never let a file run as a page.
            "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; sandbox",
            "X-Content-Type-Options": "nosniff",
          },
        });
      }
      const file = await readMachineFile(project.id, path, request.signal);
      return Response.json(
        { path: query.path, content: file.content, revision: file.revision },
        { headers: noStore },
      );
    } catch (error) {
      throw new HttpError(422, errorMessage(error, "Could not read the file"));
    }
  }
  const [files, status] = await Promise.all([
    listMachineFiles(project.id, request.signal),
    machineGitStatus(project.id, request.signal),
  ]);
  return Response.json({ available: true, files, status }, { headers: noStore });
});

/** Saves a file edited in the browser. */
export const PUT = route(async (request, { params }: RouteContext<"/api/projects/[id]/files">) => {
  const { project, running } = await requireRunningMachine(request, (await params).id);
  if (!running) throw new HttpError(409, "The machine is asleep. Wake it to save.");
  const { path, content, revision } = await parseJson(request, saveSchema);
  try {
    const saved = await writeMachineFile(project.id, workspacePath(path), content, request.signal, revision);
    return Response.json({ revision: saved.revision });
  } catch (error) {
    if (error instanceof FileConflict) throw new HttpError(409, error.message);
    throw error;
  }
});
