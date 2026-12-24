import "server-only";

import { z } from "zod";

import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { randomUUID } from "node:crypto";

import { sshArgs } from "./daytona";
import { backgroundLog, shellQuote } from "./container";
import { ensureMachine, inspectMachine, touchMachine } from "./machine.server";

/**
 * Interactive shells on a session's machine. Each is `bash -l` under `script`, which gives it a real
 * pseudo-terminal inside the container while we talk to it over plain pipes. Output is kept in a
 * scrollback buffer so a reconnecting tab sees what it missed. A terminal can instead follow the log of
 * one of the agent's background processes.
 */

const SCROLLBACK_BYTES = 256 * 1024;
const MAX_TERMINALS_PER_SESSION = 8;

type Terminal = {
  id: string;
  projectId: string;
  process: ChildProcessWithoutNullStreams;
  scrollback: Buffer[];
  scrollbackBytes: number;
  listeners: Set<(event: TerminalEvent) => void>;
  exited: boolean;
  createdAt: number;
  /** The background process whose log it follows, if it isn't a shell. */
  follow?: string;
};

type TerminalEvent = { type: "output"; data: Buffer } | { type: "exit"; code: number | null };

const local = globalThis as typeof globalThis & { sessionTerminals?: Map<string, Terminal> };
const terminals = (local.sessionTerminals ??= new Map());

const ttyFile = (id: string) => `/tmp/agent/term-${id}.tty`;

function clampSize(cols: number, rows: number) {
  return {
    cols: Math.max(20, Math.min(400, Math.round(cols))),
    rows: Math.max(5, Math.min(200, Math.round(rows))),
  };
}

export function listTerminals(projectId: string) {
  return [...terminals.values()]
    .filter((terminal) => terminal.projectId === projectId && !terminal.exited)
    .map(({ id, createdAt, follow }) => ({ id, createdAt, ...(follow && { follow }) }));
}

export function getTerminal(projectId: string, id: string) {
  const terminal = terminals.get(id);
  return terminal && terminal.projectId === projectId ? terminal : null;
}

export async function createTerminal(projectId: string, { follow, ...size }: TerminalOptions) {
  if (listTerminals(projectId).length >= MAX_TERMINALS_PER_SESSION) {
    throw new Error(`A session can have at most ${MAX_TERMINALS_PER_SESSION} open terminals.`);
  }
  const machine = await ensureMachine(projectId);
  const id = randomUUID();
  const { cols, rows } = clampSize(size.cols, size.rows);
  const run = follow ? `exec tail -n 1000 -F ${backgroundLog(follow)}` : "exec bash -l";
  const startup = `mkdir -p /tmp/agent; tty > ${ttyFile(id)}; stty cols ${cols} rows ${rows}; cd ${machine.workspace}; ${run}`;

  const args = machine.remote
    ? await sshArgs(
        machine.name,
        `exec env TERM=xterm-256color GIT_TERMINAL_PROMPT=0 script -qfc ${shellQuote(startup)} /dev/null`,
      )
    : [
        "exec",
        "-i",
        "-e",
        "TERM=xterm-256color",
        "-e",
        "GIT_TERMINAL_PROMPT=0",
        machine.name,
        "script",
        "-qfc",
        startup,
        "/dev/null",
      ];
  const child = spawn(machine.remote ? "ssh" : "docker", args, { stdio: ["pipe", "pipe", "pipe"] });

  const terminal: Terminal = {
    id,
    projectId,
    process: child,
    scrollback: [],
    scrollbackBytes: 0,
    listeners: new Set(),
    exited: false,
    createdAt: Date.now(),
    follow,
  };
  const emit = (data: Buffer) => {
    terminal.scrollback.push(data);
    terminal.scrollbackBytes += data.length;
    while (terminal.scrollbackBytes > SCROLLBACK_BYTES && terminal.scrollback.length > 1) {
      terminal.scrollbackBytes -= terminal.scrollback.shift()!.length;
    }
    for (const listener of terminal.listeners) listener({ type: "output", data });
    touchMachine(projectId);
  };
  const finish = (code: number | null) => {
    if (terminal.exited) return;
    terminal.exited = true;
    for (const listener of terminal.listeners) listener({ type: "exit", code });
    terminal.listeners.clear();
    terminals.delete(id);
  };
  child.stdout.on("data", emit);
  child.stderr.on("data", emit);
  child.stdin.on("error", () => undefined);
  child.once("error", () => finish(null));
  child.once("close", finish);
  terminals.set(id, terminal);
  return { id };
}

export function closeProjectTerminals(projectId: string) {
  for (const terminal of terminals.values()) {
    if (terminal.projectId === projectId && !terminal.exited) closeTerminal(terminal);
  }
}

export function writeTerminal(terminal: Terminal, data: string) {
  if (terminal.exited) return;
  terminal.process.stdin.write(data);
  touchMachine(terminal.projectId);
}

export async function resizeTerminal(terminal: Terminal, size: { cols: number; rows: number }) {
  if (terminal.exited) return;
  const { cols, rows } = clampSize(size.cols, size.rows);
  // Setting the size on the pty makes the kernel send SIGWINCH to the shell's foreground job.
  await inspectMachine(
    terminal.projectId,
    `t=$(cat ${ttyFile(terminal.id)} 2>/dev/null) && stty -F "$t" cols ${cols} rows ${rows}`,
    { timeoutMs: 10_000 },
  ).catch(() => undefined);
}

export function closeTerminal(terminal: Terminal) {
  terminal.process.kill("SIGTERM");
}

/** Scrollback first, then live output, until the shell exits or the reader goes away. */
export function subscribeTerminal(terminal: Terminal, listener: (event: TerminalEvent) => void) {
  for (const chunk of terminal.scrollback) listener({ type: "output", data: chunk });
  if (terminal.exited) {
    listener({ type: "exit", code: null });
    return () => undefined;
  }
  terminal.listeners.add(listener);
  return () => terminal.listeners.delete(listener);
}

/** A terminal's size in characters, as the terminal routes take it. */
export const terminalSizeSchema = z.strictObject({
  cols: z.number().int().min(1).max(1_000),
  rows: z.number().int().min(1).max(1_000),
});

/** A new terminal: its size, and the background process to follow instead of opening a shell. */
export const terminalOptionsSchema = terminalSizeSchema.extend({
  follow: z
    .string()
    .regex(/^[a-z0-9][a-z0-9-]{0,39}$/)
    .optional(),
});
export type TerminalOptions = z.infer<typeof terminalOptionsSchema>;
