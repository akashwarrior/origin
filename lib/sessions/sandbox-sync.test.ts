import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { Webhook } from "svix";
import type { NextRequest } from "next/server";
import { POST } from "@/app/daytona/webhook/route";
import { keepRunAwake, syncSandbox } from "./sandbox-sync.server";

const db = vi.hoisted(() => ({
  project: { findUnique: vi.fn(), updateMany: vi.fn() },
  daytonaSandbox: { findUnique: vi.fn() },
  invalidate: vi.fn(),
}));
vi.mock("server-only", () => ({}));
vi.mock("@/lib/auth", () => ({ auth: {} }));
vi.mock("@/lib/prisma", () => ({ default: db }));
vi.mock("./machine-runtime", async (original) => ({
  ...(await original<typeof import("./machine-runtime")>()),
  usesDaytona: true,
}));
vi.mock("@/lib/project-chat/streams.server", () => ({
  chatStreams: async () => ({ redis: { del: db.invalidate } }),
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
  db.project.updateMany.mockResolvedValue({ count: 1 });
});
afterEach(() => {
  vi.resetAllMocks();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.useRealTimers();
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
