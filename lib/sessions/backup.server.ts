import "server-only";

import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import prisma from "@/lib/prisma";
import { deleteStoredObjects, getAssetObjectBytes, listStoredObjects, putAssetObject } from "@/lib/storage";
import { shellQuote, type Container } from "./container";
import { daytonaToolbox } from "./daytona";
import { workspaceRequest } from "./controller";
import { repositoryUrl } from "./git.server";

const prefix = (projectId: string) => `workspace-backups/${projectId}/`;
const backupKey = (projectId: string, at: Date) => prefix(projectId) + at.getTime() + ".zip";

export async function deleteBackups(projectId: string, before?: Date) {
  const keys = await listStoredObjects(prefix(projectId));
  await deleteStoredObjects(keys.filter((key) => !before || key < backupKey(projectId, before)));
}

const maxSize = 64 * 1024 * 1024;
export class BackupTooLarge extends Error {}

function verifyArchive(bytes: Uint8Array) {
  const archive = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  // The final 64 bytes are a hex SHA-256 in the ZIP end record’s comment.
  const digest = createHash("sha256").update(archive.subarray(0, -64)).digest("hex");
  if (
    archive.length < 86 ||
    archive.readUInt32LE(archive.length - 86) !== 0x06054b50 ||
    archive.toString("utf8", archive.length - 64) !== digest
  ) {
    throw new Error("Incomplete workspace backup.");
  }
  return digest;
}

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
    select: { machineState: true, repository: true, restorePending: true, sandboxId: true, backupAt: true },
  });
  if (project?.machineState !== "RUNNING" || project.restorePending) {
    return;
  }
  const backupAt = new Date(Math.max(Date.now(), (project.backupAt?.getTime() ?? 0) + 1));
  const response = await workspaceRequest(
    machine.name,
    "bundle",
    {
      command: `cd ${shellQuote(machine.workspace)} && ${command("save", project.repository)} || { [ "$?" = 42 ] && printf too-large; }`,
    },
    signal,
  );
  if (!response.ok || !response.body) {
    throw new Error("Workspace backup unavailable.");
  }
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of response.body) {
    size += chunk.length;
    if (size > maxSize) {
      throw new BackupTooLarge();
    }
    chunks.push(Buffer.from(chunk));
  }
  const archive = Buffer.concat(chunks);
  if (archive.equals(Buffer.from("too-large"))) {
    throw new BackupTooLarge();
  }
  const digest = verifyArchive(archive);
  const key = backupKey(projectId, backupAt);
  await putAssetObject(key, "application/zip", archive, signal);
  if (verifyArchive(await getAssetObjectBytes(key, signal)) !== digest) {
    throw new Error("Stored workspace backup did not match.");
  }
  // The database pointer changes only after the new object survives a round trip.
  // A timeout can leave an unreferenced object, so sweep older versions on success.
  const saved = await prisma.project.updateMany({
    where: {
      id: projectId,
      sandboxId: project.sandboxId,
      backupAt: project.backupAt,
      restorePending: false,
      machineState: "RUNNING",
    },
    data: { backupAt, backupFailed: false, machineError: null },
  });
  if (saved.count) {
    await deleteBackups(projectId, backupAt).catch((error) =>
      console.error("Backup cleanup failed", projectId, error),
    );
  }
}

export async function restoreBackup(
  projectId: string,
  backupAt: Date,
  machine: Container,
  repository: string | null,
  signal: AbortSignal,
) {
  const bytes = await getAssetObjectBytes(backupKey(projectId, backupAt), signal);
  if (bytes.byteLength > maxSize) {
    throw new BackupTooLarge();
  }
  verifyArchive(bytes);
  const toolbox = await daytonaToolbox(machine.name);
  const file = "/tmp/" + crypto.randomUUID() + ".zip";
  try {
    await toolbox.upload(file, bytes, signal);
    const restore = `cd ${shellQuote(machine.workspace)} && ${command("restore", repository)} ${shellQuote(file)}`;
    if ((await toolbox.execute(restore, 180, signal)) !== 0) {
      throw new Error(
        "Could not verify the restored workspace. Your backup is still saved. Retry from the workspace panel.",
      );
    }
  } finally {
    await toolbox.remove(file).catch(() => undefined);
  }
}
