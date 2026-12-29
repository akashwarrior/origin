import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { Webhook } from "svix";
import type { NextRequest } from "next/server";

import { POST } from "@/app/daytona/webhook/route";
import { prepareRepositoryReader } from "@/lib/github/app.server";
import { HttpError } from "@/lib/http.server";
import { saveBackup } from "./backup.server";
import { reserveMachine } from "./limits.server";
import { backupWorkspace, ensureMachine, sleepMachine } from "./machine.server";
import { keepRunAwake, syncSandbox } from "./sandbox-sync.server";
import { checkUsageLimit } from "./usage.server";

const db = vi.hoisted(() => ({
  project: { findUnique: vi.fn(), findUniqueOrThrow: vi.fn(), updateMany: vi.fn() },
  daytonaSandbox: { findUnique: vi.fn() },
  invalidate: vi.fn(),
  acquire: vi.fn(),
}));
vi.mock("server-only", () => ({}));
vi.mock("@/lib/github/app.server", () => ({ prepareRepositoryReader: vi.fn() }));
vi.mock("./usage.server", () => ({ checkUsageLimit: vi.fn() }));
vi.mock("./limits.server", () => ({ reserveMachine: vi.fn() }));
vi.mock("@/lib/auth", () => ({ auth: {} }));
vi.mock("./backup.server", () => ({ saveBackup: vi.fn(), BackupTooLarge: class extends Error {} }));
vi.mock("@/lib/prisma", () => ({ default: db }));
vi.mock("./machine-runtime", async (original) => ({
  ...(await original<typeof import("./machine-runtime")>()),
  usesDaytona: true,
}));
vi.mock("@/lib/project-chat/streams.server", () => ({
  chatStreams: async () => ({
    redis: { get: async () => null, del: db.invalidate, set: db.acquire, eval: async () => 1 },
  }),
}));

const api = vi.fn<typeof fetch>();
const secret = "whsec_" + Buffer.from("test-only-webhook-signing-secret").toString("base64");
const project = {
  id: "project",
  sandboxId: "box",
  machineState: "RUNNING" as const,
  bootStartedAt: new Date(0),
  machineCheckedAt: null,
  restorePending: false,
};
const name = "agent-session-project";
function sandbox(state: string) {
  return Response.json({
    name,
    id: "box",
    organizationId: "org",
    public: false,
    labels: { origin: name },
    state,
    autoArchiveInterval: 60,
  });
}
function request(sign: boolean) {
  const body = JSON.stringify({
    event: "sandbox.state.updated",
    id: "box",
    organizationId: "org",
    newState: "started",
  });
  const now = new Date();
  const signature = new Webhook(secret).sign("delivery", now, body);
  return new Request("https://example.test/daytona/webhook", {
    method: "POST",
    body,
    headers: {
      "svix-id": "delivery",
      "svix-timestamp": String(Math.floor(+now / 1000)),
      "svix-signature": sign ? signature : "invalid",
    },
  }) as NextRequest;
}
beforeEach(() => {
  vi.stubGlobal("fetch", api);
  vi.stubEnv("DAYTONA_WEBHOOK_SECRET", secret);
  vi.stubEnv("DAYTONA_API_KEY", "test-key");
  db.daytonaSandbox.findUnique.mockResolvedValue({ userId: "owner" });
  db.project.findUnique.mockResolvedValue(project);
  db.project.findUniqueOrThrow.mockResolvedValue(project);
  db.acquire.mockResolvedValue("OK");
  db.project.updateMany.mockResolvedValue({ count: 1 });
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.resetAllMocks();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

it("checks repository access during the budget lookup without issuing credentials for a blocked wake", async () => {
  db.project.findUniqueOrThrow.mockResolvedValue({
    ...project,
    machineState: "SLEEPING",
    userId: "owner",
    repository: "acme/app",
  });
  api.mockResolvedValueOnce(sandbox("stopped"));
  const budget = Promise.withResolvers<void>();
  vi.mocked(checkUsageLimit).mockReturnValueOnce(budget.promise);
  const issueToken = vi.fn();
  vi.mocked(prepareRepositoryReader).mockImplementationOnce(async () => {
    budget.reject(new HttpError(429, "Monthly limit reached"));
    return issueToken;
  });
  await expect(ensureMachine(project.id)).rejects.toMatchObject({ status: 429 });
  expect(prepareRepositoryReader).toHaveBeenCalledWith("owner", "acme/app");
  expect(checkUsageLimit).toHaveBeenCalledWith("owner");
  expect(issueToken).not.toHaveBeenCalled();
  expect(reserveMachine).not.toHaveBeenCalled();
  expect(api).toHaveBeenCalledTimes(1);
});

it("rejects forged deliveries and ignores sandboxes outside the account mapping", async () => {
  expect((await POST(request(false), {})).status).toBe(401);
  expect(db.daytonaSandbox.findUnique).not.toHaveBeenCalled();
  db.daytonaSandbox.findUnique.mockResolvedValueOnce(null);
  expect((await POST(request(true), {})).status).toBe(204);
  expect(api).not.toHaveBeenCalled();
});

it("rechecks Daytona when a late started event arrives and invalidates cached readiness", async () => {
  api.mockResolvedValueOnce(sandbox("archived"));
  expect((await POST(request(true), {})).status).toBe(204);
  expect(db.project.updateMany).toHaveBeenCalledWith({
    where: project,
    data: expect.objectContaining({ machineState: "ARCHIVED" }),
  });
  expect(db.invalidate).toHaveBeenCalledOnce();
});

it("distinguishes a missing workspace from a failed provider request or a stale check", async () => {
  api
    .mockResolvedValueOnce(new Response(null, { status: 503 }))
    .mockResolvedValueOnce(new Response(null, { status: 404 }))
    .mockResolvedValueOnce(sandbox("stopped"));
  await expect(syncSandbox(project)).rejects.toThrow();
  expect(db.project.updateMany).not.toHaveBeenCalled();
  await expect(syncSandbox(project)).resolves.toBe("MISSING");
  db.project.updateMany.mockResolvedValueOnce({ count: 0 });
  expect(await syncSandbox(project)).toBeUndefined();
  expect(db.invalidate).toHaveBeenCalledTimes(1);
});

it("never exposes an interrupted restore as a running workspace", async () => {
  api.mockResolvedValueOnce(sandbox("started"));
  expect(await syncSandbox({ ...project, restorePending: true })).toBe("MISSING");
});

it("keeps a background worker alive without browser activity and stops pinging at handoff", async () => {
  vi.useFakeTimers();
  api.mockImplementation(async () => new Response(null, { status: 204 }));
  const stop = keepRunAwake("project", new AbortController().signal);
  await vi.advanceTimersByTimeAsync(120_000);
  expect(api.mock.calls.length).toBeGreaterThanOrEqual(3);
  expect(api.mock.calls[0][0]).toBe("https://app.daytona.io/api/sandbox/box/last-activity");
  const count = api.mock.calls.length;
  stop?.();
  await vi.advanceTimersByTimeAsync(120_000);
  expect(api).toHaveBeenCalledTimes(count);
});

it("leaves a boot alone until the worker deadline and requires checkout on a late start", async () => {
  const starting = { ...project, machineState: "BOOTING" as const, bootStartedAt: new Date() };
  expect(await syncSandbox(starting)).toBeUndefined();
  expect(api).not.toHaveBeenCalled();
  api.mockResolvedValueOnce(sandbox("started"));
  expect(await syncSandbox({ ...starting, bootStartedAt: new Date(0) })).toBe("FAILED");
});

it("tracks the archive transition and wakes an archived machine from a fresh provider observation", async () => {
  api
    .mockResolvedValueOnce(sandbox("archiving"))
    .mockResolvedValueOnce(sandbox("archived"))
    .mockResolvedValueOnce(sandbox("started"));
  expect(await syncSandbox({ ...project, machineState: "SLEEPING" })).toBe("ARCHIVING");
  expect(await syncSandbox({ ...project, machineState: "ARCHIVING" })).toBe("ARCHIVED");
  expect(await syncSandbox({ ...project, machineState: "ARCHIVED" })).toBe("RUNNING");
});

it("requires setup after an interrupted boot even through intermediate provider states", async () => {
  const failed = { ...project, machineState: "FAILED" as const, bootStartedAt: null };
  for (const state of ["creating", "stopped", "starting", "started"]) {
    api.mockResolvedValueOnce(sandbox(state));
    expect(await syncSandbox(failed)).toBe("FAILED");
  }
  api.mockResolvedValueOnce(new Response(null, { status: 404 }));
  expect(await syncSandbox(failed)).toBe("MISSING");
  api.mockResolvedValueOnce(sandbox("started"));
  expect(await syncSandbox({ ...failed, machineState: "MISSING" })).toBe("FAILED");
});

it("ignores a still-running observation during a stop but recovers an abandoned claim", async () => {
  const stopping = { ...project, machineState: "STOPPING" as const, machineCheckedAt: new Date() };
  api.mockResolvedValueOnce(sandbox("started")).mockResolvedValueOnce(sandbox("started"));
  expect(await syncSandbox(stopping)).toBeUndefined();
  expect(db.project.updateMany).not.toHaveBeenCalled();
  expect(await syncSandbox({ ...stopping, machineCheckedAt: new Date(0) })).toBe("RUNNING");
});

it("cancels a quota stop if a run is admitted during the checkpoint", async () => {
  api.mockResolvedValueOnce(sandbox("started"));
  let idle = true;
  vi.mocked(saveBackup).mockImplementationOnce(async () => {
    idle = false;
  });
  await sleepMachine(project.id, async () => idle);
  expect(saveBackup).toHaveBeenCalledOnce();
  expect(api.mock.calls.map(([, options]) => options?.method)).toEqual(["GET"]);
});

it("scopes a failed lease warning to the sandbox and snapshot observed before waiting", async () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  const backupAt = new Date(0);
  db.project.findUnique.mockResolvedValueOnce({ sandboxId: project.sandboxId, backupAt });
  db.acquire.mockRejectedValueOnce(new Error("Lease timed out"));
  await backupWorkspace(project.id);
  expect(saveBackup).not.toHaveBeenCalled();
  expect(db.project.updateMany).toHaveBeenCalledWith({
    where: { id: project.id, machineState: "RUNNING", restorePending: false, sandboxId: "box", backupAt },
    data: expect.objectContaining({ backupFailed: true }),
  });
});
