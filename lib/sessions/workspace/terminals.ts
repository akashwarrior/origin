import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { randomUUID } from "node:crypto";
import { runProcess } from "./process.ts";
import type { TerminalOptions } from "../terminals.server";

const SCROLLBACK_BYTES = 256 * 1024;
const MAX_TERMINALS_PER_SESSION = 8;

type Terminal = {
  id: string;
  sequence: number;
  process: ChildProcessWithoutNullStreams;
  scrollback: Buffer[];
  scrollbackBytes: number;
  listeners: Set<(event: TerminalEvent) => void>;
  createdAt: number;
  /** The background process whose log it follows, if it isn't a shell. */
  follow?: string;
};

type TerminalEvent =
  { type: "output"; data: Buffer; sequence: number } | { type: "exit"; code: number | null };

const terminals = new Map<string, Terminal>();

const ttyFile = (id: string) => `/tmp/agent/term-${id}.tty`;

function clampSize(cols: number, rows: number) {
  return {
    cols: Math.max(20, Math.min(400, Math.round(cols))),
    rows: Math.max(5, Math.min(200, Math.round(rows))),
  };
}

export function listTerminals() {
  return [...terminals.values()].map(({ id, createdAt, follow }) => ({ id, createdAt, follow }));
}

export function getTerminal(id: string) {
  return terminals.get(id);
}

export function createTerminal({ follow, ...size }: TerminalOptions) {
  const id = randomUUID();
  const { cols, rows } = clampSize(size.cols, size.rows);
  const run = follow ? `exec tail -n 1000 -F /tmp/agent/bg-${follow}.log` : "exec bash -l";
  const startup = `mkdir -p /tmp/agent; tty > ${ttyFile(id)}; stty cols ${cols} rows ${rows}; cd /workspace; ${run}`;

  if (terminals.size >= MAX_TERMINALS_PER_SESSION) {
    throw new Error(`A session can have at most ${MAX_TERMINALS_PER_SESSION} open terminals.`);
  }
  const child = spawn("script", ["-qfc", startup, "/dev/null"], {
    env: { ...process.env, TERM: "xterm-256color", GIT_TERMINAL_PROMPT: "0" },
  });
  const terminal: Terminal = {
    id,
    sequence: 0,
    process: child,
    scrollback: [],
    scrollbackBytes: 0,
    listeners: new Set(),
    createdAt: Date.now(),
    follow,
  };
  const emit = (data: Buffer) => {
    terminal.scrollback.push(data);
    terminal.scrollbackBytes += data.length;
    while (terminal.scrollbackBytes > SCROLLBACK_BYTES && terminal.scrollback.length > 1) {
      terminal.scrollbackBytes -= terminal.scrollback.shift()!.length;
    }
    const sequence = ++terminal.sequence;
    for (const listener of terminal.listeners) {
      listener({ type: "output", data, sequence });
    }
  };
  const finish = (code: number | null) => {
    if (!terminals.delete(id)) {
      return;
    }
    for (const listener of terminal.listeners) {
      listener({ type: "exit", code });
    }
    terminal.listeners.clear();
  };
  child.stdout.on("data", emit);
  child.stderr.on("data", emit);
  child.stdin.on("error", () => undefined);
  child.once("error", () => finish(null));
  child.once("close", finish);
  terminals.set(id, terminal);
  return { id };
}

export async function resizeTerminal(terminal: Terminal, size: { cols: number; rows: number }) {
  const { cols, rows } = clampSize(size.cols, size.rows);
  // Setting the size on the pty makes the kernel send SIGWINCH to the shell's foreground job.
  await runProcess(
    "bash",
    ["-c", `t=$(cat ${ttyFile(terminal.id)} 2>/dev/null) && stty -F "$t" cols ${cols} rows ${rows}`],
    { timeoutMs: 10_000 },
  ).catch(() => undefined);
}

/** Scrollback first, then live output, until the shell exits or the reader goes away. */
export function subscribeTerminal(
  terminal: Terminal,
  after: number,
  listener: (event: TerminalEvent) => void,
) {
  let sequence = terminal.sequence - terminal.scrollback.length;
  for (const chunk of terminal.scrollback) {
    if (++sequence > after) {
      listener({ type: "output", data: chunk, sequence });
    }
  }
  terminal.listeners.add(listener);
  return () => terminal.listeners.delete(listener);
}
