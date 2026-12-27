import { NextRequest } from "next/server";
import { createResumableStreamContext } from "resumable-stream";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { GET as list, POST as create } from "@/app/api/projects/route";
import { POST as stop } from "@/app/api/projects/[id]/chat/stop/route";
import { PUT as save } from "@/app/api/projects/[id]/files/route";
import { DELETE as remove } from "@/app/api/projects/[id]/route";
import { FileConflict } from "@/lib/sessions/container";
import { activeChatRun, registerChatRun } from "./runs.server";
import { recoverSubagents } from "./subagents.server";
import { retryWorkspaceCleanup } from "./workspace-owner.server";

const mocks = vi.hoisted(() => ({
  updateRuns: vi.fn(),
  lock: vi.fn(),
  count: vi.fn(),
  active: vi.fn(),
  updateThread: vi.fn(),
  removeProject: vi.fn(),
  removeMachine: vi.fn(),
  deleteObjects: vi.fn(),
  write: vi.fn(),
  listProjects: vi.fn(),
  findThreads: vi.fn(),
  findThread: vi.fn(),
  claimThread: vi.fn(),
  updateThreads: vi.fn(),
  createRun: vi.fn(),
  saveMessage: vi.fn(),
  runAgent: vi.fn(),
  chatStreams: vi.fn(),
  assets: vi.fn(),
  cleanup: { create: vi.fn(), deleteMany: vi.fn(), findMany: vi.fn(), updateMany: vi.fn() },
}));
vi.mock("server-only", () => ({}));
vi.mock("@/lib/auth", () => ({ auth: { api: { getSession: async () => ({ user: { id: "user" } }) } } }));
vi.mock("@/lib/prisma", () => {
  const db = {
    $queryRaw: mocks.lock,
    $transaction: (run: (tx: unknown) => unknown) => run(db),
    project: {
      findFirst: async () => ({ id: "project", machineState: "RUNNING" }),
      findMany: mocks.listProjects,
      findUnique: async () => null,
      findUniqueOrThrow: async () => ({ userId: "user", compactAt: null, user: { compactAt: null } }),
      count: async () => 0,
      delete: mocks.removeProject,
    },
    thread: {
      upsert: async () => ({ id: "main", kind: "MAIN", projectId: "project" }),
      findMany: mocks.findThreads,
      findUnique: mocks.findThread,
      findFirst: mocks.claimThread,
      updateMany: mocks.updateThreads,
      update: mocks.updateThread,
    },
    asset: { findMany: mocks.assets },
    workspaceCleanup: mocks.cleanup,
    chatRun: {
      updateManyAndReturn: mocks.updateRuns,
      count: mocks.count,
      findFirst: mocks.active,
      create: mocks.createRun,
      updateMany: async () => ({ count: 1 }),
      update: vi.fn(),
    },
    contextCheckpoint: { findUnique: async () => null },
    chatMessage: {
      create: mocks.saveMessage,
      findFirst: async () => ({ id: "report" }),
      findMany: async () => mocks.saveMessage.mock.calls.map(([{ data }]) => data),
    },
  };
  return { default: db };
});
vi.mock("@/lib/sessions/machine.server", () => ({
  removeMachine: mocks.removeMachine,
  backupWorkspace: vi.fn(),
  writeMachineFile: mocks.write,
  WORKSPACE: "/workspace",
  ensureMachine: vi.fn(),
  touchMachine: vi.fn(),
}));
vi.mock("@/lib/sessions/agent-environment.server", () => ({
  sessionEnvironment: () => ({ workspace: "/workspace" }),
}));
vi.mock("@/lib/sessions/session-context.server", () => ({ buildSessionContext: vi.fn() }));
vi.mock("@/lib/sessions/limits.server", () => ({ checkFrequency: vi.fn() }));
vi.mock("@/lib/sessions/usage.server", () => ({
  usageLimitReached: async () => null,
  recordUsage: async () => {},
}));
vi.mock("@/ai/agent", () => ({ runAgent: mocks.runAgent, emptyScorecard: () => ({}) }));
vi.mock("@/ai/trace-logger", () => ({
  TraceLogger: class {
    write() {}
    flush() {}
  },
}));
vi.mock("@/lib/storage", () => ({ deleteStoredObjects: mocks.deleteObjects, UPLOAD_RECHECK_MS: 360_000 }));
vi.mock("./streams.server", () => ({ chatStreams: mocks.chatStreams }));

const params = Promise.resolve({ id: "project" });
const id = "af765191-6b3a-4d1b-880b-93eb75837a19";
const request = (method: string, body?: unknown) =>
  new NextRequest("https://example.test/api/projects/project", { method, body: JSON.stringify(body) });

beforeEach(() => {
  mocks.lock.mockResolvedValue([{ id: "project" }]);
  mocks.updateThread.mockResolvedValue({ id: "main", kind: "MAIN" });
  mocks.findThreads.mockResolvedValue([]);
  mocks.assets.mockResolvedValue([{ objectKey: "project/image.jpg", createdAt: new Date(0) }]);
});
afterEach(() => {
  vi.resetAllMocks();
  vi.restoreAllMocks();
});

it.each([
  { cpus: 5, memoryGb: 4 },
  { cpus: 2, memoryGb: 5 },
])("rejects oversized session requests %o", async (size) => {
  const response = await create(request("POST", { machine: { system: "ubuntu-24.04", ...size } }), {});
  expect(response.status).toBe(400);
});

it("searches the user's sessions by title or ID and distinguishes queued main threads from running ones", async () => {
  mocks.listProjects.mockResolvedValue([
    {
      id: "project",
      createdAt: new Date(),
      updatedAt: new Date(),
      _count: { threads: 0 },
      pullRequests: [],
      machineSystem: "ubuntu-24.04",
      cpus: 8,
      memoryGb: 16,
      threads: [{ status: "QUEUED", runs: [] }],
    },
  ]);
  const response = await list(
    new NextRequest("https://example.test/api/projects?query=proj&view=active"),
    {},
  );
  expect(mocks.listProjects.mock.calls[0][0].where).toEqual({
    userId: "user",
    OR: [
      { title: { contains: "proj", mode: "insensitive" } },
      { id: { contains: "proj", mode: "insensitive" } },
    ],
  });
  expect(await response.json()).toMatchObject({
    sessions: [{ id: "project", status: "queued", machine: { cpus: 4, memoryGb: 4 } }],
  });
});

it("keeps a report queued through Redis failures and executes it only once when recovery races", async () => {
  const error = vi.spyOn(console, "error").mockImplementation(() => {});
  const main = { id: "main", projectId: "project", kind: "MAIN", status: "IDLE", depth: 0 };
  const queued = { ...main, status: "QUEUED" };
  const child = { id: "child", kind: "WORKER", path: "1", report: "Ready to review", status: "DONE" };
  mocks.findThreads.mockResolvedValueOnce([main]).mockResolvedValueOnce([child]).mockResolvedValueOnce([]);
  mocks.findThread.mockResolvedValueOnce(main);
  mocks.claimThread.mockResolvedValue({ id: "main" });
  mocks.updateThreads.mockResolvedValue({ count: 1 });
  const subscribe = vi
    .fn()
    .mockRejectedValueOnce(new Error("Redis subscribe failed"))
    .mockResolvedValue(undefined);
  const unsubscribe = vi.fn().mockResolvedValue(undefined);
  const context = createResumableStreamContext({
    waitUntil: null,
    publisher: {
      connect: vi.fn(),
      get: vi.fn(),
      incr: vi.fn(),
      set: vi.fn().mockResolvedValue("OK"),
      publish: vi.fn(),
    },
    subscriber: { connect: vi.fn(), subscribe, unsubscribe },
  });
  mocks.chatStreams.mockRejectedValueOnce(new Error("Redis offline")).mockResolvedValue({ context });

  await recoverSubagents("project");
  await vi.waitFor(() => expect(mocks.chatStreams).toHaveBeenCalledTimes(1));
  expect(mocks.updateThread).toHaveBeenCalledExactlyOnceWith({
    where: { id: "main" },
    data: { status: "QUEUED" },
  });
  expect(activeChatRun("main")).toBeUndefined();
  mocks.findThreads.mockResolvedValue([queued]);
  await recoverSubagents("project");
  await vi.waitFor(() => expect(subscribe).toHaveBeenCalledTimes(1));
  expect(mocks.updateThreads).toHaveBeenCalledTimes(1);
  expect(mocks.createRun).not.toHaveBeenCalled();
  expect(mocks.runAgent).not.toHaveBeenCalled();
  expect(activeChatRun("main")).toBeUndefined();

  mocks.createRun.mockImplementation(async ({ data }) => ({ id: data.id, createdAt: new Date() }));
  mocks.runAgent.mockResolvedValue({ text: "Reviewed", finishReason: "stop", responseMessages: [] });
  await Promise.all([recoverSubagents("project"), recoverSubagents("project")]);
  await vi.waitFor(() => expect(unsubscribe).toHaveBeenCalledTimes(1));
  expect(mocks.saveMessage.mock.calls.map(([{ data }]) => data.role)).toEqual(["REPORT", "ASSISTANT"]);
  expect(mocks.createRun).toHaveBeenCalledTimes(1);
  expect(subscribe.mock.calls[1][0]).toContain(mocks.createRun.mock.calls[0][0].data.id);
  expect(mocks.runAgent).toHaveBeenCalledTimes(1);
  expect(JSON.stringify(mocks.runAgent.mock.calls[0][0].messages)).toContain(child.report);
  // A second process may already have read the old queue entry before the first run committed.
  mocks.claimThread.mockResolvedValueOnce(null);
  await recoverSubagents("project");
  await vi.waitFor(() => expect(unsubscribe).toHaveBeenCalledTimes(2));
  expect(mocks.createRun).toHaveBeenCalledTimes(1);
  expect(mocks.runAgent).toHaveBeenCalledTimes(1);
  expect(error).toHaveBeenCalledTimes(2);
  expect(activeChatRun("main")).toBeUndefined();
});

it("returns 409 for a late stop without touching a newer run or its children", async () => {
  const active = registerChatRun("main")!;
  active.run.id = "new";
  try {
    mocks.updateRuns.mockResolvedValue([]);
    mocks.count.mockResolvedValue(1);
    const response = await stop(request("POST", { runId: id }), { params });
    expect(response.status).toBe(409);
    expect(mocks.updateRuns).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        where: expect.objectContaining({
          threadId: "main",
          id,
          status: "RUNNING",
          leaseExpiresAt: expect.anything(),
        }),
      }),
    );
    expect(mocks.updateThread).not.toHaveBeenCalled();
    expect(active.run.controller.signal.aborted).toBe(false);
  } finally {
    active.unregister();
  }
});

it("aborts only the controller that owns the stopped database run", async () => {
  const active = registerChatRun("main")!;
  active.run.id = id;
  try {
    mocks.updateRuns.mockResolvedValueOnce([{ id, threadId: "main" }]).mockResolvedValueOnce([]);
    expect((await stop(request("POST", { runId: id }), { params })).status).toBe(204);
    expect(active.run.controller.signal.aborted).toBe(true);
  } finally {
    active.unregister();
  }
});

it("requires a revision on browser saves and reports stale writes as conflicts", async () => {
  const file = { path: "app.ts", content: "edited" };
  expect((await save(request("PUT", file), { params })).status).toBe(400);
  expect(mocks.write).not.toHaveBeenCalled();
  mocks.write.mockRejectedValueOnce(new FileConflict("changed"));
  const revision = "f".repeat(64);
  expect((await save(request("PUT", { ...file, revision }), { params })).status).toBe(409);
  expect(mocks.write).toHaveBeenCalledWith(
    "project",
    "/workspace/app.ts",
    "edited",
    expect.anything(),
    revision,
  );
});

it("holds the project lock when checking whether deletion is safe", async () => {
  mocks.active.mockResolvedValue({ id });
  expect((await remove(request("DELETE"), { params })).status).toBe(409);
  expect(mocks.lock).toHaveBeenCalledBefore(mocks.active);
  expect(mocks.removeProject).not.toHaveBeenCalled();
  expect(mocks.removeMachine).not.toHaveBeenCalled();
});

it("rechecks recent uploads after a successful deletion in case a signed PUT arrives late", async () => {
  mocks.assets.mockResolvedValue([{ objectKey: "project/image.jpg", createdAt: new Date() }]);
  const response = await remove(request("DELETE"), { params });
  expect(response.status).toBe(204);
  expect(mocks.deleteObjects).toHaveBeenCalledWith(["project/image.jpg"]);
  expect(mocks.cleanup.create.mock.calls[0][0].data.retryAt.getTime()).toBeGreaterThan(Date.now() + 300_000);
  expect(mocks.cleanup.deleteMany).not.toHaveBeenCalled();
});

it("keeps a failed cleanup until one worker claims it and succeeds", async () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  mocks.deleteObjects.mockRejectedValueOnce(new Error("storage unavailable"));
  const response = await remove(request("DELETE"), { params });
  expect(response.status).toBe(202);
  expect(mocks.cleanup.create).toHaveBeenCalledBefore(mocks.removeProject);
  expect(mocks.cleanup.deleteMany).not.toHaveBeenCalled();
  const job = mocks.cleanup.create.mock.calls[0][0].data;
  mocks.cleanup.findMany.mockResolvedValue([job]);
  mocks.cleanup.updateMany.mockResolvedValueOnce({ count: 1 }).mockResolvedValueOnce({ count: 0 });
  await Promise.all([retryWorkspaceCleanup(), retryWorkspaceCleanup()]);
  expect(mocks.deleteObjects).toHaveBeenCalledTimes(2);
  expect(mocks.deleteObjects).toHaveBeenLastCalledWith(["project/image.jpg"]);
  expect(mocks.cleanup.deleteMany).toHaveBeenCalledExactlyOnceWith({ where: { projectId: "project" } });
});
