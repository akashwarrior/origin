import { readFile, stat } from "node:fs/promises";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { findSandbox, setRepositorySecret, sshArgs, startDaytona, stopDaytona, usesDaytona } from "./daytona";

vi.mock("node:timers/promises", () => ({ setTimeout: async () => undefined }));

const api = vi.fn<typeof fetch>();
const name = "agent-session-test";
const sandbox = { name, id: "sandbox-id", state: "started", labels: { origin: name }, public: false };
const json = (value: unknown) => Response.json(value);
const empty = () => new Response(null, { status: 204 });

beforeEach(() => {
  vi.stubEnv("MACHINE_PROVIDER", "daytona");
  vi.stubEnv("DAYTONA_API_KEY", "test-key");
  vi.stubGlobal("fetch", api);
});
afterEach(() => {
  api.mockReset();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

it("mounts a GitHub secret by name, rotates its value, and removes both resources", async () => {
  api
    .mockResolvedValueOnce(json({ items: [] }))
    .mockResolvedValueOnce(json({ id: "vault-id" }))
    .mockResolvedValueOnce(json(sandbox))
    .mockResolvedValueOnce(json(sandbox))
    .mockResolvedValueOnce(empty())
    .mockResolvedValueOnce(json(sandbox))
    .mockResolvedValueOnce(empty())
    .mockResolvedValueOnce(empty());
  await setRepositorySecret(name, "reader-one");
  await startDaytona(name, { cpus: 2, memoryGb: 4 }, "FROM ubuntu:24.04", true, null);
  await setRepositorySecret(name, "reader-two");
  await stopDaytona(name, true);
  const calls = api.mock.calls;
  expect(JSON.parse(String(calls[1][1]?.body))).toEqual({
    name,
    value: "reader-one",
    hosts: ["github.com", "api.github.com"],
  });
  expect(JSON.parse(String(calls[2][1]?.body))).toMatchObject({
    name,
    cpu: 2,
    memory: 4,
    public: false,
    secrets: [{ GH_TOKEN: name }],
    labels: { origin: name },
  });
  expect(String(calls[2][1]?.body)).not.toMatch(/reader-one|test-key/);
  expect(calls[4][1]?.method).toBe("PATCH");
  expect(String(calls[4][1]?.body)).toContain("reader-two");
  expect(calls.slice(-2).map(([url, options]) => [url, options?.method])).toEqual([
    ["https://app.daytona.io/api/sandbox/" + name, "DELETE"],
    ["https://app.daytona.io/api/secret/vault-id", "DELETE"],
  ]);
});

it("caps a saved machine size before provisioning a Daytona sandbox", async () => {
  api.mockResolvedValueOnce(json(sandbox)).mockResolvedValueOnce(json(sandbox));
  await startDaytona(name, { cpus: 8, memoryGb: 16 }, "FROM ubuntu:24.04", false, null);
  expect(JSON.parse(String(api.mock.calls[0][1]?.body))).toMatchObject({ cpu: 4, memory: 4 });
});

it("refuses unrelated or public machines, missing credentials and unknown providers", async () => {
  api
    .mockResolvedValueOnce(json({ ...sandbox, public: true }))
    .mockResolvedValueOnce(json({ ...sandbox, labels: {} }));
  await expect(findSandbox(name)).rejects.toThrow("unrelated");
  await expect(findSandbox(name)).rejects.toThrow("unrelated");
  vi.stubEnv("DAYTONA_API_KEY", "");
  await expect(findSandbox(name)).rejects.toThrow("DAYTONA_API_KEY");
  vi.stubEnv("MACHINE_PROVIDER", "typo");
  expect(usesDaytona).toThrow("Unknown");
  expect(api).toHaveBeenCalledTimes(2);
});

it("reuses a private SSH configuration and removes it on sleep", async () => {
  api
    .mockResolvedValueOnce(json(sandbox))
    .mockResolvedValueOnce(json({ token: "temporary-login" }))
    .mockResolvedValueOnce(json(sandbox))
    .mockResolvedValueOnce(empty());
  const [args, other] = await Promise.all([sshArgs(name, "true"), sshArgs(name, "pwd")]);
  const path = args[args.indexOf("-F") + 1];
  expect(args.join(" ")).not.toMatch(/temporary-login|test-key/);
  expect(args).toContain("StrictHostKeyChecking=yes");
  expect(args).toContain("-q");
  expect(other).toContain(path);
  expect((await stat(path)).mode & 0o777).toBe(0o600);
  expect(await readFile(path, "utf8")).toBe("User temporary-login\n");
  await stopDaytona(name, false);
  await expect(stat(path)).rejects.toMatchObject({ code: "ENOENT" });
  expect(api.mock.calls[3][0]).toMatch(/\/stop$/);
});

it("does not expose provider responses in errors", async () => {
  api.mockResolvedValueOnce(new Response("sensitive response", { status: 403 }));
  await expect(findSandbox(name)).rejects.toThrow(/failed \(403\)\.$/);
});
