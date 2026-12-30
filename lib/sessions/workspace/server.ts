// This entry point runs inside the untrusted workspace. No database, GitHub or provider keys belong here.
import { spawn } from "node:child_process";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { connect } from "node:net";
import { browserTools, ensureBrowser, handleUserBrowserAction, status, subscribeBrowser } from "./browser.ts";
import { runProcess } from "./process.ts";
import {
  createTerminal,
  getTerminal,
  listTerminals,
  resizeTerminal,
  subscribeTerminal,
} from "./terminals.ts";

const secret = process.env.ORIGIN_CONTROL;
delete process.env.ORIGIN_CONTROL;
if (!secret) {
  throw new Error("Missing workspace key");
}

function events(res: ServerResponse, subscribe: (send: (chunk: string) => void) => () => void) {
  res.writeHead(200, {
    "content-type": "text/event-stream",
    "cache-control": "no-store, no-transform",
    "x-accel-buffering": "no",
  });
  res.write("retry: 500\n\n");
  const unsubscribe = subscribe((chunk) => {
    if (res.writableLength > 2 * 1024 * 1024) {
      res.destroy();
    } else {
      res.write(chunk);
    }
  });
  const heartbeat = setInterval(() => res.write(": keep-alive\n\n"), 15000);
  // End gracefully before the hosting function times out. EventSource reconnects with its cursor.
  const rotate = setTimeout(() => res.end(), 240_000);
  res.once("close", () => {
    clearTimeout(rotate);
    clearInterval(heartbeat);
    unsubscribe();
  });
}

async function handle(req: IncomingMessage, res: ServerResponse) {
  if (req.method !== "POST" || req.headers["x-origin-control"] !== secret) {
    return res.writeHead(403).end();
  }
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    chunks.push(chunk);
  }
  const body = JSON.parse(Buffer.concat(chunks).toString());
  const abort = new AbortController();
  res.once("close", () => abort.abort());
  const signal = abort.signal;
  function json(value: unknown) {
    res
      .writeHead(200, { "content-type": "application/json", "cache-control": "no-store" })
      .end(JSON.stringify(value ?? null));
  }
  switch (req.url) {
    case "/exec":
      return json(
        await runProcess("bash", ["-c", body.script], {
          ...body.options,
          signal,
          stdin: body.stdin === undefined ? undefined : Buffer.from(body.stdin, "base64"),
        }),
      );
    case "/bundle": {
      const child = spawn("bash", ["-c", body.command], {
        stdio: ["ignore", "pipe", "ignore"],
        signal,
        timeout: 600000,
      });
      child.on("error", () => res.destroy());
      child.stdout.pipe(res, { end: false });
      child.on("close", (code) => (code === 0 ? res.end() : res.destroy()));
      return;
    }
    case "/terminals":
      return json(listTerminals());
    case "/create":
      return json(createTerminal(body));
    case "/terminal": {
      const terminal = getTerminal(body.id);
      if (!terminal) {
        return res.writeHead(404).end();
      }
      if (body.close) {
        terminal.process.kill("SIGTERM");
      } else if (body.resize) {
        await resizeTerminal(terminal, body.resize);
      } else if (body.input !== undefined) {
        terminal.process.stdin.write(body.input);
      } else {
        return events(res, (send) =>
          subscribeTerminal(terminal, body.after, (event) => {
            if (event.type === "output") {
              return send(`id: ${event.sequence}\ndata: ${event.data.toString("base64")}\n\n`);
            }
            send(`event: exit\ndata: ${event.code ?? ""}\n\n`);
            res.end();
          }),
        );
      }
      return json(null);
    }
    case "/status":
      return json(status());
    case "/action":
      return json(await handleUserBrowserAction(body));
    case "/watch": {
      const session = await ensureBrowser(signal);
      return events(res, (send) =>
        subscribeBrowser(session, body.initialUrl, (event) => {
          send(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`);
          if (event.type === "closed") {
            res.end();
          }
        }),
      );
    }
    case "/open":
      return json(await browserTools.open(body.url, signal));
    case "/preview":
      return json(await browserTools.preview(body, signal));
    case "/console":
      return json(await browserTools.console(signal));
    case "/snapshot":
      return json(await browserTools.snapshot(signal));
    case "/screenshot":
      return json(await browserTools.screenshot({ ...body, signal }));
    case "/run":
      return json(await browserTools.run(body.script, { ...body.options, signal }));
    case "/close":
      return json(await browserTools.close());
    default:
      return res.writeHead(404).end();
  }
}

const server = createServer((req, res) => {
  void handle(req, res).catch((error) => {
    if (res.headersSent) {
      return res.destroy();
    }
    res
      .writeHead(409, { "content-type": "text/plain" })
      .end(error instanceof Error ? error.message : "Workspace command failed");
  });
});

// Docker publishes only the control port. CONNECT keeps application traffic separate
// from the authenticated request, including when the app upgrades to WebSocket.
server.on("connect", (req, socket, head) => {
  const port = Number(/^127\.0\.0\.1:(\d+)$/.exec(req.url ?? "")?.[1]);
  if (req.headers["x-origin-control"] !== secret || !port || port >= 32768) {
    return socket.destroy();
  }
  const target = connect(port, "127.0.0.1", () => {
    socket.write("HTTP/1.1 200 Connection Established\r\n\r\n");
    if (head.length) {
      target.write(head);
    }
    socket.pipe(target).pipe(socket);
  });
  socket.on("error", () => target.destroy()).on("close", () => target.destroy());
  target.on("error", () => socket.destroy()).on("close", () => socket.destroy());
});
server.listen(Number(process.argv[2]), "0.0.0.0");
