import { createHmac } from "node:crypto";
import { NextRequest } from "next/server";
import { afterEach, expect, it, vi } from "vitest";
import { POST as deliver } from "@/app/github/webhook/route";
import { POST as read } from "@/app/api/projects/[id]/read/route";
import { pullSnapshot, syncDuePulls } from "./session-pulls.server";

const mocks = vi.hoisted(() => ({
  updateMany: vi.fn(),
  findMany: vi.fn(),
  findUnique: vi.fn(),
  githubGraphql: vi.fn(),
  markRun: vi.fn(),
  after: vi.fn(),
}));
vi.mock("server-only", () => ({}));
vi.mock("node:timers/promises", () => ({ setTimeout: async () => undefined }));
vi.mock("next/server", async (original) => ({
  ...(await original<typeof import("next/server")>()),
  after: mocks.after,
}));
vi.mock("@/lib/auth", () => ({ auth: { api: { getSession: async () => ({ user: { id: "user" } }) } } }));
vi.mock("./app.server", () => ({ userToken: async (id: string) => "token-" + id }));
vi.mock("./client.server", () => ({ githubGraphql: mocks.githubGraphql }));
vi.mock("@/lib/prisma", () => ({
  default: {
    project: {
      findFirst: async ({ where }: { where: { id: string } }) =>
        where.id === "mine" ? { id: "mine" } : null,
    },
    chatRun: { updateMany: mocks.markRun },
    sessionPullRequest: mocks,
  },
}));
afterEach(() => {
  vi.resetAllMocks();
  vi.unstubAllEnvs();
});

const sha = "a".repeat(40);
const snapshot: Parameters<typeof pullSnapshot>[0] = {
  latestReviews: { nodes: [] },
  title: "Fix",
  state: "OPEN",
  isDraft: true,
  headRefOid: sha,
  reviewDecision: "APPROVED",
  mergeable: "CONFLICTING",
  commits: {
    nodes: [
      {
        commit: {
          statusCheckRollup: {
            state: "FAILURE",
            contexts: {
              totalCount: 2,
              nodes: [
                {
                  __typename: "CheckRun",
                  name: "build",
                  status: "COMPLETED",
                  conclusion: "FAILURE",
                  detailsUrl: "https://ci.example/build",
                },
                {
                  __typename: "StatusContext",
                  context: "lint",
                  state: "PENDING",
                  targetUrl: "javascript:invalid",
                },
              ],
            },
          },
        },
      },
    ],
  },
};

function send(event: string, payload: unknown, secret = "secret") {
  vi.stubEnv("GITHUB_WEBHOOK_SECRET", "secret");
  const body = JSON.stringify({ repository: { full_name: "acme/web" }, ...(payload as object) });
  const signature = createHmac("sha256", secret).update(body).digest("hex");
  return deliver(
    new NextRequest("https://example.test/github/webhook", {
      method: "POST",
      body,
      headers: { "x-hub-signature-256": "sha256=" + signature, "x-github-event": event },
    }),
    {},
  );
}

it("rejects invalid signatures and acknowledges a signed ping without scheduling a read", async () => {
  expect((await send("pull_request", { pull_request: { number: 2 } }, "other")).status).toBe(401);
  expect((await send("ping", {})).status).toBe(204);
  expect(mocks.updateMany).not.toHaveBeenCalled();
});

it("refreshes only the affected pull after acknowledging a hosted webhook", async () => {
  vi.stubEnv("VERCEL", "1");
  mocks.updateMany.mockResolvedValue({ count: 1 });
  mocks.findMany.mockResolvedValue([]);
  expect((await send("pull_request", { pull_request: { number: 2 } })).status).toBe(204);
  expect(mocks.findMany).not.toHaveBeenCalled();
  await mocks.after.mock.calls[0][0]();
  expect(mocks.findMany).toHaveBeenCalledWith(
    expect.objectContaining({
      where: expect.objectContaining({
        number: 2,
        repoFullName: { equals: "acme/web", mode: "insensitive" },
      }),
    }),
  );
});

it("schedules only matching PRs, commits or base branches and never trusts delivered state", async () => {
  mocks.updateMany.mockResolvedValue({ count: 0 });
  for (const [event, payload, target] of [
    ["pull_request", { pull_request: { number: 2, state: "closed" } }, { number: 2 }],
    ["pull_request_review", { pull_request: { number: 2 } }, { number: 2 }],
    ["check_run", { check_run: { head_sha: sha } }, { headSha: sha }],
    ["check_suite", { check_suite: { head_sha: sha } }, { headSha: sha }],
    ["status", { sha }, { headSha: sha }],
    ["push", { ref: "refs/heads/main" }, { state: { in: ["OPEN", "DRAFT"] }, base: "main" }],
  ] as const) {
    expect((await send(event, payload)).status).toBe(204);
    expect(mocks.updateMany).toHaveBeenLastCalledWith({
      where: { repoFullName: { equals: "acme/web", mode: "insensitive" }, ...target },
      data: { nextSyncAt: expect.any(Date) },
    });
  }
  expect(mocks.githubGraphql).not.toHaveBeenCalled();
});

it("combines checks and legacy statuses, limits links to HTTPS and clears obsolete review state", () => {
  const data = pullSnapshot(snapshot);
  expect(data).toMatchObject({
    state: "DRAFT",
    conflict: true,
    review: "APPROVED",
    ci: "FAILURE",
    checkCount: 2,
    checks: [
      { name: "build", url: "https://ci.example/build" },
      { name: "lint", status: "IN_PROGRESS", url: null },
    ],
  });
  expect(
    pullSnapshot({
      ...snapshot,
      reviewDecision: null,
      latestReviews: { nodes: [{ state: "CHANGES_REQUESTED" }] },
    }).review,
  ).toBe("CHANGES_REQUESTED");
  expect(pullSnapshot({ ...snapshot, state: "MERGED", commits: { nodes: [] } })).toMatchObject({
    state: "MERGED",
    conflict: false,
    review: null,
    ci: null,
    checkCount: 0,
  });
});

it("keeps the last known PR state when GitHub access fails", async () => {
  const due = new Date(0);
  mocks.findMany.mockResolvedValue([{ id: "p", nextSyncAt: due }]);
  mocks.updateMany.mockImplementationOnce(async ({ data }) => {
    mocks.findUnique.mockResolvedValue({
      nextSyncAt: data.nextSyncAt,
      project: { userId: "owner" },
      repoFullName: "acme/web",
      number: 2,
    });
    return { count: 1 };
  });
  mocks.githubGraphql.mockRejectedValueOnce(new Error("Access denied"));
  await syncDuePulls();
  expect(mocks.githubGraphql).toHaveBeenCalledOnce();
  expect(mocks.updateMany).toHaveBeenLastCalledWith({
    where: { id: "p", nextSyncAt: mocks.updateMany.mock.calls[0][0].data.nextSyncAt },
    data: { nextSyncAt: expect.any(Date) },
  });
});

it("does not overwrite a newer event during a GitHub read and records a terminal result only once", async () => {
  const due = new Date(0);
  let row = {
    id: "p",
    nextSyncAt: due as Date | null,
    state: "OPEN",
    project: { userId: "owner" },
    createdAt: due,
    repoFullName: "acme/web",
    number: 2,
    unread: false,
  };
  mocks.findMany.mockImplementation(async () => [row]);
  mocks.updateMany.mockImplementation(async ({ where, data }) => {
    if (where.nextSyncAt !== row.nextSyncAt) {
      return { count: 0 };
    }
    row = { ...row, ...data };
    return { count: 1 };
  });
  mocks.findUnique.mockImplementation(async () => row);
  const response = { repository: { pullRequest: { ...snapshot, state: "MERGED" } } };
  mocks.githubGraphql
    .mockImplementationOnce(async () => {
      row = { ...row, nextSyncAt: new Date(1) };
      return response;
    })
    .mockResolvedValueOnce(response);
  await syncDuePulls();
  expect(row.state).toBe("OPEN");
  await syncDuePulls();
  expect(mocks.githubGraphql).toHaveBeenCalledWith("token-owner", expect.any(String), {
    owner: "acme",
    repo: "web",
    number: 2,
  });
  expect(row).toMatchObject({ state: "MERGED", unread: true, nextSyncAt: null });
});

it("scopes receipts to the owning project, exact finished run and PR version", async () => {
  const version = new Date().toISOString();
  const mark = (id: string) =>
    read(
      new NextRequest("https://example.test/read", {
        method: "POST",
        body: JSON.stringify({ runId: "r", pulls: [{ id: "pr", version }] }),
      }),
      { params: Promise.resolve({ id }) },
    );
  expect((await mark("other")).status).toBe(404);
  expect(mocks.updateMany).not.toHaveBeenCalled();
  expect((await mark("mine")).status).toBe(204);
  expect(mocks.markRun).toHaveBeenCalledWith({
    where: {
      id: "r",
      thread: { projectId: "mine", kind: "MAIN" },
      seen: false,
      status: { in: ["COMMITTED", "FAILED"] },
    },
    data: { seen: true },
  });
  expect(mocks.updateMany).toHaveBeenCalledWith({
    where: { projectId: "mine", unread: true, OR: [{ id: "pr", updatedAt: new Date(version) }] },
    data: { unread: false },
  });
});
