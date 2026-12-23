import "server-only";

import { createServer, type Server } from "node:net";
import { spawn } from "node:child_process";
import { sshArgs } from "./daytona";

const tunnels = new Map<string, Promise<{ server: Server; port: number }>>();

// Playwright connects to loopback. The debugging port stays private to the session.
export function remoteBrowserPort(name: string) {
  const current = tunnels.get(name);
  if (current) return current.then((value) => value.port);
  const pending = new Promise<{ server: Server; port: number }>((resolve, reject) => {
    const server = createServer((socket) => {
      socket.on("error", () => socket.destroy());
      void sshArgs(name, "exec socat STDIO TCP:127.0.0.1:9223")
        .then((args) => {
          if (socket.destroyed) return;
          const child = spawn("ssh", args, { stdio: ["pipe", "pipe", "ignore"] });
          child.on("error", () => socket.destroy());
          child.stdin.on("error", () => socket.destroy());
          child.stdout.on("error", () => socket.destroy());
          socket.once("close", () => child.kill());
          socket.pipe(child.stdin);
          child.stdout.pipe(socket);
        })
        .catch(() => socket.destroy());
    });
    server.unref();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      if (address && typeof address !== "string") resolve({ server, port: address.port });
      else reject(new Error("Cannot bind the browser connection."));
    });
  });
  tunnels.set(name, pending);
  void pending.catch(() => tunnels.delete(name));
  return pending.then((value) => value.port);
}

export function closeRemoteBrowserPort(name: string) {
  void tunnels
    .get(name)
    ?.then(({ server }) => server.close())
    .catch(() => undefined);
  tunnels.delete(name);
}
