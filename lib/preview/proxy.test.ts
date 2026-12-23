import { once } from "node:events";
import { createServer, type Server } from "node:http";
import { Duplex, duplexPair } from "node:stream";
import { afterEach, describe, expect, it, vi } from "vitest";

import { authorizePreview, type PreviewStore } from "./access";
import { createPreviewServer } from "./proxy";
import { parseTarget, previewConfig, previewOrigin } from "./target";

const config = { app: new URL("https://origin.example"), domain: new URL("https://originpreview.example") };
const target = { projectId: "project1", port: 3000 };
const url = new URL(previewOrigin(target, config));
const host = url.host;

function memoryStore(): PreviewStore {
  const db = new Map<string, { value: string; expires: number }>();
  return {
    async get(key) {
      const item = db.get(key);
      return item && Date.now() < item.expires ? item.value : null;
    },
    async getDel(key) {
      const value = this.get(key);
      db.delete(key);
      return value;
    },
    async set(key, value, options) {
      db.set(key, { value, expires: Date.now() + options.EX * 1000 });
    },
  };
}

// Drive the actual HTTP parsers without listening on the network or starting Docker.
function connection(server: Server) {
  const [client, socket] = duplexPair();
  server.emit("connection", socket);
  return client;
}

async function visit(server: Server, path: string, cookie = "", hostname = host, extra = "") {
  const client = connection(server);
  const chunks: Buffer[] = [];
  client.on("data", (data) => chunks.push(data));
  client.write(
    `GET ${path} HTTP/1.1\r\nHost: ${hostname}\r\nConnection: close\r\nCookie: ${cookie}\r\n${extra}\r\n`,
  );
  await once(client, "end");
  client.destroy();
  const raw = Buffer.concat(chunks).toString();
  return {
    raw,
    location: raw.match(/^Location: (.+)$/im)?.[1] ?? "",
    cookie: raw.match(/^Set-Cookie: ([^;]+)/im)?.[1] ?? "",
  };
}

function setup() {
  const store = memoryStore();
  const active = vi.fn(async () => true);
  const sandbox = createServer((req, res) => {
    res.setHeader("Set-Cookie", [
      "__Host-origin-preview=stolen",
      "bad=1; Domain=originpreview.example",
      "app=test; HttpOnly",
    ]);
    res.end(JSON.stringify({ path: req.url, cookie: req.headers.cookie, host: req.headers.host }));
  });
  const connect = vi.fn(() => {
    const client = connection(sandbox);
    return Duplex.from({ readable: client, writable: client });
  });
  const server = createPreviewServer({ config, active, store: async () => store, connect });

  async function login() {
    const start = await visit(server, "/docs/page?q=1");
    expect(start.location).toMatch(/^https:\/\/origin.example\/preview\/[0-9a-f]{64}$/);
    expect(start.raw).toContain("HttpOnly; SameSite=Lax; Max-Age=600; Secure");
    const id = start.location.split("/").pop()!;
    const owner = vi.fn(async () => true);
    const location = await authorizePreview(store, config, id, "auth-session", owner);
    expect(owner).toHaveBeenCalledWith(target);
    expect(await authorizePreview(store, config, id, "auth-session", owner)).toBeNull();
    return { path: location!.slice(url.origin.length), verifier: start.cookie };
  }

  async function grant() {
    const { path, verifier } = await login();
    const result = await visit(server, path, verifier);
    expect(result.location).toBe(url.origin + "/docs/page?q=1");
    return result.cookie;
  }
  return { server, sandbox, connect, active, store, login, grant };
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

describe("private previews", () => {
  it("validates the exact domain, project, and allowed port", () => {
    expect(parseTarget(host, config)).toEqual(target);
    for (const bad of [
      host + ".other",
      "x." + host,
      "x-3000.localhost",
      "x-3000." + host,
      "x-03000.originpreview.example",
    ]) {
      expect(parseTarget(bad, config)).toBeNull();
    }
    for (const port of [22, 2375, 5432, 9222, 9223, 22222, 65536]) {
      expect(() => previewOrigin({ ...target, port }, config)).toThrow();
    }
    vi.stubEnv("BETTER_AUTH_URL", "https://origin.example");
    vi.stubEnv("PREVIEW_ORIGIN", "https://preview.origin.example");
    expect(() => previewConfig()).toThrow();
  });

  it("binds the single-use code to the opening browser and port, keeping preview secrets out of the app", async () => {
    const { server, login, active, connect } = setup();
    const { path, verifier } = await login();
    expect((await visit(server, path)).raw).toContain("403 Forbidden");
    expect((await visit(server, path, verifier, host.replace("3000", "3001"))).raw).toContain(
      "403 Forbidden",
    );
    const result = await visit(server, path, verifier);
    expect(result.location).toBe(url.origin + "/docs/page?q=1");
    expect((await visit(server, path, verifier)).raw).toContain("403 Forbidden");
    expect((await visit(server, "/docs/page?q=1")).location).toMatch(/\/preview\//);
    expect((await visit(server, "/", result.cookie, host.replace("3000", "3001"))).location).toMatch(
      /\/preview\//,
    );
    expect(connect).not.toHaveBeenCalled();

    const response = await visit(
      server,
      "/docs/page?q=1",
      result.cookie + "; app=test; __Secure-better-auth.session_token=private; " + verifier,
    );
    expect(response.raw).toContain('{"path":"/docs/page?q=1","cookie":"app=test","host":"localhost:3000"}');
    expect(response.cookie).toBe("app=test");
    expect(response.raw).not.toMatch(/origin-preview|bad=1/);
    expect(active).toHaveBeenCalledWith({ target, sessionId: "auth-session" });
    expect(connect).toHaveBeenCalledWith(target);
  });

  it("bounds concurrent connections during a page load and keeps the port and path intact", async () => {
    const { server, grant, connect } = setup();
    const cookie = await grant();
    const pages = await Promise.all(
      Array.from({ length: 20 }, (_, i) => visit(server, "/assets/" + i, cookie)),
    );
    pages.forEach(({ raw }, i) => expect(raw).toContain(`"path":"/assets/${i}"`));
    expect(connect.mock.calls.length).toBeLessThanOrEqual(8);
  });

  it("denies unauthorized users, expired codes, unsafe origins and a revoked login", async () => {
    const { server, store, login, grant, active, connect } = setup();
    const start = await visit(server, "/");
    const id = start.location.split("/").pop()!;
    expect(await authorizePreview(store, config, id, "other", async () => false)).toBeNull();
    const { path, verifier } = await login();
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(Date.now() + 61000);
    expect((await visit(server, path, verifier)).raw).toContain("403 Forbidden");
    const cookie = await grant();
    expect(
      (await visit(server, "/", cookie, host, "Origin: https://other.example\r\nSec-Fetch-Mode: cors\r\n"))
        .raw,
    ).toContain("403 Forbidden");
    active.mockResolvedValue(false);
    expect((await visit(server, "/", cookie)).location).toMatch(/\/preview\//);
    expect(connect).not.toHaveBeenCalled();
  });

  it("authenticates WebSocket upgrades, carries live reload traffic, and rejects cross-origin upgrades", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    const { server, sandbox, grant, connect, active } = setup();
    const cookie = await grant();
    const handshake = (origin: string, value: string) => {
      const client = connection(server);
      client.write(
        `GET /hmr HTTP/1.1\r\nHost: ${host}\r\nOrigin: ${origin}\r\nCookie: ${value}\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\r\n`,
      );
      return client;
    };
    expect(String((await once(handshake("https://other.example", cookie), "data"))[0])).toMatch(/403/);
    expect(String((await once(handshake(url.origin, ""), "data"))[0])).toMatch(/401/);
    expect(connect).not.toHaveBeenCalled();
    sandbox.on("upgrade", (req, socket) => {
      expect(req.headers.cookie).toBeUndefined();
      socket.write("HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\r\n");
      socket.on("data", (chunk) => socket.write(chunk));
    });
    const client = handshake(url.origin, cookie);
    expect(String((await once(client, "data"))[0])).toMatch(/101 Switching/);
    const frame = once(client, "data");
    client.write("reload");
    expect(String((await frame)[0])).toBe("reload");
    const closed = once(client, "end");
    active.mockResolvedValue(false);
    await vi.advanceTimersByTimeAsync(15_000);
    await closed;
  });
});
