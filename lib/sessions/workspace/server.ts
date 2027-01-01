// This entry point runs inside the untrusted workspace. No database, GitHub or provider keys belong here.
import {
  createServer,
  type IncomingMessage,
  type ServerResponse,
} from 'node:http';
import { connect } from 'node:net';
import { json as readJson } from 'node:stream/consumers';
import { browserTools, status } from './browser.ts';
import type { WorkspaceInputs } from '../controller';

type Command = {
  [K in keyof WorkspaceInputs]: { path: `/${K}`; body: WorkspaceInputs[K] };
}[keyof WorkspaceInputs];

const secret = process.env.ORIGIN_CONTROL;
delete process.env.ORIGIN_CONTROL;
if (!secret) {
  throw new Error('Missing workspace key');
}

async function handle(req: IncomingMessage, res: ServerResponse) {
  if (req.method !== 'POST' || req.headers['x-origin-control'] !== secret) {
    return res.writeHead(403).end();
  }
  const { path, body } = {
    path: req.url,
    body: await readJson(req),
  } as Command;
  const abort = new AbortController();
  res.once('close', () => abort.abort());
  const signal = abort.signal;
  function json(value: unknown) {
    res
      .writeHead(200, {
        'content-type': 'application/json',
        'cache-control': 'no-store',
      })
      .end(JSON.stringify(value ?? null));
  }
  switch (path) {
    case '/ready':
      if (body.version !== process.argv[3] && !status()) {
        server.close();
        return res.writeHead(409).end();
      }
      return json(true);
    case '/status':
      return json(status());
    case '/open':
      return json(await browserTools.open(body.url, signal));
    case '/console':
      return json(await browserTools.console(signal));
    case '/snapshot':
      return json(await browserTools.snapshot(signal));
    case '/screenshot':
      return json(await browserTools.screenshot({ ...body, signal }));
    case '/run':
      return json(
        await browserTools.run(body.script, { ...body.options, signal }),
      );
    case '/close':
      return json(await browserTools.close());
    default:
      return res.writeHead(404).end();
  }
}

const server = createServer((req, res) => {
  void handle(req, res).catch(error => {
    if (res.headersSent) {
      res.destroy();
      return;
    }
    res
      .writeHead(409, { 'content-type': 'text/plain' })
      .end(error instanceof Error ? error.message : 'Workspace command failed');
  });
});

// Docker publishes only the control port. CONNECT keeps application traffic separate
// from the authenticated request, including when the app upgrades to WebSocket.
if (process.argv.includes('--docker')) {
  server.on('connect', (req, socket, head) => {
    const port = Number(/^127\.0\.0\.1:(\d+)$/.exec(req.url ?? '')?.[1]);
    if (req.headers['x-origin-control'] !== secret || !port || port >= 32768) {
      socket.destroy();
      return;
    }
    const target = connect(port, '127.0.0.1', () => {
      socket.write('HTTP/1.1 200 Connection Established\r\n\r\n');
      if (head.length) {
        target.write(head);
      }
      socket.pipe(target).pipe(socket);
    });
    socket
      .on('error', () => target.destroy())
      .on('close', () => target.destroy());
    target
      .on('error', () => socket.destroy())
      .on('close', () => socket.destroy());
  });
}
server.listen(Number(process.argv[2]), '0.0.0.0');
