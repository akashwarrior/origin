import { spawn } from "node:child_process";
import { Duplex } from "node:stream";
import { sshArgs, usesDaytona } from "../sessions/daytona.ts";
import prisma from "../prisma.ts";
import { previewStore } from "./redis.ts";
import { createPreviewServer } from "./proxy.ts";
import { previewConfig, type Target } from "./target.ts";

// The proxy is the only listener. Each authorized connection goes directly into that project's
// network namespace. No unauthenticated loopback server or published Docker port is needed.
async function machineConnection({ projectId, port }: Target) {
  const name = `agent-session-${projectId}`;
  const remote = usesDaytona();
  const args = remote
    ? await sshArgs(name, `exec socat STDIO TCP:127.0.0.1:${port}`)
    : ["exec", "-i", name, "socat", "STDIO", `TCP:127.0.0.1:${port}`];
  const child = spawn(remote ? "ssh" : "docker", args, { stdio: ["pipe", "pipe", "ignore"] });
  const socket = Duplex.from({ readable: child.stdout, writable: child.stdin });
  socket.allowHalfOpen = false;
  child.once("error", (err) => socket.destroy(err));
  socket.once("close", () => {
    if (child.exitCode === null) child.kill();
  });
  return socket;
}

export function startPreviewService() {
  const config = previewConfig();
  const port = Number(process.env.PREVIEW_PORT || config.domain.port || 3101);
  const server = createPreviewServer({
    config,
    store: previewStore,
    connect: machineConnection,
    async active({ sessionId, target }) {
      // Checking the original login also invalidates grants after logout and password resets.
      const session = await prisma.session.findFirst({
        where: {
          id: sessionId,
          expiresAt: { gt: new Date() },
          user: { projects: { some: { id: target.projectId, machineState: "RUNNING" } } },
        },
        select: { id: true },
      });
      return !!session;
    },
  });
  server.listen(port, "127.0.0.1");
  return server;
}
