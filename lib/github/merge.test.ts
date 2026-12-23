import { NextRequest } from "next/server";
import { afterEach, expect, it, vi } from "vitest";

import { POST } from "@/app/api/github/pulls/[owner]/[repo]/[number]/merge/route";

vi.mock("server-only", () => ({}));
vi.mock("@/lib/auth", () => ({ auth: { api: { getSession: async () => ({ user: { id: "user" } }) } } }));
vi.mock("./app.server", () => ({ userToken: async () => "test-token" }));
afterEach(() => vi.unstubAllGlobals());

const merge = (sha?: string) =>
  POST(
    new NextRequest("https://example.test/merge", {
      method: "POST",
      body: JSON.stringify({ method: "merge", sha }),
    }),
    { params: Promise.resolve({ owner: "acme", repo: "web", number: "42" }) },
  );

it("requires the reviewed commit and preserves GitHub's stale head conflict", async () => {
  const fetch = vi.fn().mockResolvedValue(Response.json({ message: "Head changed" }, { status: 409 }));
  vi.stubGlobal("fetch", fetch);
  expect((await merge()).status).toBe(400);
  expect(fetch).not.toHaveBeenCalled();
  const sha = "a".repeat(40);
  const response = await merge(sha);
  expect(response.status).toBe(409);
  expect(await response.text()).toContain("Review the latest commit");
  expect(fetch).toHaveBeenCalledWith(
    "https://api.github.com/repos/acme/web/pulls/42/merge",
    expect.objectContaining({
      method: "PUT",
      body: JSON.stringify({ merge_method: "merge", sha }),
    }),
  );
});

it("includes subsequent pages of viewed files, threads and inline replies", async () => {
  const pageInfo = { hasNextPage: false, endCursor: "done" };
  const more = (endCursor: string) => ({ nodes: [], pageInfo: { hasNextPage: true, endCursor } });
  const empty = { nodes: [] };
  const pages = {
    files: { nodes: [{ path: "extra.ts", viewerViewedState: "VIEWED" }], pageInfo },
    threads: { nodes: [{ id: "thread", line: 4, path: "extra.ts", comments: more("comments") }], pageInfo },
    comments: { nodes: [{ fullDatabaseId: "reply", body: "Review this." }], pageInfo },
  };
  const fetch = vi.fn(async (_url: string, init: RequestInit) => {
    const { variables } = JSON.parse(String(init.body));
    const page = pages[variables.after as keyof typeof pages];
    return Response.json({
      data: page
        ? { node: { page } }
        : {
            repository: {
              pullRequest: {
                id: "pr",
                latestReviews: empty,
                reviewRequests: empty,
                commits: empty,
                comments: empty,
                reviews: empty,
                files: more("files"),
                reviewThreads: more("threads"),
              },
            },
          },
    });
  });
  vi.stubGlobal("fetch", fetch);
  const { getPullRequestActivity } = await import("./pull-request-review.server");
  const activity = await getPullRequestActivity("user", { owner: "acme", repo: "web", number: 42 });
  expect(activity.viewedFiles).toEqual(["extra.ts"]);
  expect(activity.threads[0].comments[0].body).toBe("Review this.");
  expect(fetch).toHaveBeenCalledTimes(4);
});
