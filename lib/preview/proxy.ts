import {
  Agent,
  createServer,
  request,
  STATUS_CODES,
  type IncomingHttpHeaders,
  type IncomingMessage,
  type ServerResponse,
} from 'node:http';
import { Duplex, PassThrough } from 'node:stream';

import {
  beginPreview,
  callbackPath,
  previewCookies,
  readGrant,
  redeemPreview,
  type Grant,
  type PreviewStore,
} from './access.ts';
import {
  parseTarget,
  previewOrigin,
  workspacePort,
  type PreviewConfig,
  type Target,
} from './target.ts';

export type Dependencies = {
  config: PreviewConfig;
  store: () => Promise<PreviewStore>;
  active: (grant: Grant) => Promise<{ sandboxId: string | null } | null>;
};

type LocalDependencies = Dependencies & {
  connect: (target: Target) => Duplex | Promise<Duplex>;
};

const restricted = new Set([
  'connection',
  'keep-alive',
  'proxy-authenticate',
  'proxy-authorization',
  'te',
  'trailer',
  'transfer-encoding',
  'upgrade',
  'forwarded',
  'cdn-cache-control',
  'vercel-cdn-cache-control',
  'x-real-ip',
]);
const reservedCookie =
  /^(?:(?:__Host-)?origin-preview(?:-verifier)?|(?:__Secure-)?better-auth\.session_(?:token|data)(?:\.\d+)?)$/i;

type PreviewRequest = Pick<IncomingMessage, 'headers' | 'url' | 'method'>;

function filteredHeaders(input: IncomingHttpHeaders) {
  const headers = { ...input };
  const hop = new Set(input.connection?.toLowerCase().split(/\s*,\s*/));
  for (const key of Object.keys(headers)) {
    if (
      restricted.has(key) ||
      hop.has(key) ||
      /^(x-forwarded-|x-vercel-|x-middleware-|x-nextjs-|x-origin-|x-daytona-|next-router-|next-action$|rsc$)/i.test(
        key,
      )
    ) {
      delete headers[key];
    }
  }
  return headers;
}

function cookiesOf(req: PreviewRequest) {
  return (req.headers.cookie ?? '')
    .split(';')
    .map(part => part.trim())
    .filter(Boolean);
}

function cookieValue(req: PreviewRequest, name: string) {
  return (
    cookiesOf(req)
      .find(part => part.startsWith(name + '='))
      ?.slice(name.length + 1) ?? ''
  );
}

function upstreamHeaders(
  req: PreviewRequest,
  target: Target,
  url: URL,
  websocket: boolean,
) {
  const headers = filteredHeaders(req.headers);
  const cookies = cookiesOf(req).filter(
    part => !reservedCookie.test(part.split('=')[0].trim()),
  );
  if (cookies.length) {
    headers.cookie = cookies.join('; ');
  } else {
    delete headers.cookie;
  }
  headers.host = `localhost:${target.port}`;
  headers['x-forwarded-host'] = url.host;
  headers['x-forwarded-proto'] = url.protocol.slice(0, -1);
  if (websocket) {
    headers.connection = 'Upgrade';
    headers.upgrade = 'websocket';
  }
  return headers;
}

export function browserHeaders(
  input: IncomingHttpHeaders,
  url: URL,
  port: number,
) {
  const headers = filteredHeaders(input);
  // A preview may manage its own app cookies, never proxy cookies or cookies on sibling hosts.
  if (headers['set-cookie']) {
    headers['set-cookie'] = headers['set-cookie'].filter(
      cookie =>
        !reservedCookie.test(cookie.split('=')[0].trim()) &&
        !/;\s*domain\s*=/i.test(cookie),
    );
  }
  delete headers['clear-site-data'];
  delete headers['alt-svc'];
  delete headers['access-control-allow-origin'];
  delete headers['access-control-allow-credentials'];
  headers['cache-control'] = 'private, no-store';
  headers['referrer-policy'] = 'no-referrer';
  headers['x-frame-options'] = 'DENY';
  const location = headers.location;
  const redirect = location && URL.parse(location, url);
  if (redirect && workspacePort(redirect) === port) {
    headers.location =
      url.origin + redirect.pathname + redirect.search + redirect.hash;
  }
  return headers;
}

type Upgrade = { socket: Duplex; head: Buffer };

function rejectUpgrade({ socket }: Upgrade, status: number) {
  socket.end(
    `HTTP/1.1 ${status} ${STATUS_CODES[status]}\r\nConnection: close\r\n\r\n`,
  );
}

// Only copy the handshake headers. In particular, never return a sandbox's Set-Cookie on upgrade.
function tunnel(
  client: Upgrade,
  response: IncomingMessage,
  remote: Duplex,
  head: Buffer,
) {
  const { socket } = client;
  const headers = [
    'HTTP/1.1 101 Switching Protocols',
    'Connection: Upgrade',
    'Upgrade: websocket',
  ];
  for (const key of [
    'sec-websocket-accept',
    'sec-websocket-protocol',
    'sec-websocket-extensions',
  ]) {
    if (response.headers[key]) {
      headers.push(`${key}: ${response.headers[key]}`);
    }
  }
  socket.write(headers.join('\r\n') + '\r\n\r\n');
  if (head.length) {
    socket.write(head);
  }
  if (client.head.length) {
    remote.write(client.head);
  }
  remote
    .on('error', () => socket.destroy())
    .on('close', () => socket.destroy());
  socket.once('close', () => remote.destroy());
  remote.pipe(socket).pipe(remote);
}

export async function authorizeRequest(
  deps: Dependencies,
  req: PreviewRequest,
  upgrade: boolean,
) {
  const { config } = deps;
  const cookies = previewCookies(config);
  const fail = (status: number, text: string) => ({ status, text });
  const redirect = (location: string, values: string[]) => ({
    location,
    values,
  });
  const target = parseTarget(req.headers.host ?? '', config);
  const path = req.url ?? '';
  if (
    !target ||
    !path.startsWith('/') ||
    path.startsWith('//') ||
    path.includes('\\')
  ) {
    return fail(404, 'Invalid preview.');
  }
  if (path.length > 8192) {
    return fail(414, 'Preview URL too long.');
  }
  const url = new URL(previewOrigin(target, config) + path);
  const navigation =
    !upgrade &&
    req.method === 'GET' &&
    (!req.headers['sec-fetch-mode'] ||
      req.headers['sec-fetch-mode'] === 'navigate');
  if (
    (upgrade &&
      (req.headers.upgrade?.toLowerCase() !== 'websocket' ||
        req.headers.origin !== url.origin)) ||
    (!navigation && req.headers.origin && req.headers.origin !== url.origin) ||
    (!navigation &&
      ['same-site', 'cross-site'].includes(
        String(req.headers['sec-fetch-site']),
      )) ||
    req.headers['service-worker'] ||
    req.headers['sec-fetch-dest'] === 'iframe'
  ) {
    return fail(403, 'Open the preview in its own tab.');
  }

  const store = await deps.store();
  if (url.pathname === callbackPath) {
    if (!navigation) {
      return fail(403, 'Invalid authorization.');
    }
    const result = await redeemPreview(
      store,
      config,
      target,
      cookieValue(req, cookies.verifier),
      url.searchParams.get('code') ?? '',
    );
    if (!result) {
      return fail(
        403,
        'This authorization expired. Reopen the preview from Origin.',
      );
    }
    return redirect(result.location, result.cookies);
  }

  const key = cookieValue(req, cookies.grant);
  const allowed = async () => {
    const grant = await readGrant(store, config, target, key);
    return grant && (await deps.active(grant));
  };
  const project = await allowed();
  if (!project) {
    if (!navigation) {
      return fail(401, 'Sign in to Origin to open this preview.');
    }
    const challenge = await beginPreview(store, config, target, path);
    return redirect(challenge.location, [challenge.cookie]);
  }

  const { sandboxId } = project;
  // A stream or live reload connection can outlast the original login.
  function monitor(close: () => void) {
    const timer = setInterval(async () => {
      const current = await allowed().catch(() => null);
      if (current?.sandboxId !== sandboxId) {
        close();
      }
    }, 15_000);
    return () => clearInterval(timer);
  }
  return {
    target,
    sandboxId,
    path,
    url,
    monitor,
    headers: upstreamHeaders(req, target, url, upgrade),
  };
}

function previewAgent(deps: LocalDependencies) {
  // Limit simultaneous connections per project and port during asset bursts. The agent
  // keys its queue by host and port and reuses a connection while requests are pending.
  const agent = new Agent({ maxSockets: 8, keepAlive: false });
  agent.createConnection = options => {
    // Reserve the agent slot synchronously, including while the workspace connects.
    const input = new PassThrough();
    const output = new PassThrough();
    const bridge = Duplex.from({ readable: output, writable: input });
    bridge.on('error', () => bridge.destroy());
    const connection = deps.connect({
      projectId: options.host!,
      port: Number(options.port),
    });
    void Promise.resolve(connection).then(
      socket => {
        socket.on('error', () => bridge.destroy());
        if (bridge.destroyed) {
          return socket.destroy();
        }
        bridge.once('close', () => socket.destroy());
        socket.once('close', () => output.end());
        input.pipe(socket).pipe(output);
      },
      error => bridge.destroy(error),
    );
    return bridge;
  };

  return agent;
}

export function createPreviewServer(deps: LocalDependencies) {
  const agent = previewAgent(deps);
  async function serve(
    req: IncomingMessage,
    res?: ServerResponse,
    upgrade?: Upgrade,
  ) {
    const fail = (status: number, text: string) => {
      if (upgrade) {
        return rejectUpgrade(upgrade, status);
      }
      if (res?.headersSent) {
        return res.destroy();
      }
      res
        ?.writeHead(status, {
          'Content-Type': 'text/plain; charset=utf-8',
          'Cache-Control': 'no-store',
        })
        .end(text);
    };
    const redirect = (location: string, values: string[]) =>
      res
        ?.writeHead(303, {
          Location: location,
          'Set-Cookie': values,
          'Cache-Control': 'private, no-store',
          'Referrer-Policy': 'no-referrer',
        })
        .end();

    try {
      const access = await authorizeRequest(deps, req, !!upgrade);
      if ('status' in access) {
        return fail(access.status, access.text);
      }
      if ('location' in access) {
        return redirect(access.location, access.values);
      }
      const { target, path, url, monitor, headers } = access;
      const client = upgrade?.socket ?? res!;
      if (client.destroyed) {
        return;
      }
      const upstream = request({
        agent,
        host: target.projectId,
        port: target.port,
        method: req.method,
        path,
        headers,
      });
      const timeout = setTimeout(
        () => upstream.destroy(new Error('Preview timed out')),
        60_000,
      );
      const stopMonitoring = monitor(() => client.destroy());
      client.once('close', () => {
        clearTimeout(timeout);
        stopMonitoring();
        if (!res?.writableFinished) {
          upstream.destroy();
        }
      });
      upstream.on('error', () => {
        if (!client.destroyed) {
          fail(
            502,
            'The preview server is unavailable. Check that it is running in Origin.',
          );
        }
      });
      upstream.on('response', response => {
        clearTimeout(timeout);
        if (!res) {
          response.destroy();
          return fail(502, 'WebSocket upgrade failed.');
        }
        response.on('error', () => res.destroy());
        res.writeHead(
          response.statusCode ?? 502,
          browserHeaders(response.headers, url, target.port),
        );
        response.pipe(res);
      });
      upstream.on('upgrade', (response, remote, head) => {
        clearTimeout(timeout);
        if (!upgrade || response.statusCode !== 101 || client.destroyed) {
          remote.destroy();
          return fail(502, 'Invalid WebSocket response.');
        }
        tunnel(upgrade, response, remote, head);
      });
      if (upgrade) {
        upstream.end();
      } else {
        req.pipe(upstream);
      }
    } catch {
      fail(503, 'Preview unavailable. Try again from Origin.');
    }
  }

  const server = createServer((req, res) => void serve(req, res));
  server.on('upgrade', (req, socket, head) => {
    socket.on('error', () => socket.destroy());
    void serve(req, undefined, { socket, head });
  });
  return server;
}
