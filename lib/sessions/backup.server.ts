import "server-only";

import { readFileSync } from "node:fs";
import { join } from "node:path";
import prisma from "@/lib/prisma";
import { getAssetObjectBytes, putAssetObject } from "@/lib/storage";
import { exec, shellQuote, type Container } from "./container";
import { workspaceRequest } from "./controller";
import { repositoryUrl } from "./git.server";

export const backupKey = (projectId: string) => `workspace-backups/${projectId}.zip`;

function command(action: "save" | "restore", repository: string | null) {
  const source = readFileSync(join(process.cwd(), "lib/sessions/workspace/backup.py"), "utf8");
  return [
    "python3",
    "-I",
    "-c",
    source,
    action,
    repository?.split("/")[1] ?? "",
    repository ? repositoryUrl(repository) : "",
  ]
    .map(shellQuote)
    .join(" ");
}

// Keep the old object until a complete replacement is ready. Never unpack
// sandbox-controlled files or run their Git commands on the application host.
export async function saveBackup(projectId: string, machine: Container, signal: AbortSignal) {
  const project = await prisma.project.findUnique({
    where: { id: projectId },
    select: { machineState: true, repository: true, restorePending: true },
  });
  if (project?.machineState !== "RUNNING" || project.restorePending) return;
  const response = await workspaceRequest(
    machine.name,
    "bundle",
    {
      command: "cd /workspace && " + command("save", project.repository),
    },
    signal,
  );
  if (!response.ok || !response.body) throw new Error("Workspace backup unavailable.");
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of response.body) {
    size += chunk.length;
    if (size > 64 * 1024 * 1024) throw new Error("Workspace backup exceeds 64 MiB.");
    chunks.push(Buffer.from(chunk));
  }
  const archive = Buffer.concat(chunks);
  if (size < 22 || archive.readUInt32LE(size - 22) !== 0x06054b50)
    throw new Error("Incomplete workspace backup.");
  await putAssetObject(backupKey(projectId), "application/zip", archive, signal);
  await prisma.project.updateMany({
    where: { id: projectId },
    data: { backupAt: new Date(), backupFailed: false },
  });
}

export async function restoreBackup(
  projectId: string,
  machine: Container,
  repository: string | null,
  signal: AbortSignal,
) {
  const bytes = await getAssetObjectBytes(backupKey(projectId), signal);
  const file = "/tmp/" + crypto.randomUUID() + ".zip";
  const chunk = 1024 * 1024;
  try {
    // Use the authenticated controller. No storage credentials or download URLs enter the sandbox.
    for (let offset = 0; offset < bytes.length; offset += chunk) {
      const result = await exec(machine, "umask 077; cat >> " + file, {
        stdin: Buffer.from(bytes.subarray(offset, offset + chunk)),
        signal,
        timeoutMs: 15_000,
      });
      if (result.exitCode) throw new Error("Could not transfer workspace backup.");
    }
    const result = await exec(machine, command("restore", repository) + " < " + file, {
      signal,
      timeoutMs: 180_000,
    });
    if (result.exitCode)
      throw new Error("Restore failed. Check repository access and try again. Your backup is still saved.");
  } finally {
    await exec(machine, "unlink " + file, { timeoutMs: 5_000 }).catch(() => undefined);
  }
}
