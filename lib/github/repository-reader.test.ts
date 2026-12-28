import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { listInstallations, repositoryReader } from "./app.server";

const request = vi.hoisted(() => vi.fn());
vi.mock("server-only", () => ({}));
vi.mock("@/lib/auth", () => ({ auth: {} }));
vi.mock("@/lib/prisma", () => ({
  default: {
    account: { findFirst: async () => ({ accessToken: "server-user-token" }) },
  },
}));
vi.mock("./client.server", () => ({ github: request }));
vi.mock("node:crypto", async (importOriginal) => ({
  ...(await importOriginal<typeof import("node:crypto")>()),
  createSign: () => ({ update: () => ({ sign: () => "test-signature" }) }),
}));

beforeEach(() => {
  vi.stubEnv("GITHUB_CLIENT_ID", "test-app");
  vi.stubEnv("GITHUB_APP_PRIVATE_KEY", "test-key");
});

afterEach(() => {
  request.mockReset();
  vi.unstubAllEnvs();
});

it("requests only read permissions for the exact repository the user can access", async () => {
  request
    .mockResolvedValueOnce({ data: { id: 42, full_name: "Acme/app", permissions: { pull: true } } })
    .mockResolvedValueOnce({ data: { id: 7 } })
    .mockResolvedValueOnce({ data: { token: "scoped-reader" } });
  await expect(repositoryReader("owner", "acme/app")).resolves.toBe("scoped-reader");
  expect(request.mock.calls[0]).toEqual(["server-user-token", "/repos/acme/app"]);
  const [jwt, endpoint, options] = request.mock.calls[2];
  expect(jwt).toMatch(/\.test-signature$/);
  expect(endpoint).toBe("/app/installations/7/access_tokens");
  expect(options.method).toBe("POST");
  expect(JSON.parse(options.body)).toEqual({
    repository_ids: [42],
    permissions: {
      contents: "read",
      issues: "read",
      pull_requests: "read",
      checks: "read",
      statuses: "read",
    },
  });
});

it.each([
  { full_name: "other/app", permissions: { pull: true } },
  { full_name: "acme/app", permissions: { pull: false } },
  { full_name: "acme/app" },
])("stops before minting a token when access is not confirmed for %j", async (data) => {
  request.mockResolvedValueOnce({ data });
  await expect(repositoryReader("owner", "acme/app")).rejects.toMatchObject({ status: 403 });
  expect(request).toHaveBeenCalledTimes(1);
});

it("includes installations on subsequent GitHub pages", async () => {
  request
    .mockResolvedValueOnce({
      data: { installations: [{ id: 1, account: { login: "first" } }] },
      headers: new Headers({ link: '<https://api.github.com/user/installations?page=2>; rel="next"' }),
    })
    .mockResolvedValueOnce({
      data: { installations: [{ id: 2, account: { login: "second" } }] },
      headers: new Headers(),
    });
  const accounts = await listInstallations("owner");
  expect(accounts.map((account) => account.accountLogin)).toEqual(["first", "second"]);
  expect(request.mock.calls[1][1]).toContain("page=2");
});
