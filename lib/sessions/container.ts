import { createHash, randomUUID } from "node:crypto";
import path from "node:path/posix";

import { workspaceJson } from "./controller";
import type { ProcessResult } from "./workspace/process";
import { docker, type DockerOptions } from "./docker";

/**
 * Work inside a running Docker container: commands, files and long-running processes. Nothing here
 * knows about sessions or the database; `machine.server.ts` adds the session's lifecycle and records.
 */

/** A running container and the directory its code lives in. */
export type Container = { name: string; workspace: string; remote?: boolean };

type CommandOutcome = { exitCode: number; output: string; timedOut: boolean; truncated: boolean };

type ExecOptions = DockerOptions & { cwd?: string };

const OUTPUT_LIMIT = 64 * 1024;
const MAX_READ_BYTES = 2 * 1024 * 1024;

/** An absolute path inside the container; relative paths are taken from the workspace. */
export function resolvePath(container: Container, target = ".") {
  return path.resolve(container.workspace, target);
}

export function shellQuote(value: string) {
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

/** Runs `script` with bash. Env values reach Docker through its client environment, not its argv. */
export function exec(container: Container, script: string, options: ExecOptions = {}) {
  const { cwd, env = {}, ...rest } = options;
  if (container.remote) {
    const { stdin, signal, ...options } = rest;
    return workspaceJson<ProcessResult>(
      container.name,
      "exec",
      {
        script,
        options: { ...options, env, cwd: resolvePath(container, cwd) },
        stdin: stdin === undefined ? undefined : Buffer.from(stdin).toString("base64"),
      },
      signal,
    );
  }
  return docker(
    [
      "exec",
      ...(rest.stdin === undefined ? [] : ["-i"]),
      "--workdir",
      resolvePath(container, cwd),
      ...Object.keys(env).flatMap((name) => ["-e", name]),
      container.name,
      "bash",
      "-c",
      script,
    ],
    { ...rest, env },
  );
}

/**
 * Runs a command in a login shell, in its own process group, so a timeout or a stop kills everything
 * it started, not only the `docker exec` client.
 */
export async function runCommand(
  container: Container,
  command: string,
  options: {
    cwd?: string;
    timeoutMs: number;
    signal?: AbortSignal;
    env?: Record<string, string>;
  },
): Promise<CommandOutcome> {
  const pidFile = `/tmp/agent/cmd-${randomUUID()}.pid`;
  const kill = () =>
    exec(
      container,
      `p=$(cat ${pidFile} 2>/dev/null); [ -n "$p" ] && { kill -TERM -- -"$p" 2>/dev/null; sleep 1; kill -KILL -- -"$p" 2>/dev/null; }; rm -f ${pidFile}; true`,
      { timeoutMs: 15_000 },
    ).catch(() => undefined);

  try {
    const result = await exec(
      container,
      `mkdir -p /tmp/agent; exec setsid -w bash -c 'echo $$ > ${pidFile}; exec bash -lc "$AGENT_CMD" 2>&1'`,
      {
        cwd: options.cwd,
        env: { ...options.env, AGENT_CMD: command },
        timeoutMs: options.timeoutMs,
        signal: options.signal,
        outputLimit: OUTPUT_LIMIT,
      },
    );
    // Killing the docker client (a timeout or a stop) leaves the command running in the container.
    if (result.timedOut || options.signal?.aborted) await kill();
    else await exec(container, `rm -f ${pidFile}`, { timeoutMs: 10_000 }).catch(() => undefined);
    const output = (result.stdout + result.stderr).slice(-OUTPUT_LIMIT);
    return { exitCode: result.exitCode, output, timedOut: result.timedOut, truncated: result.truncated };
  } catch (error) {
    await kill();
    throw error;
  }
}

/** Starts a long-running process (a dev server, a watcher) detached, logging to a file. */
export async function startBackground(
  container: Container,
  name: string,
  command: string,
  options: {
    cwd?: string;
    env?: Record<string, string>;
    run?: (script: string) => Promise<CommandOutcome>;
  },
) {
  const id =
    name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 40) || "process";
  const logFile = backgroundLog(id);
  const pidFile = `/tmp/agent/bg-${id}.pid`;
  const script = [
    "mkdir -p /tmp/agent",
    `p=$(cat ${pidFile} 2>/dev/null); [ -n "$p" ] && kill -0 -- -"$p" 2>/dev/null && { kill -TERM -- -"$p"; sleep 1; }`,
    `rm -f ${pidFile}; : > ${logFile}`,
    `AGENT_CMD=${shellQuote(command)} setsid bash -c 'echo $$ > ${pidFile}; exec bash -lc "$AGENT_CMD"' > ${logFile} 2>&1 < /dev/null &`,
    "sleep 4",
    `p=$(cat ${pidFile} 2>/dev/null); [ -n "$p" ] && kill -0 -- -"$p" 2>/dev/null || { tail -c 4000 ${logFile}; exit 1; }`,
    `echo "[started '${id}', logging to ${logFile}]"`,
    `tail -c 4000 ${logFile}`,
  ].join("\n");
  const result = await (options.run?.(script) ??
    runCommand(container, script, { cwd: options.cwd, env: options.env, timeoutMs: 30_000 }));
  if (result.exitCode !== 0 || result.timedOut) {
    throw new Error(
      `Background process '${id}' failed to start. ${result.output.trim() || "See " + logFile}`,
    );
  }
  return { logFile, output: result.output };
}

/** The background processes started with `startBackground`, and whether each is still running. */
export async function listBackground(container: Container, signal?: AbortSignal) {
  const result = await exec(
    container,
    `for f in /tmp/agent/bg-*.pid; do [ -e "$f" ] || continue; id=\${f#/tmp/agent/bg-}; id=\${id%.pid}; p=$(cat "$f"); ` +
      `if [ -n "$p" ] && kill -0 -- -"$p" 2>/dev/null; then echo "$id running"; else echo "$id exited"; fi; done`,
    { timeoutMs: 10_000, signal },
  );
  return result.stdout
    .split("\n")
    .filter(Boolean)
    .map((line) => {
      const [name, state] = line.split(" ");
      return { name, running: state === "running" };
    });
}

/** Stops a background process started with `startBackground`, with everything it started. */
export async function stopBackground(container: Container, name: string) {
  const pidFile = `/tmp/agent/bg-${name}.pid`;
  await exec(
    container,
    `p=$(cat ${pidFile} 2>/dev/null); [ -n "$p" ] && kill -TERM -- -"$p" 2>/dev/null; true`,
    { timeoutMs: 10_000 },
  );
}

/** Where a background process logs; `name` is its id from `listBackground`. */
const backgroundLog = (name: string) => `/tmp/agent/bg-${name}.log`;

export async function readFile(container: Container, target: string, signal?: AbortSignal) {
  const file = resolvePath(container, target);
  const result = await exec(
    container,
    `f="$AGENT_PATH"; [ -f "$f" ] || { echo "No such file: $f" >&2; exit 2; }; size=$(stat -Lc %s "$f"); ` +
      `if [ "$size" -gt ${MAX_READ_BYTES} ]; then echo "File is $size bytes; read it in parts with sed -n." >&2; exit 3; fi; ` +
      `if [ "$size" -eq 0 ] || grep -qI '^' "$f"; then sha256sum < "$f" | cut -d' ' -f1; cat "$f"; else echo "Binary file ($size bytes)" >&2; exit 4; fi`,
    { env: { AGENT_PATH: file }, timeoutMs: 30_000, signal, outputLimit: MAX_READ_BYTES + 1024 },
  );
  if (result.exitCode !== 0) throw new Error(result.stderr.trim() || `Could not read ${file}`);
  if (result.truncated) throw new Error("The file changed while it was being read. Try again.");
  const newline = result.stdout.indexOf("\n");
  const header = newline === 64 ? result.stdout.slice(0, 64) : "";
  const validHash = /^[0-9a-f]{64}$/.test(header);
  const content = validHash ? result.stdout.slice(65) : result.stdout;
  return { path: file, content, revision: validHash ? header : revisionOf(content) };
}

export class FileConflict extends Error {}

const revisionOf = (content: string) => createHash("sha256").update(content).digest("hex");

/** Serialize cooperating writers and replace only a complete file at the expected revision. */
export async function writeFile(
  container: Container,
  target: string,
  content: string,
  signal?: AbortSignal,
  expectedRevision?: string,
) {
  const file = resolvePath(container, target);
  const revision = revisionOf(content);
  const result = await exec(
    container,
    `set -eu
file=$(realpath -m -- "$AGENT_PATH")
dir=$(dirname -- "$file")
if [ -z "$EXPECTED" ]; then mkdir -p -- "$dir"; fi
[ -d "$dir" ] || exit 42
exec 9<"$dir"
flock -w 10 9
tmp=$(mktemp -- "$dir/.origin-XXXXXXXX")
trap 'rm -f -- "$tmp"' EXIT
cat > "$tmp"
[ "$(sha256sum < "$tmp" | cut -d' ' -f1)" = "$REVISION" ]
if [ -f "$file" ]; then
  chown --reference="$file" "$tmp"
  chmod --reference="$file" "$tmp"
else
  chmod 644 "$tmp"
fi
if [ -n "$EXPECTED" ]; then
  [ -f "$file" ] && [ "$(sha256sum < "$file" | cut -d' ' -f1)" = "$EXPECTED" ] || exit 42
fi
mv -fT -- "$tmp" "$file"`,
    {
      env: { AGENT_PATH: file, EXPECTED: expectedRevision ?? "", REVISION: revision },
      stdin: content,
      timeoutMs: 30_000,
      signal,
    },
  );
  if (result.exitCode === 42)
    throw new FileConflict("The file has changed on the machine. Your edits are still open.");
  if (result.exitCode !== 0) throw new Error(result.stderr.trim() || `Could not write ${file}`);
  return { path: file, revision };
}
