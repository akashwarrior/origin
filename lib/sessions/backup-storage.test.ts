import { randomBytes } from "node:crypto";
import { execFileSync } from "node:child_process";
import { readFileSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { getAssetObjectBytes } from "@/lib/storage";
import { forgetToolbox } from "./daytona";
import { restoreBackup, saveBackup } from "./backup.server";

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
    new Response(execFileSync("bash", ["-c", command], { maxBuffer: 4 * 1024 * 1024 })),
}));
vi.mock("@/lib/storage", () => ({
  getAssetObjectBytes: vi.fn(async (key: string) => store.get(key)),
  putAssetObject: async (key: string, _mime: string, bytes: Uint8Array) => store.set(key, bytes),
  listStoredObjects: async (prefix: string) => [...store.keys()].filter((key) => key.startsWith(prefix)),
  deleteStoredObjects: async (keys: string[]) => keys.forEach((key) => store.delete(key)),
}));

afterEach(() => {
  store.clear();
});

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

it("restores a multi-megabyte archive in one upload and cleans up when verification fails", async () => {
  const workspace = mkdtempSync(join(tmpdir(), "origin-restore-"));
  const source = mkdtempSync(join(tmpdir(), "origin-source-"));
  const signal = AbortSignal.timeout(10000);
  const name = "restore-test";
  const bytes = randomBytes(2 * 1024 * 1024);
  const uploads: string[] = [];
  const removed: string[] = [];
  vi.stubEnv("DAYTONA_API_KEY", "test-key");
  vi.stubGlobal("fetch", async (input: string, options: RequestInit) => {
    const url = new URL(input);
    if (url.pathname === "/api/sandbox/" + name) {
      return Response.json({
        id: "box",
        name,
        labels: { origin: name },
        public: false,
        organizationId: "org",
        state: "started",
        toolboxProxyUrl: "https://proxy.app.daytona.io/toolbox",
      });
    }
    const file = url.searchParams.get("path")!;
    if (url.pathname === "/toolbox/box/files/upload-v2") {
      const blob = (options.body as FormData).get("file") as Blob;
      uploads.push(file);
      writeFileSync(file, Buffer.from(await blob.arrayBuffer()), { flag: "wx" });
    } else if (url.pathname === "/toolbox/box/process/execute") {
      if (uploads.length > 1) {
        return Response.json({ exitCode: 1 });
      }
      execFileSync("bash", ["-c", JSON.parse(String(options.body)).command]);
      return Response.json({ exitCode: 0 });
    } else if (url.pathname === "/toolbox/box/files" && options.method === "DELETE") {
      removed.push(file);
      rmSync(file);
    } else {
      throw new Error("Unexpected request");
    }
    return new Response(null, { status: 204 });
  });
  try {
    writeFileSync(join(source, "data"), bytes);
    await saveBackup("restore", { name, workspace: source }, signal);
    const restore = () => restoreBackup("restore", project.backupAt, { name, workspace }, null, signal);
    await restore();
    expect(readFileSync(join(workspace, "data")).equals(bytes)).toBe(true);
    expect(uploads).toHaveLength(1);
    await expect(restore()).rejects.toThrow("Could not verify");
    expect(removed).toEqual(uploads);
  } finally {
    forgetToolbox(name);
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    for (const file of uploads) {
      rmSync(file, { force: true });
    }
    for (const dir of [source, workspace]) {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});
