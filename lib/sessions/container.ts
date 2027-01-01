import { createHash, randomUUID } from 'node:crypto';
import path from 'node:path/posix';
import { buffer } from 'node:stream/consumers';

import {
  BACKGROUND_NAME,
  type AgentEnvironment,
  type ShellOptions,
} from '@/ai/environment';
import type { Sandbox as DaytonaSandbox } from '@daytona/sdk/v2';
import type { Sandbox as DockerSandbox } from '@docker/sandbox-sdk';
import { activeDaytona, readBytes, withTempFile } from './daytona';
import { WORKSPACE } from './machine-image';
import { usesDaytona, waitWithSignal } from './machine-runtime';
import {
  Tail,
  type ProcessOptions,
  type ProcessResult,
} from './workspace/process';
import { execSandbox, localSandbox } from './docker-machine.server';

export type Workspace = { name: string; workspace: string } & (
  | { kind: 'docker'; sandbox: DockerSandbox }
  | { kind: 'daytona'; sandbox: DaytonaSandbox }
);

export async function activeWorkspace(name: string): Promise<Workspace> {
  const machine = { name, workspace: WORKSPACE };
  return usesDaytona
    ? { ...machine, kind: 'daytona', sandbox: await activeDaytona(name) }
    : { ...machine, kind: 'docker', sandbox: await localSandbox(name) };
}

export type Container =
  | Workspace
  | {
      kind: 'eval';
      workspace: string;
      execute(script: string, options: ProcessOptions): Promise<ProcessResult>;
    };

const OUTPUT_LIMIT = 64 * 1024;
export const MAX_READ_BYTES = 2 * 1024 * 1024;

/** An absolute path inside the container; relative paths are taken from the workspace. */
function resolvePath(container: Container, target = '.') {
  return path.resolve(container.workspace, target);
}

export function shellQuote(value: string) {
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

// Bound output before the SDK buffers it. One extra byte lets us report truncation.
function limitedOutput(script: string, outputLimit = 256 * 1024, input = '') {
  const limit = outputLimit + 1;
  return `set -o pipefail
bash -c ${shellQuote(script)} ${input} 2> >(tail -c ${limit} >&2) | tail -c ${limit}`;
}

async function execDaytona(
  sandbox: DaytonaSandbox,
  script: string,
  options: ProcessOptions,
) {
  const {
    cwd,
    env,
    signal,
    stdin,
    timeoutMs = 30_000,
    outputLimit = 256 * 1024,
  } = options;
  const seconds = Math.ceil(timeoutMs / 1000);

  async function run(input = '/dev/null'): Promise<ProcessResult> {
    const command = limitedOutput(script, outputLimit, `< ${input}`);
    const result = await sandbox.process.run(
      { argv: ['bash', '-c', command] },
      {
        cwd,
        env,
        signal,
        executionTimeoutSeconds: seconds,
        timeoutSeconds: seconds + 5,
      },
    );
    const stdout = Buffer.from(result.stdout);
    const stderr = Buffer.from(result.stderr);
    const timedOut = result.reason === 'timed_out';
    return {
      exitCode: result.exitCode ?? (timedOut ? 124 : 1),
      stdout: stdout.subarray(-outputLimit).toString(),
      stderr: stderr.subarray(-outputLimit).toString(),
      truncated: stdout.length > outputLimit || stderr.length > outputLimit,
      timedOut,
    };
  }

  if (stdin === undefined) {
    return run();
  }
  return withTempFile(sandbox, async file => {
    await waitWithSignal(
      sandbox.fs.writeBytes(file, Buffer.from(stdin)),
      signal,
    );
    return run(file);
  });
}

export function exec(
  container: Container,
  script: string,
  options: ProcessOptions = {},
) {
  const cwd = resolvePath(container, options.cwd);
  if (container.kind === 'daytona') {
    return execDaytona(container.sandbox, script, { ...options, cwd });
  }
  if (container.kind === 'eval') {
    return container.execute(script, { ...options, cwd });
  }
  const command = options.stdout
    ? script
    : limitedOutput(script, options.outputLimit);
  return execSandbox(container.sandbox, command, { ...options, cwd });
}

// A cancelled SDK request can leave its children running in the workspace.
function stopGroup(pidFile: string) {
  return `p=$(cat ${pidFile} 2>/dev/null)
if [[ "$p" =~ ^[1-9][0-9]*$ ]] && kill -TERM -- -"$p" 2>/dev/null; then
  for i in {1..5}; do
    kill -0 -- -"$p" 2>/dev/null || break
    sleep 0.05
  done
  kill -KILL -- -"$p" 2>/dev/null || true
fi
rm -f ${pidFile}`;
}

export async function runCommand(
  container: Container,
  command: string,
  options: ShellOptions,
  deadline?: number,
) {
  // Leave time for cancellation before the worker ends.
  const remaining =
    deadline === undefined ? Infinity : deadline - Date.now() - 15_000;
  if (remaining < 1000) {
    throw new Error(
      'Too little time left for a command. Retry on the next step.',
    );
  }
  const pidFile = `/tmp/agent/cmd-${randomUUID()}.pid`;
  const log = options.logFile ? ` | tee -- ${shellQuote(options.logFile)}` : '';
  const kill = () =>
    exec(container, stopGroup(pidFile), { timeoutMs: 10_000 }).catch(
      () => undefined,
    );
  try {
    const result = await exec(
      container,
      `mkdir -p /tmp/agent/output
set -o pipefail
setsid -w bash -c 'echo $$ > ${pidFile}; exec bash -lc "$AGENT_CMD" 2>&1'${log}
status=$?
rm -f ${pidFile}
exit "$status"`,
      {
        cwd: options.cwd,
        env: {
          AGENT_CMD: command,
          GIT_TERMINAL_PROMPT: '0',
          GIT_PAGER: 'cat',
          PAGER: 'cat',
        },
        timeoutMs: Math.min(remaining, options.timeoutMs),
        signal: options.signal,
        outputLimit: OUTPUT_LIMIT,
      },
    );
    if (result.timedOut || options.signal?.aborted) {
      await kill();
    }
    const combined = result.stdout + result.stderr;
    return {
      exitCode: result.exitCode,
      output: combined.slice(-OUTPUT_LIMIT),
      timedOut: result.timedOut,
      truncated: result.truncated || combined.length > OUTPUT_LIMIT,
    };
  } catch (error) {
    await kill();
    throw error;
  }
}

function backgroundPid(name: string) {
  if (!BACKGROUND_NAME.test(name)) {
    throw new Error('Invalid background process name.');
  }
  return `/tmp/agent/bg-${name}.pid`;
}

export async function stopBackground(container: Container, name: string) {
  const result = await exec(container, stopGroup(backgroundPid(name)), {
    timeoutMs: 10_000,
  });
  if (result.exitCode || result.timedOut) {
    throw new Error(`Could not stop background process '${name}'.`);
  }
}

export async function startBackground(
  container: Container,
  name: string,
  command: string,
  options: { cwd?: string },
) {
  const pidFile = backgroundPid(name);
  const logFile = `/tmp/agent/bg-${name}.log`;
  const env = { AGENT_CMD: command, GIT_TERMINAL_PROMPT: '0' };
  const launch = `echo $$ > ${pidFile}; exec bash -lc "$AGENT_CMD"`;
  const redirect = `> ${logFile} 2>&1 < /dev/null`;
  const prepare = `mkdir -p /tmp/agent
${stopGroup(pidFile)}`;
  let setup = '';
  if (container.kind !== 'docker') {
    setup = `${prepare}
setsid bash -c '${launch}' ${redirect} &`;
  } else {
    // The SDK starts the shell in its own process group.
    await container.sandbox
      .command('bash', '-c', `${prepare}\n${launch} ${redirect}`)
      .start({
        tag: 'origin-job',
        label: name,
        workingDir: resolvePath(container, options.cwd),
        env,
        signal: AbortSignal.timeout(15_000),
      });
  }
  const result = await exec(
    container,
    `${setup}
sleep 0.4
tail -c 4000 ${logFile}
p=$(cat ${pidFile} 2>/dev/null)
[[ "$p" =~ ^[1-9][0-9]*$ ]] && kill -0 -- -"$p" 2>/dev/null`,
    { cwd: options.cwd, env, timeoutMs: 15_000 },
  );
  const output = result.stdout + result.stderr;
  if (result.exitCode !== 0 || result.timedOut) {
    throw new Error(
      `Background process '${name}' failed to start. ${output.trim() || 'See ' + logFile}`,
    );
  }
  return { logFile, output };
}

// Docker can discard output past its 4 MiB replay buffer even with a reader attached.
export async function* localFileChunks(
  container: Container,
  file: string,
  limit: number,
  signal?: AbortSignal,
) {
  const chunkSize = 2 * 1024 * 1024;
  let version: string | undefined;
  for (let index = 0; ; index++) {
    const stdout = new Tail(chunkSize);
    const result = await exec(
      container,
      `test -f "$AGENT_PATH" || exit 2
info=$(stat -Lc '%s:%d:%i:%y' -- "$AGENT_PATH") || exit 2
echo "$info" >&2
[ "\${info%%:*}" -le "$LIMIT" ] || exit 3
dd if="$AGENT_PATH" bs=${chunkSize} skip=${index} count=1 status=none`,
      { env: { AGENT_PATH: file, LIMIT: String(limit) }, signal, stdout },
    );
    if (result.exitCode === 3) {
      throw new Error(
        `File exceeds ${limit} bytes. Read it in parts or resize it.`,
      );
    }
    if (result.exitCode !== 0 || result.truncated || result.timedOut) {
      throw new Error(`Could not read ${file}`);
    }
    version ??= result.stderr;
    const chunk = stdout.bytes();
    const remaining = Number.parseInt(version, 10) - index * chunkSize;
    if (
      index * chunkSize + chunk.length > limit ||
      result.stderr !== version ||
      chunk.length !== Math.min(chunkSize, remaining)
    ) {
      throw new Error(`File changed while reading ${file}. Try again.`);
    }
    yield chunk;
    if (remaining <= chunkSize) {
      return;
    }
  }
}

export async function readFileBytes(
  container: Container,
  target: string,
  limit: number,
  signal?: AbortSignal,
) {
  const file = resolvePath(container, target);
  if (container.kind !== 'daytona') {
    return buffer(localFileChunks(container, file, limit, signal));
  }
  const bytes = await readBytes(container.sandbox, file, limit, signal);
  if (!bytes) {
    throw new Error(
      `File exceeds ${limit} bytes. Read it in parts or resize it.`,
    );
  }
  return bytes;
}

export async function readFile(
  container: Container,
  target: string,
  signal?: AbortSignal,
) {
  const bytes = await readFileBytes(container, target, MAX_READ_BYTES, signal);
  if (bytes.includes(0)) {
    throw new Error(`Binary file (${bytes.length} bytes)`);
  }
  return {
    path: resolvePath(container, target),
    content: bytes.toString('utf8'),
    revision: revisionOf(bytes),
  };
}

export class FileConflict extends Error {}

const revisionOf = (content: string | Buffer) =>
  createHash('sha256').update(content).digest('hex');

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
      env: {
        AGENT_PATH: file,
        EXPECTED: expectedRevision ?? '',
        REVISION: revision,
      },
      stdin: content,
      timeoutMs: 30_000,
      signal,
    },
  );
  if (result.exitCode === 42) {
    throw new FileConflict(
      'The file has changed on the machine. Your edits are still open.',
    );
  }
  if (result.exitCode !== 0) {
    throw new Error(result.stderr.trim() || `Could not write ${file}`);
  }
  return { path: file, revision };
}

export function workspaceTools(
  machine: Container,
  deadline?: number,
): AgentEnvironment {
  return {
    workspace: machine.workspace,
    shellTimeoutSeconds: deadline ? 120 : undefined,
    run: (command, options) => runCommand(machine, command, options, deadline),
    startBackground: startBackground.bind(null, machine),
    stopBackground: stopBackground.bind(null, machine),
    inspect: (script, options) =>
      exec(machine, script, {
        ...options,
        timeoutMs: machine.kind === 'eval' ? 120_000 : 30_000,
      }),
    readFile: readFile.bind(null, machine),
    readFileBytes: readFileBytes.bind(null, machine),
    writeFile: writeFile.bind(null, machine),
  };
}
