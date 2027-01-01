import { readFileSync } from 'node:fs';
import {
  Agent,
  createServer,
  request,
  STATUS_CODES,
  type IncomingHttpHeaders,
  type IncomingMessage,
  type ServerResponse,
} from 'node:http';
import { join } from 'node:path';
import { duplexPair, Readable, pipeline, type Duplex } from 'node:stream';
import { createWebSocketStream, WebSocketServer } from 'ws';

import {
  beginPreview,
  CALLBACK_PATH,
  createGrantCheck,
  previewCookies,
  redeemPreview,
  type Grant,
  type PreviewDependencies,
} from './access';
import {
  parseTarget,
  previewOrigin,
  workspacePort,
  type Target,
} from './target';

interface LocalDependencies extends PreviewDependencies {
  connect: (target: Target) => Duplex | Promise<Duplex>;
}

const RESTRICTED_HEADERS = new Set([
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
const RESERVED_COOKIE =
  /^(?:(?:__Host-)?origin-preview(?:-verifier|-frame)?|(?:__Secure-)?origin\..+)$/i;

type PreviewRequest = Pick<IncomingMessage, 'headers' | 'url' | 'method'>;

function filteredHeaders(input: IncomingHttpHeaders) {
  const headers = { ...input };
  const hop = new Set(input.connection?.toLowerCase().split(/\s*,\s*/));
  for (const key of Object.keys(headers)) {
    if (
      RESTRICTED_HEADERS.has(key) ||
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

function cookieValue(cookies: string[], name: string) {
  return (
    cookies.find(part => part.startsWith(name + '='))?.slice(name.length + 1) ??
    ''
  );
}

function upstreamHeaders(
  req: PreviewRequest,
  requestCookies: string[],
  target: Target,
  url: URL,
  websocket: boolean,
) {
  const headers = filteredHeaders(req.headers);
  const cookies = requestCookies.filter(
    part => !RESERVED_COOKIE.test(part.split('=')[0].trim()),
  );
  if (cookies.length) {
    headers.cookie = cookies.join('; ');
  } else {
    delete headers.cookie;
  }
  headers.host = `localhost:${target.port}`;
  // Workspace apps validate their own localhost origin on form submissions.
  headers['x-forwarded-host'] = headers.host;
  headers['x-forwarded-proto'] = 'http';
  if (headers.origin === url.origin) {
    headers.origin = `http://${headers.host}`;
  }
  if (headers.referer?.startsWith(url.origin + '/')) {
    headers.referer =
      `http://${headers.host}` + headers.referer.slice(url.origin.length);
  }
  if (websocket) {
    headers.connection = 'Upgrade';
    headers.upgrade = 'websocket';
  }
  return headers;
}

let bridge: string;
async function* embeddedHtml(response: IncomingMessage, app: string) {
  bridge ??= readFileSync(join(process.cwd(), 'lib/preview/bridge.js'), 'utf8');
  const script = Buffer.from(`<script data-parent="${app}">${bridge}</script>`);
  // Preserve standards mode and stream the rest of the document unchanged.
  let prefix = Buffer.alloc(0);
  for await (const chunk of response) {
    prefix = Buffer.concat([prefix, chunk]);
    const html = prefix.toString('latin1');
    const head = /<head(?:\s[^>]*)?>/i.exec(html);
    if (!head && prefix.length < 4096 && !/<(?:body|script)\b/i.test(html)) {
      continue;
    }
    const offset = head
      ? head.index + head[0].length
      : (html.match(/^\s*<!doctype[^>]*>/i)?.[0].length ?? 0);
    yield prefix.subarray(0, offset);
    yield script;
    yield prefix.subarray(offset);
    yield* response;
    return;
  }
  yield prefix;
  yield script;
}

function appCookies(cookies: string[], host: string, partitioned: boolean) {
  return cookies.flatMap(cookie => {
    const [pair, ...attributes] = cookie.split(/;\s*/);
    if (RESERVED_COOKIE.test(pair.split('=')[0].trim())) {
      return [];
    }
    const parts = [pair];
    for (const attribute of attributes) {
      const [name, value] = attribute
        .trim()
        .toLowerCase()
        .split(/\s*=\s*/);
      if (name === 'domain') {
        // Local app cookies become host-only. Never permit cookies on sibling previews.
        if (
          ![host, 'localhost', '127.0.0.1', '0.0.0.0'].includes(
            value?.replace(/^\./, ''),
          )
        ) {
          return [];
        }
      } else if (
        !partitioned ||
        !['samesite', 'secure', 'partitioned'].includes(name)
      ) {
        parts.push(attribute);
      }
    }
    if (partitioned) {
      parts.push('Secure', 'SameSite=None', 'Partitioned');
    }
    return parts.join('; ');
  });
}

export function previewResponse(
  response: IncomingMessage,
  {
    url,
    target,
    frameParent,
    partitioned,
  }: {
    url: URL;
    target: Target;
    frameParent?: string;
    partitioned: boolean;
  },
) {
  const headers = filteredHeaders(response.headers);
  if (headers['set-cookie']) {
    headers['set-cookie'] = appCookies(
      headers['set-cookie'],
      url.hostname,
      partitioned,
    );
  }
  delete headers['clear-site-data'];
  delete headers['alt-svc'];
  delete headers['access-control-allow-origin'];
  delete headers['access-control-allow-credentials'];
  headers['cache-control'] = 'private, no-store';
  headers['referrer-policy'] = 'same-origin';
  let body: Readable = response;
  if (frameParent) {
    delete headers['x-frame-options'];
    headers['content-security-policy'] = [
      headers['content-security-policy'],
      'frame-ancestors ' + frameParent,
    ]
      .filter(Boolean)
      .join(', ');
    if (
      /^text\/html\b/i.test(headers['content-type'] ?? '') &&
      !headers['content-encoding'] &&
      ![204, 205, 304].includes(response.statusCode ?? 0)
    ) {
      delete headers['content-length'];
      delete headers.etag;
      body = Readable.from(embeddedHtml(response, frameParent), {
        objectMode: false,
      });
    }
  } else {
    headers['x-frame-options'] = 'DENY';
  }
  const location = headers.location;
  const redirect = location && URL.parse(location, url);
  if (redirect && workspacePort(redirect) === target.port) {
    headers.location =
      url.origin + redirect.pathname + redirect.search + redirect.hash;
  }
  return { headers, body };
}

interface Upgrade {
  socket: Duplex;
  head: Buffer;
}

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

function monitorAccess(
  check: () => ReturnType<PreviewDependencies['active']>,
  sandboxId: string | null,
  close: () => void,
) {
  const timer = setInterval(async () => {
    const current = await check().catch(() => null);
    if (current?.sandboxId !== sandboxId) {
      clearInterval(timer);
      close();
    }
  }, 15_000);
  return () => clearInterval(timer);
}

export function createAuthorizer(deps: PreviewDependencies) {
  const { config } = deps;
  const cookies = previewCookies(config);
  const checkGrant = createGrantCheck(deps);
  const fail = (status: number, text: string) => ({ status, text });

  return async function authorize(req: PreviewRequest, upgrade: boolean) {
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
    const { origin } = req.headers;
    const mode = req.headers['sec-fetch-mode'];
    const site = req.headers['sec-fetch-site'];
    const navigation =
      !upgrade && req.method === 'GET' && (!mode || mode === 'navigate');
    const framed = req.headers['sec-fetch-dest'] === 'iframe';
    const invalidUpgrade =
      upgrade &&
      (req.headers.upgrade?.toLowerCase() !== 'websocket' ||
        origin !== url.origin);
    const foreignRequest =
      (origin && origin !== url.origin) ||
      site === 'same-site' ||
      site === 'cross-site';
    if (
      invalidUpgrade ||
      (!navigation && foreignRequest) ||
      req.headers['service-worker']
    ) {
      return fail(403, 'Open the preview in its own tab.');
    }

    const requestCookies = (req.headers.cookie ?? '')
      .split(';')
      .map(part => part.trim())
      .filter(Boolean);
    if (url.pathname === CALLBACK_PATH) {
      if (!navigation) {
        return fail(403, 'Invalid authorization.');
      }
      const result = await redeemPreview(
        await deps.store(),
        config,
        target,
        framed ? 'frame' : cookieValue(requestCookies, cookies.verifier),
        url.searchParams.get('code') ?? '',
      );
      if (!result) {
        return fail(
          403,
          'This authorization expired. Reopen the preview from Origin.',
        );
      }
      return result;
    }

    const frameKey = cookieValue(requestCookies, cookies.frame);
    const key = framed
      ? frameKey
      : cookieValue(requestCookies, cookies.grant) || frameKey;
    const allowed = () => checkGrant(target, key);
    const project = await allowed();
    if (!project) {
      if (!navigation || framed) {
        return fail(401, 'Sign in to Origin to open this preview.');
      }
      return beginPreview(await deps.store(), config, target, path);
    }

    const { sandboxId } = project;
    const headers = upstreamHeaders(req, requestCookies, target, url, upgrade);
    if (framed) {
      headers['accept-encoding'] = 'identity';
      delete headers['if-none-match'];
      delete headers['if-modified-since'];
    }
    return {
      target,
      sandboxId,
      path,
      url,
      monitor: (close: () => void) => monitorAccess(allowed, sandboxId, close),
      headers,
      partitioned: key === frameKey,
      frameParent: framed ? config.app.origin : undefined,
    };
  };
}

function previewAgent(deps: LocalDependencies) {
  // Node queues requests per project and port while Docker connects.
  const agent = new Agent({ maxSockets: 8, keepAlive: false });
  agent.createConnection = options => {
    // Reserve the agent slot synchronously, including while the workspace connects.
    const [bridge, tunnel] = duplexPair();
    bridge.once('close', () => tunnel.destroy());
    const connection = deps.connect({
      projectId: options.host!,
      port: Number(options.port),
    });
    void Promise.resolve(connection).then(
      socket => {
        socket.on('error', () => bridge.destroy());
        if (bridge.destroyed) {
          socket.destroy();
          return;
        }
        bridge.once('close', () => socket.destroy());
        socket.once('close', () => tunnel.end());
        tunnel.pipe(socket).pipe(tunnel);
      },
      error => bridge.destroy(error),
    );
    return bridge;
  };

  return agent;
}

export function createPreviewServer(deps: LocalDependencies) {
  const agent = previewAgent(deps);
  const authorize = createAuthorizer(deps);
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

    try {
      const access = await authorize(req, !!upgrade);
      if ('status' in access) {
        return fail(access.status, access.text);
      }
      if ('location' in access) {
        return res
          ?.writeHead(303, {
            location: access.location,
            'set-cookie': access.cookies,
            'cache-control': 'private, no-store',
            'referrer-policy': 'no-referrer',
          })
          .end();
      }
      const { target, path, monitor, headers } = access;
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
        const output = previewResponse(response, access);
        res.writeHead(response.statusCode ?? 502, output.headers);
        output.body.on('error', () => res.destroy()).pipe(res);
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

  const desktop = new WebSocketServer({ noServer: true });
  async function viewDesktop(req: IncomingMessage, upgrade: Upgrade) {
    const ticket = /^\/desktop\/([a-f0-9-]{36})$/.exec(req.url ?? '')?.[1];
    if (!ticket || req.headers.origin !== deps.config.app.origin) {
      return rejectUpgrade(upgrade, 403);
    }
    const store = await deps.store();
    const raw = await store.getDel('desktop:' + ticket);
    const grant: Grant | null = raw ? JSON.parse(raw) : null;
    if (!grant || grant.target.port !== 5900) {
      return rejectUpgrade(upgrade, 403);
    }
    const project = await deps.active(grant);
    if (!project) {
      return rejectUpgrade(upgrade, 403);
    }
    const remote = await deps.connect(grant.target);
    if (upgrade.socket.destroyed) {
      return remote.destroy();
    }
    const stopMonitoring = monitorAccess(
      () => deps.active(grant),
      project.sandboxId,
      () => upgrade.socket.destroy(),
    );
    upgrade.socket.once('close', () => {
      stopMonitoring();
      remote.destroy();
    });
    desktop.handleUpgrade(req, upgrade.socket, upgrade.head, client => {
      const stream = createWebSocketStream(client);
      pipeline(stream, remote, stream, () => client.terminate());
    });
  }

  const server = createServer((req, res) => void serve(req, res));
  server.on('upgrade', (req, socket, head) => {
    socket.on('error', () => socket.destroy());
    if (req.headers.host === deps.config.domain.host) {
      void viewDesktop(req, { socket, head }).catch(() => socket.destroy());
    } else {
      void serve(req, undefined, { socket, head });
    }
  });
  return server;
}
