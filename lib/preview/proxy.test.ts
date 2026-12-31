import { memoryStore } from './test-store';
import { once } from 'node:events';
import { createServer, type Server } from 'node:http';
import { Duplex, duplexPair } from 'node:stream';
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { WebSocket, WebSocketServer } from 'ws';

import { authorizePreview } from './access';
import { createPreviewServer } from './proxy';
import { parseTarget, previewConfig, previewOrigin } from './target';

const config = {
  app: new URL('https://origin.example'),
  domain: new URL('https://originpreview.example'),
};
const target = { projectId: 'project1', port: 3000 };
const url = new URL(previewOrigin(target, config));
const host = url.host;

// Drive the actual HTTP parsers without listening on the network or starting Docker.
function connection(server: Server) {
  const [client, socket] = duplexPair();
  server.emit('connection', socket);
  return client;
}

async function visit(
  server: Server,
  path: string,
  cookie = '',
  hostname = host,
  extra = '',
) {
  const client = connection(server);
  const chunks: Buffer[] = [];
  client.on('data', data => chunks.push(data));
  client.write(
    `GET ${path} HTTP/1.1\r\nHost: ${hostname}\r\nConnection: close\r\nCookie: ${cookie}\r\n${extra}\r\n`,
  );
  await once(client, 'end');
  client.destroy();
  const raw = Buffer.concat(chunks).toString();
  return {
    raw,
    location: raw.match(/^Location: (.+)$/im)?.[1] ?? '',
    cookie: raw.match(/^Set-Cookie: ([^;]+)/im)?.[1] ?? '',
  };
}

function echoServer() {
  return createServer((req, res) => {
    res.setHeader('Set-Cookie', [
      '__Host-origin-preview=stolen',
      'bad=1; Domain=originpreview.example',
      'app=test; HttpOnly',
    ]);
    res.end(
      JSON.stringify({
        path: req.url,
        cookie: req.headers.cookie,
        host: req.headers.host,
      }),
    );
  });
}

function setup(sandbox = echoServer()) {
  const store = memoryStore();
  const active = vi.fn(async (): Promise<{ sandboxId: string } | null> => ({
    sandboxId: 'one',
  }));
  const connect = vi.fn(() => {
    const client = connection(sandbox);
    return Duplex.from({ readable: client, writable: client });
  });
  const server = createPreviewServer({
    config,
    active,
    store: async () => store,
    connect,
  });

  async function login() {
    const start = await visit(server, '/docs/page?q=1');
    expect(start.location).toMatch(
      /^https:\/\/origin.example\/preview\/[0-9a-f]{64}$/,
    );
    expect(start.raw).toContain('HttpOnly; SameSite=Lax; Max-Age=600; Secure');
    const id = start.location.split('/').pop()!;
    const owner = vi.fn(async () => true);
    const grant = await authorizePreview(
      store,
      config,
      id,
      'auth-session',
      owner,
    );
    expect(owner).toHaveBeenCalledWith(target);
    expect(
      await authorizePreview(store, config, id, 'auth-session', owner),
    ).toBeNull();
    return {
      path: grant!.location.slice(url.origin.length),
      verifier: start.cookie,
    };
  }

  async function grant() {
    const { path, verifier } = await login();
    const result = await visit(server, path, verifier);
    expect(result.location).toBe(url.origin + '/docs/page?q=1');
    return result.cookie;
  }
  return { server, sandbox, connect, active, store, login, grant };
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe('private previews', () => {
  it('validates the exact domain, project, and allowed port', () => {
    expect(parseTarget(host, config)).toEqual(target);
    for (const bad of [
      host + '.other',
      'x.' + host,
      'x-3000.localhost',
      'x-3000.' + host,
      'x-03000.originpreview.example',
    ]) {
      expect(parseTarget(bad, config)).toBeNull();
    }
    for (const port of [
      22, 2280, 2281, 2375, 5432, 9222, 9223, 22220, 22222, 65536,
    ]) {
      expect(() => previewOrigin({ ...target, port }, config)).toThrow();
    }
    vi.stubEnv('BETTER_AUTH_URL', 'https://origin.example');
    vi.stubEnv('PREVIEW_ORIGIN', 'https://preview.origin.example');
    expect(() => previewConfig()).toThrow();
  });

  it('binds the single-use code to the opening browser and port, keeping preview secrets out of the app', async () => {
    const { server, login, active, connect } = setup();
    const { path, verifier } = await login();
    expect((await visit(server, path)).raw).toContain('403 Forbidden');
    expect(
      (await visit(server, path, verifier, host.replace('3000', '3001'))).raw,
    ).toContain('403 Forbidden');
    const result = await visit(server, path, verifier);
    expect(result.location).toBe(url.origin + '/docs/page?q=1');
    expect((await visit(server, path, verifier)).raw).toContain(
      '403 Forbidden',
    );
    expect((await visit(server, '/docs/page?q=1')).location).toMatch(
      /\/preview\//,
    );
    expect(
      (await visit(server, '/', result.cookie, host.replace('3000', '3001')))
        .location,
    ).toMatch(/\/preview\//);
    expect(connect).not.toHaveBeenCalled();

    const response = await visit(
      server,
      '/docs/page?q=1',
      result.cookie +
        '; app=test; __Secure-better-auth.session_token=private; ' +
        verifier,
    );
    expect(response.raw).toContain(
      '{"path":"/docs/page?q=1","cookie":"app=test","host":"localhost:3000"}',
    );
    expect(response.cookie).toBe('app=test');
    expect(response.raw).not.toMatch(/origin-preview|bad=1/);
    expect(active).toHaveBeenCalledWith({ target, sessionId: 'auth-session' });
    expect(connect).toHaveBeenCalledWith(target);
  });

  it('bounds concurrent connections during a page load and keeps the port and path intact', async () => {
    const { server, grant, connect } = setup();
    const cookie = await grant();
    const pages = await Promise.all(
      Array.from({ length: 20 }, (_, i) =>
        visit(server, '/assets/' + i, cookie),
      ),
    );
    pages.forEach(({ raw }, i) =>
      expect(raw).toContain(`"path":"/assets/${i}"`),
    );
    expect(connect.mock.calls.length).toBeLessThanOrEqual(8);
  });

  it('denies unauthorized users, expired codes, unsafe origins and a revoked login', async () => {
    const { server, store, login, grant, active, connect } = setup();
    const start = await visit(server, '/');
    const id = start.location.split('/').pop()!;
    expect(
      await authorizePreview(store, config, id, 'other', async () => false),
    ).toBeNull();
    const { path, verifier } = await login();
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(Date.now() + 61000);
    expect((await visit(server, path, verifier)).raw).toContain(
      '403 Forbidden',
    );
    const cookie = await grant();
    expect(
      (
        await visit(
          server,
          '/',
          cookie,
          host,
          'Origin: https://other.example\r\nSec-Fetch-Mode: cors\r\n',
        )
      ).raw,
    ).toContain('403 Forbidden');
    active.mockResolvedValue(null);
    expect((await visit(server, '/', cookie)).location).toMatch(/\/preview\//);
    expect(connect).not.toHaveBeenCalled();
  });

  it('authenticates WebSocket upgrades, carries live reload traffic, and rejects cross-origin upgrades', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    const { server, sandbox, grant, connect, active } = setup();
    const cookie = await grant();
    const handshake = (origin: string, value: string) => {
      const client = connection(server);
      client.write(
        `GET /hmr HTTP/1.1\r\nHost: ${host}\r\nOrigin: ${origin}\r\nCookie: ${value}\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\r\n`,
      );
      return client;
    };
    expect(
      String(
        (await once(handshake('https://other.example', cookie), 'data'))[0],
      ),
    ).toMatch(/403/);
    expect(String((await once(handshake(url.origin, ''), 'data'))[0])).toMatch(
      /401/,
    );
    expect(connect).not.toHaveBeenCalled();
    sandbox.on('upgrade', (req, socket) => {
      expect(req.headers.cookie).toBeUndefined();
      socket.write(
        'HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\r\n',
      );
      socket.on('data', chunk => socket.write(chunk));
    });
    const client = handshake(url.origin, cookie);
    expect(String((await once(client, 'data'))[0])).toMatch(/101 Switching/);
    const frame = once(client, 'data');
    client.write('reload');
    expect(String((await frame)[0])).toBe('reload');
    const closed = once(client, 'end');
    active.mockResolvedValue(null);
    await vi.advanceTimersByTimeAsync(15_000);
    await closed;
  });
});

async function hostedSetup(sandbox = createServer()) {
  const { hostedPreview } = await import('./hosted');
  const { grant, store, active } = setup(sandbox);
  sandbox.listen(0, '127.0.0.1');
  await once(sandbox, 'listening');
  onTestFinished(() => {
    sandbox.close();
  });
  const { port } = sandbox.address() as { port: number };
  const upstream = new URL('http://127.0.0.1:' + port);
  const endpoint = vi.fn(async () => upstream);
  const serve = hostedPreview({
    config,
    endpoint,
    store: async () => store,
    active,
  });
  return { serve, grant, active, sandbox, upstream, endpoint };
}

it('forwards hosted live reload directly to the preview port after authentication', async () => {
  const { serve, grant, endpoint, sandbox } = await hostedSetup();
  const cookie = await grant();
  const upstream = new WebSocketServer({ server: sandbox });
  upstream.on('connection', (peer, req) => {
    peer.on('message', bytes =>
      peer.send([req.url, peer.protocol, req.headers.cookie, bytes].join('|')),
    );
  });
  const server = createServer();
  server.on('upgrade', (req, socket, head) => {
    vi.stubGlobal(Symbol.for('@vercel/request-context'), {
      get: () => ({ upgradeWebSocket: () => ({ req, socket, head }) }),
    });
    const headers = {
      host,
      origin: url.origin,
      'x-origin-path': '/hmr',
      cookie,
      upgrade: 'websocket',
    };
    void serve(new Request(url, { headers })).catch(error =>
      socket.destroy(error),
    );
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const { port } = server.address() as { port: number };
  const client = new WebSocket('ws://127.0.0.1:' + port, 'vite-hmr');
  try {
    await once(client, 'open');
    const reply = once(client, 'message', {
      signal: AbortSignal.timeout(2000),
    });
    client.send('reload');
    expect(String((await reply)[0])).toBe('/hmr|vite-hmr||reload');
    expect(endpoint).toHaveBeenCalledWith('one', target.port);
  } finally {
    client.terminate();
    for (const peer of upstream.clients) {
      peer.terminate();
    }
    upstream.close();
    server.close();
  }
});

it('serves Vercel preview requests with the same owner grant and strips platform headers', async () => {
  const { serve, grant, endpoint, sandbox, upstream } =
    await hostedSetup(echoServer());
  const visit = (headers: Record<string, string>) =>
    serve(
      new Request(url, {
        headers: { host, 'x-origin-path': '/assets/app.js?test=1', ...headers },
      }),
    );
  expect((await visit({ host: 'origin.example' })).status).toBe(404);
  expect((await visit({ 'sec-fetch-mode': 'cors' })).status).toBe(401);
  expect(endpoint).not.toHaveBeenCalled();
  const cookie = await grant();
  const seen = vi.fn();
  sandbox.on('request', req => seen(req.headers));
  const response = await visit({
    cookie,
    'x-vercel-oidc-token': 'private',
    'x-origin-control': 'private',
  });
  expect(await response.json()).toEqual({
    path: '/assets/app.js?test=1',
    host: upstream.host,
  });
  expect(seen.mock.calls[0][0]['x-daytona-skip-preview-warning']).toBe('true');
  expect(JSON.stringify(seen.mock.calls)).not.toContain('private');
  expect(response.headers.getSetCookie()).toEqual(['app=test; HttpOnly']);
  expect(response.headers.get('cache-control')).toBe('private, no-store');
});

it('shares an in-flight login check across preview assets but checks again after logout', async () => {
  const { serve, grant, active, endpoint } = await hostedSetup(echoServer());
  const cookie = await grant();
  const asset = (path: string, value = cookie) =>
    serve(
      new Request(url, {
        headers: {
          host,
          cookie: value,
          'x-origin-path': path,
          'sec-fetch-mode': 'cors',
        },
      }),
    );
  const pending = Promise.withResolvers<{ sandboxId: string }>();
  active.mockReturnValueOnce(pending.promise);
  const requests = Array.from({ length: 16 }, (_, i) =>
    asset(`/module-${i}.js`),
  );
  await vi.waitFor(() => expect(active).toHaveBeenCalledTimes(1));
  expect((await asset('/private.js', '')).status).toBe(401);
  expect(endpoint).not.toHaveBeenCalled();
  pending.resolve({ sandboxId: 'one' });
  const results = await Promise.all(
    requests.map(async request => (await request).json()),
  );
  expect(results.map(item => item.path)).toEqual(
    requests.map((_, i) => `/module-${i}.js`),
  );
  expect(active).toHaveBeenCalledTimes(1);
  active.mockResolvedValue(null);
  expect((await asset('/private.js')).status).toBe(401);
  expect(active).toHaveBeenCalledTimes(2);
});

it('streams writes to the app and keeps absolute redirects on the authenticated host', async () => {
  const { serve, grant, sandbox, upstream } = await hostedSetup();
  const received = vi.fn();
  sandbox.on('request', async (req, res) => {
    const chunks = [];
    for await (const chunk of req) {
      chunks.push(chunk);
    }
    received(
      req.method,
      req.url,
      Buffer.concat(chunks).toString(),
      req.headers.cookie,
    );
    res
      .writeHead(307, {
        location: 'https://' + upstream.host + '/next?q=1#done',
        link: '<https://' + upstream.host + '/main.js>; rel=preload',
      })
      .end();
  });
  const cookie = (await grant()) + '; app=test';
  const response = await serve(
    new Request(url, {
      method: 'POST',
      body: 'hello',
      headers: {
        host,
        cookie,
        origin: url.origin,
        'x-origin-path': '/write?test=1',
      },
    }),
  );
  expect(received).toHaveBeenCalledWith(
    'POST',
    '/write?test=1',
    'hello',
    'app=test',
  );
  expect(response.status).toBe(307);
  expect(response.headers.get('location')).toBe(url.origin + '/next?q=1#done');
  expect(response.headers.get('link')).toBe(
    '<' + url.origin + '/main.js>; rel=preload',
  );
  await response.text();
});
