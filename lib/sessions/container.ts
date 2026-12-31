import { createHash, randomUUID } from 'node:crypto';
import path from 'node:path/posix';

import { BACKGROUND_NAME, type ShellOptions } from '@/ai/environment';
import { daytonaToolbox } from './daytona';
import type { ProcessOptions, ProcessResult } from './workspace/process';
import { docker } from './docker';

/** A Docker or Daytona workspace. Session lifecycle is managed in machine.server.ts. */
export type Container = { name: string; workspace: string; remote?: boolean };

type CommandOutcome = {
  exitCode: number;
  output: string;
  timedOut: boolean;
  truncated: boolean;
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

async function execDaytona(
  name: string,
  script: string,
  options: ProcessOptions,
) {
  const toolbox = await daytonaToolbox(name);
  const {
    cwd,
    env,
    signal,
    stdin,
    timeoutMs = 30_000,
    outputLimit = 256 * 1024,
  } = options;
  const seconds = Math.ceil(timeoutMs / 1000);
  const limit = outputLimit + 1;

  async function run(input = '/dev/null'): Promise<ProcessResult> {
    // Limit each stream before the SDK buffers it. Git and file lists can contain NULs.
    const command = `set -o pipefail
export COREPACK_ENABLE_DOWNLOAD_PROMPT=0
bash -c ${shellQuote(script)} < ${input} 2> >(tail -c ${limit} >&2) | tail -c ${limit}`;
    const result = await toolbox.execute(command, seconds, signal, cwd, env);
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
  return toolbox.withTempFile(async file => {
    await toolbox.upload(file, Buffer.from(stdin), signal);
    return run(file);
  });
}

export function exec(
  container: Container,
  script: string,
  options: ProcessOptions = {},
) {
  const cwd = resolvePath(container, options.cwd);
  if (container.remote) {
    return execDaytona(container.name, script, { ...options, cwd });
  }
  return docker(
    [
      'exec',
      ...(options.stdin === undefined ? [] : ['-i']),
      '--workdir',
      cwd,
      ...Object.keys(options.env ?? {}).flatMap(name => ['-e', name]),
      container.name,
      'bash',
      '-c',
      script,
    ],
    { ...options, cwd: undefined },
  );
}

// A cancelled Docker or Toolbox request can leave its children running in the workspace.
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
): Promise<CommandOutcome> {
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
        timeoutMs: options.timeoutMs,
        signal: options.signal,
        outputLimit: OUTPUT_LIMIT,
      },
    );
    if (result.timedOut || options.signal?.aborted) {
      await kill();
    }
    const output = (result.stdout + result.stderr).slice(-OUTPUT_LIMIT);
    return {
      exitCode: result.exitCode,
      output,
      timedOut: result.timedOut,
      truncated: result.truncated,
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
  const result = await exec(
    container,
    `mkdir -p /tmp/agent
${stopGroup(pidFile)}
setsid bash -c 'echo $$ > ${pidFile}; exec bash -lc "$AGENT_CMD"' > ${logFile} 2>&1 < /dev/null &
sleep 0.4
tail -c 4000 ${logFile}
p=$(cat ${pidFile} 2>/dev/null)
[ -n "$p" ] && kill -0 -- -"$p" 2>/dev/null`,
    {
      cwd: options.cwd,
      env: { AGENT_CMD: command, GIT_TERMINAL_PROMPT: '0' },
      timeoutMs: 15_000,
    },
  );
  const output = result.stdout + result.stderr;
  if (result.exitCode !== 0 || result.timedOut) {
    throw new Error(
      `Background process '${name}' failed to start. ${output.trim() || 'See ' + logFile}`,
    );
  }
  return { logFile, output };
}

export async function readFileBytes(
  container: Container,
  target: string,
  limit: number,
  signal?: AbortSignal,
) {
  const file = resolvePath(container, target);
  const tooLarge = () =>
    new Error(`File exceeds ${limit} bytes. Read it in parts or resize it.`);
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
    {
      env: { AGENT_PATH: file },
      signal,
      timeoutMs: 30_000,
      outputLimit: Math.ceil(limit / 3) * 4,
    },
  );
  if (result.exitCode === 3 || result.truncated) {
    throw tooLarge();
  }
  if (result.exitCode !== 0) {
    throw new Error(`Could not read ${file}`);
  }
  const bytes = Buffer.from(result.stdout, 'base64');
  if (bytes.length > limit) {
    throw tooLarge();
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
