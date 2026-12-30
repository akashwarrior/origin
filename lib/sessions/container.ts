import { createHash, randomUUID } from "node:crypto";
import path from "node:path/posix";

import { BACKGROUND_NAME, type ShellOptions } from "@/ai/environment";
import { daytonaToolbox } from "./daytona";
import { workspaceJson } from "./controller";
import type { ProcessOptions, ProcessResult } from "./workspace/process";
import { docker } from "./docker";

/**
 * Work inside a running Docker container: commands, files and long-running processes. Nothing here
 * knows about sessions or the database; `machine.server.ts` adds the session's lifecycle and records.
 */

/** A running container and the directory its code lives in. */
export type Container = { name: string; workspace: string; remote?: boolean };

type CommandOutcome = { exitCode: number; output: string; timedOut: boolean; truncated: boolean };

const OUTPUT_LIMIT = 64 * 1024;
export const MAX_READ_BYTES = 2 * 1024 * 1024;

/** An absolute path inside the container; relative paths are taken from the workspace. */
export function resolvePath(container: Container, target = ".") {
  return path.resolve(container.workspace, target);
}

export function shellQuote(value: string) {
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

/** Runs `script` with bash. Env values reach Docker through its client environment, not its argv. */
export function exec(container: Container, script: string, options: ProcessOptions = {}) {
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
  options: ShellOptions & { env?: Record<string, string> },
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
      `mkdir -p /tmp/agent
setsid -w bash -c 'echo $$ > ${pidFile}; exec bash -lc "$AGENT_CMD" 2>&1'
status=$?
rm -f ${pidFile}
exit "$status"`,
      {
        cwd: options.cwd,
        env: { ...options.env, AGENT_CMD: command },
        timeoutMs: options.timeoutMs,
        signal: options.signal,
        outputLimit: OUTPUT_LIMIT,
      },
    );
    // Killing the docker client (a timeout or a stop) leaves the command running in the container.
    if (result.timedOut || options.signal?.aborted) {
      await kill();
    }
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
  if (!BACKGROUND_NAME.test(name)) {
    throw new Error("Invalid background process name.");
  }
  const logFile = `/tmp/agent/bg-${name}.log`;
  const pidFile = `/tmp/agent/bg-${name}.pid`;
  const script = [
    "mkdir -p /tmp/agent",
    `p=$(cat ${pidFile} 2>/dev/null); [ -n "$p" ] && kill -0 -- -"$p" 2>/dev/null && { kill -TERM -- -"$p"; sleep 1; }`,
    `rm -f ${pidFile}; : > ${logFile}`,
    `AGENT_CMD=${shellQuote(command)} setsid bash -c 'echo $$ > ${pidFile}; exec bash -lc "$AGENT_CMD"' > ${logFile} 2>&1 < /dev/null &`,
    "sleep 4",
    `p=$(cat ${pidFile} 2>/dev/null); [ -n "$p" ] && kill -0 -- -"$p" 2>/dev/null || { tail -c 4000 ${logFile}; exit 1; }`,
    `echo "[started '${name}', logging to ${logFile}]"`,
    `tail -c 4000 ${logFile}`,
  ].join("\n");
  const result = await (options.run?.(script) ??
    runCommand(container, script, { cwd: options.cwd, env: options.env, timeoutMs: 30_000 }));
  if (result.exitCode !== 0 || result.timedOut) {
    throw new Error(
      `Background process '${name}' failed to start. ${result.output.trim() || "See " + logFile}`,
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

export async function readFileBytes(
  container: Container,
  target: string,
  limit: number,
  signal?: AbortSignal,
) {
  const file = resolvePath(container, target);
  const tooLarge = () => new Error(`File exceeds ${limit} bytes. Read it in parts or resize it.`);
  if (container.remote) {
    const toolbox = await daytonaToolbox(container.name);
    const bytes = await toolbox.download(file, limit, signal);
    if (!bytes) {
      throw tooLarge();
    }
    return bytes;
  }

  // Docker's command transport is text-only.
  const result = await exec(
    container,
    `f="$AGENT_PATH"; [ -f "$f" ] || exit 2; [ "$(stat -Lc %s "$f")" -le ${limit} ] || exit 3; base64 -w0 "$f"`,
    { env: { AGENT_PATH: file }, signal, timeoutMs: 30_000, outputLimit: Math.ceil(limit / 3) * 4 },
  );
  if (result.exitCode === 3 || result.truncated) {
    throw tooLarge();
  }
  if (result.exitCode !== 0) {
    throw new Error(`Could not read ${file}`);
  }
  const bytes = Buffer.from(result.stdout, "base64");
  if (bytes.length > limit) {
    throw tooLarge();
  }
  return bytes;
}

export async function readFile(container: Container, target: string, signal?: AbortSignal) {
  const bytes = await readFileBytes(container, target, MAX_READ_BYTES, signal);
  if (bytes.includes(0)) {
    throw new Error(`Binary file (${bytes.length} bytes)`);
  }
  return {
    path: resolvePath(container, target),
    content: bytes.toString("utf8"),
    revision: revisionOf(bytes),
  };
}

export class FileConflict extends Error {}

const revisionOf = (content: string | Buffer) => createHash("sha256").update(content).digest("hex");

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
  if (result.exitCode === 42) {
    throw new FileConflict("The file has changed on the machine. Your edits are still open.");
  }
  if (result.exitCode !== 0) {
    throw new Error(result.stderr.trim() || `Could not write ${file}`);
  }
  return { path: file, revision };
}
