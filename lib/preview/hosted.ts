import http from 'node:http';
import https from 'node:https';
import { Readable } from 'node:stream';
import type { ReadableStream as NodeReadableStream } from 'node:stream/web';

import { upgradeWebSocket } from '@vercel/functions';
import { WebSocket } from 'ws';

import type { PreviewDependencies } from './access';
import { createAuthorizer, previewResponse } from './proxy';
import { previewTiming } from './timing.server';

interface HostedDependencies extends PreviewDependencies {
  endpoint: (sandboxId: string, port: number) => Promise<URL>;
}

const agent = new https.Agent({
  keepAlive: true,
  maxSockets: 16,
  maxTotalSockets: 128,
  timeout: 30_000,
});
const unavailable = () =>
  new Response('Preview unavailable', {
    status: 502,
    headers: { 'cache-control': 'no-store' },
  });

function proxyWebSocket(
  endpoint: URL,
  path: string,
  headers: http.IncomingHttpHeaders,
  monitor: (close: () => void) => () => void,
) {
  // ws generates a fresh handshake. Never copy upgrade responses or cookies to the client.
  for (const key of Object.keys(headers)) {
    if (key.startsWith('sec-websocket-')) {
      delete headers[key];
    }
  }
  return upgradeWebSocket(client => {
    const remote = new WebSocket(
      endpoint.origin.replace(/^http/, 'ws') + path,
      client.protocol ? [client.protocol] : [],
      {
        headers,
        handshakeTimeout: 15_000,
        perMessageDeflate: false,
      },
    );
    const close = () => {
      client.terminate();
      remote.terminate();
    };
    const cleanup = monitor(close);
    client.pause();
    remote.once('open', () => client.resume());
    client.on('message', (bytes, binary) => remote.send(bytes, { binary }));
    remote.on('message', (bytes, binary) => client.send(bytes, { binary }));
    client.on('error', close).once('close', () => {
      cleanup();
      remote.terminate();
    });
    remote.on('error', close).once('close', () => client.close());
  });
}

function responseHeaders(
  input: http.IncomingHttpHeaders,
  endpoint: URL,
  url: URL,
) {
  const headers = new Headers();
  for (const [name, value] of Object.entries(input)) {
    if (value === undefined) {
      continue;
    }
    // Redirects and preload links can contain the private signed hostname.
    for (const part of Array.isArray(value) ? value : [value]) {
      headers.append(name, part.replaceAll(endpoint.host, url.host));
    }
  }
  return headers;
}

// Vercel owns the listener. Each invocation authorizes one request, including live reload.
export function hostedPreview(deps: HostedDependencies) {
  const authorize = createAuthorizer(deps);
  return async function serve(req: Request) {
    const start = performance.now();
    const headers = Object.fromEntries(req.headers);
    const upgrade = headers.upgrade?.toLowerCase() === 'websocket';
    const result = await authorize(
      { headers, method: req.method, url: headers['x-origin-path'] },
      upgrade,
    );
    if ('status' in result) {
      return new Response(result.text, {
        status: result.status,
        headers: { 'cache-control': 'no-store' },
      });
    }
    if ('location' in result) {
      const response = new Response(null, {
        status: 303,
        headers: {
          location: result.location,
          'cache-control': 'private, no-store',
          'referrer-policy': 'no-referrer',
        },
      });
      for (const cookie of result.cookies) {
        response.headers.append('set-cookie', cookie);
      }
      return response;
    }
    const { target, path, url, monitor, headers: out } = result;
    if (!result.sandboxId) {
      return unavailable();
    }
    const authorized = performance.now();
    const endpoint = await deps
      .endpoint(result.sandboxId, target.port)
      .catch(() => null);
    if (!endpoint) {
      return unavailable();
    }
    // Daytona routes by host. Keep the browser on the authenticated Origin host.
    out.host = endpoint.host;
    out['x-daytona-skip-preview-warning'] = 'true';
    if (upgrade) {
      return proxyWebSocket(endpoint, path, out, monitor);
    }

    const located = performance.now();
    let socketAt = located;
    return new Promise<Response>(resolve => {
      const fail = () => resolve(unavailable());
      const secure = endpoint.protocol === 'https:';
      const upstream = (secure ? https : http).request(
        endpoint,
        {
          method: req.method,
          path,
          headers: out,
          agent: secure ? agent : undefined,
          signal: req.signal,
        },
        response => {
          clearTimeout(timeout);
          try {
            const output = previewResponse(response, result);
            const headers = responseHeaders(output.headers, endpoint, url);
            headers.set(
              'server-timing',
              previewTiming(req, target, 'page', {
                auth: authorized - start,
                endpoint: located - authorized,
                socketWait: socketAt - located,
                upstream: performance.now() - socketAt,
              }),
            );
            const status = response.statusCode ?? 502;
            const empty =
              req.method === 'HEAD' || [204, 205, 304].includes(status);
            if (empty) {
              response.resume();
            }
            resolve(
              new Response(
                empty
                  ? null
                  : (Readable.toWeb(output.body) as ReadableStream<Uint8Array>),
                {
                  status,
                  headers,
                },
              ),
            );
          } catch {
            response.destroy();
            fail();
          }
        },
      );
      upstream.once('socket', () => {
        socketAt = performance.now();
      });
      const timeout = setTimeout(
        () => upstream.destroy(new Error('Preview timed out')),
        60_000,
      );
      const cleanup = monitor(() => upstream.destroy());
      upstream.once('close', () => {
        clearTimeout(timeout);
        cleanup();
      });
      upstream.on('error', fail);
      if (req.body) {
        Readable.fromWeb(req.body as NodeReadableStream<Uint8Array>)
          .on('error', () => upstream.destroy())
          .pipe(upstream);
      } else {
        upstream.end();
      }
    });
  };
}
