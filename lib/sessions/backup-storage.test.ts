import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { getAssetObjectBytes } from "@/lib/storage";
import { saveBackup } from "./backup.server";

const store = vi.hoisted(() => new Map<string, Uint8Array>());
const project = vi.hoisted(() => ({
  machineState: "RUNNING",
  repository: null,
  backupAt: new Date(1700000000000),
  sandboxId: "sandbox",
  restorePending: false,
}));
const publish = vi.hoisted(() =>
  vi.fn(async ({ data }: { data: { backupAt: Date } }) => {
    project.backupAt = data.backupAt;
    return { count: 1 };
  }),
);
vi.mock("server-only", () => ({}));
vi.mock("@/lib/prisma", () => ({
  default: { project: { findUnique: async () => ({ ...project }), updateMany: publish } },
}));
vi.mock("./controller", () => ({
  workspaceRequest: async (_name: string, _route: string, { command }: { command: string }) =>
    new Response(execFileSync("bash", ["-c", command])),
}));
vi.mock("@/lib/storage", () => ({
  getAssetObjectBytes: vi.fn(async (key: string) => store.get(key)),
  putAssetObject: async (key: string, _mime: string, bytes: Uint8Array) => store.set(key, bytes),
  listStoredObjects: async (prefix: string) => [...store.keys()].filter((key) => key.startsWith(prefix)),
  deleteStoredObjects: async (keys: string[]) => keys.forEach((key) => store.delete(key)),
}));

it("retains the last snapshot across a corrupt upload and a failed database write, then cleans up on retry", async () => {
  const workspace = mkdtempSync(join(tmpdir(), "origin-storage-"));
  const save = () => saveBackup("session", { name: "machine", workspace }, AbortSignal.timeout(5000));
  const previous = project.backupAt;
  const key = "workspace-backups/session/" + previous.getTime() + ".zip";
  const original = Buffer.from("previous");
  store.set(key, original);
  try {
    writeFileSync(join(workspace, "app.ts"), "new work");
    vi.mocked(getAssetObjectBytes).mockResolvedValueOnce(Buffer.from("truncated"));
    await expect(save()).rejects.toThrow("Incomplete workspace backup");
    expect(project.backupAt).toEqual(previous);
    expect(store.get(key)).toEqual(original);
    publish.mockRejectedValueOnce(new Error("database unavailable"));
    await expect(save()).rejects.toThrow("database unavailable");
    expect(project.backupAt).toEqual(previous);
    expect(store.get(key)).toEqual(original);
    await save();
    expect(project.backupAt.getTime()).toBeGreaterThan(previous.getTime());
    expect([...store.keys()]).toEqual(["workspace-backups/session/" + project.backupAt.getTime() + ".zip"]);
  } finally {
    rmSync(workspace, { recursive: true, force: true });
  }
});
