import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdirSync, readFileSync, unlink } from "node:fs";
import { runProcess } from "./process.ts";
import type { TerminalOptions } from "../terminals.server";
import type { TerminalSummary } from "../session-types";

const SCROLLBACK_BYTES = 256 * 1024;
const MAX_TERMINALS_PER_SESSION = 8;

type Terminal = TerminalSummary & {
  sequence: number;
  process: ChildProcessWithoutNullStreams;
  scrollback: Chunk[];
  scrollbackBytes: number;
  listeners: Set<(event: TerminalEvent) => void>;
};

type Chunk = { type: "output"; data: Buffer; sequence: number };
type TerminalEvent = Chunk | { type: "exit"; code: number | null };

const terminals = new Map<string, Terminal>();
const ttyFile = (id: string) => `/tmp/agent/term-${id}.tty`;

function clampSize(cols: number, rows: number) {
  return {
    cols: Math.max(20, Math.min(400, Math.round(cols))),
    rows: Math.max(5, Math.min(200, Math.round(rows))),
  };
}

export function listTerminals(): TerminalSummary[] {
  return [...terminals.values()].map(({ id, createdAt }) => ({ id, createdAt }));
}

export function getTerminal(id: string) {
  return terminals.get(id);
}

function emit(terminal: Terminal, event: TerminalEvent) {
  for (const listener of terminal.listeners) {
    listener(event);
  }
}

function output(terminal: Terminal, data: Buffer) {
  const chunk: Chunk = { type: "output", data, sequence: ++terminal.sequence };
  terminal.scrollback.push(chunk);
  terminal.scrollbackBytes += data.length;
  while (terminal.scrollbackBytes > SCROLLBACK_BYTES && terminal.scrollback.length > 1) {
    terminal.scrollbackBytes -= terminal.scrollback.shift()!.data.length;
  }
  emit(terminal, chunk);
}

export function createTerminal(options: TerminalOptions) {
  if (terminals.size >= MAX_TERMINALS_PER_SESSION) {
    throw new Error(`A session can have at most ${MAX_TERMINALS_PER_SESSION} open terminals.`);
  }
  const id = randomUUID();
  const { cols, rows } = clampSize(options.cols, options.rows);
  mkdirSync("/tmp/agent", { recursive: true });
  const startup = `tty > ${ttyFile(id)}; stty cols ${cols} rows ${rows}; exec bash -l`;
  const child = spawn("script", ["-qefc", startup, "/dev/null"], {
    cwd: "/workspace",
    env: { ...process.env, TERM: "xterm-256color", GIT_TERMINAL_PROMPT: "0" },
  });
  const terminal: Terminal = {
    id,
    createdAt: Date.now(),
    process: child,
    sequence: 0,
    scrollback: [],
    scrollbackBytes: 0,
    listeners: new Set(),
  };
  terminals.set(id, terminal);
  child.stdout.on("data", (data) => output(terminal, data));
  child.stderr.on("data", (data) => output(terminal, data));
  child.stdin.on("error", () => undefined);
  const finish = (code: number | null) => {
    if (terminals.delete(id)) {
      unlink(ttyFile(id), () => undefined);
      emit(terminal, { type: "exit", code });
      terminal.listeners.clear();
    }
  };
  child.once("error", () => finish(null));
  child.once("close", finish);
  return { id };
}

export async function closeTerminal({ process: child }: Terminal) {
  const closed = once(child, "close");
  // script runs the shell as the leader of a new session.
  try {
    const pid = Number(readFileSync(`/proc/${child.pid}/task/${child.pid}/children`, "utf8"));
    if (pid > 0) {
      process.kill(-pid, "SIGKILL");
      await closed;
      return;
    }
  } catch {
    // The shell may have exited before script.
  }
  child.kill("SIGKILL");
  await closed;
}

export async function resizeTerminal(terminal: Terminal, size: TerminalOptions) {
  const { cols, rows } = clampSize(size.cols, size.rows);
  await runProcess(
    "bash",
    ["-c", `t=$(cat ${ttyFile(terminal.id)} 2>/dev/null) && stty -F "$t" cols ${cols} rows ${rows}`],
    { timeoutMs: 10_000 },
  ).catch(() => undefined);
}

export function subscribeTerminal(
  terminal: Terminal,
  after: number,
  listener: (event: TerminalEvent) => void,
) {
  for (const chunk of terminal.scrollback) {
    if (chunk.sequence > after) {
      listener(chunk);
    }
  }
  terminal.listeners.add(listener);
  return () => terminal.listeners.delete(listener);
}
