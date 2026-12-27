import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  daytonaPreview,
  findSandbox,
  setRepositorySecret,
  openDaytonaController,
  startDaytona,
  stopDaytona,
} from "./daytona";

vi.mock("node:timers/promises", () => ({ setTimeout: async () => undefined }));

const api = vi.fn<typeof fetch>();
const name = "agent-session-test";
const sandbox = { name, id: "sandbox-id", state: "started", labels: { origin: name }, public: false };
const json = (value: unknown) => Response.json(value);
const empty = () => new Response(null, { status: 204 });

beforeEach(() => {
  vi.stubEnv("DAYTONA_API_KEY", "test-key");
  vi.stubGlobal("fetch", api);
});
afterEach(() => {
  api.mockReset();
  vi.useRealTimers();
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

it("refuses unrelated or public machines and missing credentials", async () => {
  api
    .mockResolvedValueOnce(json({ ...sandbox, public: true }))
    .mockResolvedValueOnce(json({ ...sandbox, labels: {} }));
  await expect(findSandbox(name)).rejects.toThrow("unrelated");
  await expect(findSandbox(name)).rejects.toThrow("unrelated");
  vi.stubEnv("DAYTONA_API_KEY", "");
  await expect(findSandbox(name)).rejects.toThrow("DAYTONA_API_KEY");
  expect(api).toHaveBeenCalledTimes(2);
});

it("opens only a private controller port, without sending the API key to workspace code", async () => {
  api
    .mockResolvedValueOnce(json({ ...sandbox, toolboxProxyUrl: "https://proxy.app.daytona.io/toolbox" }))
    .mockResolvedValueOnce(json({ exitCode: 0 }))
    .mockResolvedValueOnce(json({ port: 39001, sandboxId: sandbox.id, url: "https://signed.example/" }));
  expect(await openDaytonaController(name, 39001, "start")).toBe("https://signed.example");
  expect(String(api.mock.calls[1][0])).toBe(
    "https://proxy.app.daytona.io/toolbox/sandbox-id/process/execute",
  );
  expect(String(api.mock.calls[1][1]?.body)).not.toContain("test-key");
  expect(api.mock.calls[2][0]).toContain("/ports/39001/signed-preview-url?expiresInSeconds=300");
});

it("shares a signed link across assets on one port and refreshes it before expiry", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  const link = (port: number, token: string) =>
    json({ sandboxId: sandbox.id, port, url: "https://" + token + ".example/" });
  api
    .mockResolvedValueOnce(json(sandbox))
    .mockResolvedValueOnce(link(3000, "first"))
    .mockResolvedValueOnce(json(sandbox))
    .mockResolvedValueOnce(link(3000, "wrong-port"))
    .mockResolvedValueOnce(json(sandbox))
    .mockResolvedValueOnce(link(4000, "second"))
    .mockResolvedValueOnce(json(sandbox))
    .mockResolvedValueOnce(link(3000, "renewed"));
  const assets = await Promise.all(Array.from({ length: 12 }, () => daytonaPreview(name, 3000)));
  expect(assets.every((url) => url.hostname === "first.example")).toBe(true);
  expect(api).toHaveBeenCalledTimes(2);
  expect(api.mock.calls[1][0]).toContain("/ports/3000/signed-preview-url");
  await expect(daytonaPreview(name, 4000)).rejects.toThrow("Invalid Daytona preview URL");
  expect((await daytonaPreview(name, 4000)).hostname).toBe("second.example");
  vi.setSystemTime(Date.now() + 245_000);
  expect((await daytonaPreview(name, 3000)).hostname).toBe("renewed.example");
});

it("refuses to send the provider key to an insecure toolbox", async () => {
  api.mockResolvedValueOnce(json({ ...sandbox, toolboxProxyUrl: "http://bad.example" }));
  await expect(openDaytonaController(name, 39001, "start")).rejects.toThrow("Invalid Daytona toolbox");
  expect(api).toHaveBeenCalledTimes(1);
});

it("does not expose provider responses in errors", async () => {
  api.mockResolvedValueOnce(new Response("sensitive response", { status: 403 }));
  await expect(findSandbox(name)).rejects.toThrow(/failed \(403\)\.$/);
});

it("stops polling when startup runs out of time and reconnects to the existing sandbox on retry", async () => {
  const controller = new AbortController();
  const size = { cpus: 2, memoryGb: 2 };
  const building = { ...sandbox, state: "creating" };
  api.mockResolvedValueOnce(json(building)).mockImplementationOnce(async () => {
    controller.abort(new Error("startup deadline"));
    return json(building);
  });
  await expect(startDaytona(name, size, "FROM ubuntu:24.04", false, null, controller.signal)).rejects.toThrow(
    "startup deadline",
  );
  api.mockResolvedValueOnce(json(sandbox));
  await startDaytona(name, size, "FROM ubuntu:24.04", false, building);
  expect(api.mock.calls.filter(([, options]) => options?.method === "POST")).toHaveLength(1);
});
