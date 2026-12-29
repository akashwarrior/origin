import { createHash } from "node:crypto";
import { readFile, readFileBytes } from "./container";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  createDaytona,
  daytonaPrices,
  daytonaPreview,
  daytonaToolbox,
  forgetToolbox,
  findSandbox,
  setRepositorySecret,
  openDaytonaController,
  startDaytona,
  stopDaytona,
} from "./daytona";

vi.mock("node:timers/promises", () => ({ setTimeout: async () => undefined }));

const api = vi.fn<typeof fetch>();
const name = "agent-session-test";
const sandbox = {
  name,
  id: "sandbox-id",
  cpu: 2,
  memory: 4,
  organizationId: "org",
  state: "started",
  labels: { origin: name },
  public: false,
};
const json = (value: unknown) => Response.json(value);
const empty = () => new Response(null, { status: 204 });

beforeEach(() => {
  vi.stubEnv("DAYTONA_API_KEY", "test-key");
  vi.stubGlobal("fetch", api);
});
afterEach(() => {
  forgetToolbox(name);
  api.mockReset();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

it("shares a cumulative bill across callers and refreshes it on expiry and UTC month rollover", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-12-31T23:58:50Z"));
  const december = new Date("2026-12-01T00:00:00Z");
  const bill = (totalPrice: number) => json([{ sandboxId: "one", totalPrice }]);
  api.mockResolvedValueOnce(bill(1)).mockResolvedValueOnce(bill(2)).mockResolvedValueOnce(json([]));
  const read = () => daytonaPrices("org", december);
  const bills = await Promise.all([read(), read()]);
  expect(bills.map((prices) => prices.get("one"))).toEqual([1, 1]);
  expect(api).toHaveBeenCalledTimes(1);
  const url = new URL(String(api.mock.calls[0][0]));
  expect(url.origin + url.pathname).toBe("https://analytics.app.daytona.io/organization/org/usage/sandbox");
  expect(url.searchParams.get("from")).toBe(december.toISOString());
  expect(url.searchParams.get("to")).toBe(new Date().toISOString());
  vi.setSystemTime(Date.now() + 61_000);
  expect((await read()).get("one")).toBe(2);
  vi.setSystemTime(Date.now() + 10_000);
  expect((await daytonaPrices("org", new Date("2027-01-01T00:00:00Z"))).size).toBe(0);
});

it("rejects an invalid bill and lets the next request retry immediately", async () => {
  const since = new Date("2026-12-01T00:00:00Z");
  api.mockResolvedValueOnce(json([{ sandboxId: "one" }])).mockResolvedValueOnce(json([]));
  await expect(daytonaPrices("retry", since)).rejects.toThrow();
  await expect(daytonaPrices("retry", since)).resolves.toEqual(new Map());
});

it("mounts a GitHub secret by name, rotates its value, and removes both resources", async () => {
  api
    .mockResolvedValueOnce(json({ items: [] }))
    .mockResolvedValueOnce(json({ id: "vault-id" }))
    .mockResolvedValueOnce(json({ ...sandbox, state: "creating" }))
    .mockResolvedValueOnce(json(sandbox))
    .mockResolvedValueOnce(empty())
    .mockResolvedValueOnce(json(sandbox))
    .mockResolvedValueOnce(empty())
    .mockResolvedValueOnce(empty());
  const reader = Promise.withResolvers<string>();
  const mounting = setRepositorySecret(name, reader.promise);
  expect(api).toHaveBeenCalledTimes(1);
  expect(api.mock.calls[0][1]?.method).toBe("GET");
  reader.resolve("reader-one");
  await mounting;
  const created = await createDaytona(name, { cpus: 2, memoryGb: 4 }, true);
  await startDaytona(created);
  await setRepositorySecret(name, Promise.resolve("reader-two"));
  await stopDaytona(name, true);
  const calls = api.mock.calls;
  expect(JSON.parse(String(calls[1][1]?.body))).toEqual({
    name,
    value: "reader-one",
    hosts: ["github.com"],
  });
  const request = JSON.parse(String(calls[2][1]?.body));
  expect(request).toMatchObject({
    name,
    snapshot: "daytona-medium",
    autoArchiveInterval: 60,
    autoDeleteInterval: -1,
    public: false,
    secrets: [{ GH_TOKEN: name }],
    labels: { origin: name },
  });
  expect(String(calls[2][1]?.body)).not.toMatch(/reader-one|test-key/);
  expect(calls[4][1]?.method).toBe("PATCH");
  expect(JSON.parse(String(calls[4][1]?.body))).toEqual({
    value: "reader-two",
    hosts: ["github.com"],
  });
  expect(calls.slice(-2).map(([url, options]) => [url, options?.method])).toEqual([
    ["https://app.daytona.io/api/sandbox/" + name, "DELETE"],
    ["https://app.daytona.io/api/secret/vault-id", "DELETE"],
  ]);
});

it.each([
  { snapshot: "daytona-small", cpus: 1, memoryGb: 1 },
  { snapshot: "daytona-large", cpus: 4, memoryGb: 8 },
])(
  "restores $snapshot without resource overrides or repository credentials",
  async ({ snapshot, cpus, memoryGb }) => {
    api.mockResolvedValueOnce(json({ ...sandbox, cpu: cpus, memory: memoryGb }));
    await createDaytona(name, { cpus, memoryGb }, false, undefined, "lost-id");
    const body = JSON.parse(String(api.mock.calls[0][1]?.body));
    expect(body).toMatchObject({ snapshot, labels: { origin: name, replaces: "lost-id" } });
    expect(body).not.toHaveProperty("secrets");
  },
);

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

it("opens the private controller on the verified startup sandbox without sending its API key to workspace code", async () => {
  api
    .mockResolvedValueOnce(json({ ...sandbox, toolboxProxyUrl: "https://proxy.app.daytona.io/toolbox" }))
    .mockResolvedValueOnce(json({ exitCode: 0 }))
    .mockResolvedValueOnce(json({ port: 39001, sandboxId: sandbox.id, url: "https://signed.example/" }));
  const ready = await startDaytona({ ...sandbox, state: "starting" });
  await expect(daytonaToolbox("other", ready)).rejects.toThrow("unrelated");
  await daytonaToolbox(name, ready);
  expect(await openDaytonaController(name, 39001, "start")).toBe("https://signed.example");
  expect(api).toHaveBeenCalledTimes(3);
  expect(String(api.mock.calls[1][0])).toBe(
    "https://proxy.app.daytona.io/toolbox/sandbox-id/process/execute",
  );
  expect(JSON.parse(String(api.mock.calls[1][1]?.body))).toMatchObject({ cwd: "/", command: "start" });
  expect(String(api.mock.calls[1][1]?.body)).not.toContain("test-key");
  expect(api.mock.calls[2][0]).toContain("/ports/39001/signed-preview-url?expiresInSeconds=300");
});

it("shares a signed link across assets on one port and refreshes it before expiry", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  const link = (port: number, token: string) =>
    json({ sandboxId: sandbox.id, port, url: "https://" + token + ".example/" });
  api
    .mockResolvedValueOnce(link(3000, "first"))
    .mockResolvedValueOnce(link(3000, "wrong-port"))
    .mockResolvedValueOnce(link(4000, "second"))
    .mockResolvedValueOnce(link(3000, "renewed"))
    .mockResolvedValueOnce(link(3000, "wrong-sandbox"))
    .mockResolvedValueOnce(json({ sandboxId: "restored", port: 3000, url: "https://restored.example/" }));
  const assets = await Promise.all(Array.from({ length: 12 }, () => daytonaPreview(sandbox.id, 3000)));
  expect(assets.every((url) => url.hostname === "first.example")).toBe(true);
  expect(api).toHaveBeenCalledTimes(1);
  expect(api.mock.calls[0][0]).toContain("/sandbox/sandbox-id/ports/3000/signed-preview-url");
  await expect(daytonaPreview(sandbox.id, 4000)).rejects.toThrow("Invalid Daytona preview URL");
  expect((await daytonaPreview(sandbox.id, 4000)).hostname).toBe("second.example");
  vi.setSystemTime(Date.now() + 245_000);
  expect((await daytonaPreview(sandbox.id, 3000)).hostname).toBe("renewed.example");
  await expect(daytonaPreview("restored", 3000)).rejects.toThrow("Invalid Daytona preview URL");
  expect((await daytonaPreview("restored", 3000)).hostname).toBe("restored.example");
});

it("refuses to send the provider key to an insecure toolbox", async () => {
  api.mockResolvedValueOnce(json({ ...sandbox, toolboxProxyUrl: "http://bad.example" }));
  await expect(openDaytonaController(name, 39001, "start")).rejects.toThrow("Invalid Daytona toolbox");
  expect(api).toHaveBeenCalledTimes(1);
});

it("does not expose provider responses in errors", async () => {
  api.mockResolvedValueOnce(new Response("sensitive response", { status: 403 }));
  await expect(findSandbox(name)).rejects.toThrow(/failed \(403\)\.$/);
  api.mockResolvedValueOnce(new Response("sensitive response", { status: 400 }));
  await expect(createDaytona(name, { cpus: 2, memoryGb: 4 }, true)).rejects.toThrow(
    "Daytona rejected the workspace request (HTTP 400). Check the Daytona audit log for the reason.",
  );
});

it("stops polling when startup runs out of time and reconnects to the existing sandbox on retry", async () => {
  const controller = new AbortController();
  const size = { cpus: 2, memoryGb: 4 };
  const building = { ...sandbox, state: "creating" };
  api.mockResolvedValueOnce(json(building)).mockImplementationOnce(async () => {
    controller.abort(new Error("startup deadline"));
    return json(building);
  });
  const created = await createDaytona(name, size, false, controller.signal);
  await expect(startDaytona(created, controller.signal)).rejects.toThrow("startup deadline");
  api.mockResolvedValueOnce(json(sandbox));
  await startDaytona(building);
  expect(api.mock.calls.filter(([, options]) => options?.method === "POST")).toHaveLength(1);
});

it("reads exact file bytes and text revisions without executing paths or starting the controller", async () => {
  const machine = { name, workspace: "/workspace", remote: true };
  const file = "a b/# ?&+.ts";
  const data = Buffer.from("const café = 1;\r\n");
  api
    .mockResolvedValueOnce(json({ ...sandbox, toolboxProxyUrl: "https://proxy.app.daytona.io/toolbox" }))
    .mockResolvedValueOnce(new Response(data))
    .mockResolvedValueOnce(new Response(new Uint8Array([0, 255])));
  const text = await readFile(machine, file);
  expect(text).toEqual({
    path: "/workspace/" + file,
    content: data.toString(),
    revision: createHash("sha256").update(data).digest("hex"),
  });
  expect(await readFileBytes(machine, "binary", 2)).toEqual(Buffer.from([0, 255]));
  const url = new URL(String(api.mock.calls[1][0]));
  expect(url.pathname).toBe("/toolbox/sandbox-id/files/download");
  expect(url.searchParams.get("path")).toBe(text.path);
  expect(api).toHaveBeenCalledTimes(3);
});

it("cancels oversized downloads even when Daytona omits Content-Length", async () => {
  const cancel = vi.fn();
  const stream = new ReadableStream({
    start(controller) {
      controller.enqueue(new Uint8Array([1, 2]));
      controller.enqueue(new Uint8Array([3]));
    },
    cancel,
  });
  api
    .mockResolvedValueOnce(json({ ...sandbox, toolboxProxyUrl: "https://proxy.app.daytona.io/toolbox" }))
    .mockResolvedValueOnce(new Response(stream));
  await expect(readFileBytes({ name, workspace: "/workspace", remote: true }, "large", 2)).rejects.toThrow(
    "File exceeds",
  );
  expect(cancel).toHaveBeenCalledOnce();
});
