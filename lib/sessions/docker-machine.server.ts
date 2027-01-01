import { createReadStream } from 'node:fs';
import { availableParallelism, totalmem } from 'node:os';
import {
  Client,
  ProcessExitError,
  SandboxError,
  type Sandbox,
} from '@docker/sandbox-sdk';

import { workspaceSetup, sandboxTools } from './machine-image';
import { workspaceCache } from './machine-runtime';
import { capMachineSize, type MachineSize } from './machines';
import {
  type ProcessOptions,
  type ProcessResult,
  Tail,
} from './workspace/process';

export const CONTROL_PORT = 39001;

let client: Client | undefined;
function sandboxes() {
  client ??= Client.local();
  return client.sandboxes;
}

export async function localSandbox(name: string) {
  const sandbox = await sandboxes().getByDisplayName(name);
  if (sandbox.info().environment?.ORIGIN_SESSION !== name) {
    throw new Error('This sandbox does not belong to Origin.');
  }
  return sandbox;
}

export async function findLocal(name: string) {
  try {
    return await localSandbox(name);
  } catch (error) {
    if (error instanceof SandboxError && error.isNotFound) {
      return null;
    }
    throw error;
  }
}

export function dockerState(sandbox: Sandbox | null) {
  const status = sandbox?.status;
  switch (status) {
    case undefined:
      return 'MISSING';
    case 'running':
      return 'RUNNING';
    case 'stopped':
      return 'SLEEPING';
    default:
      throw new Error(`Docker sandbox is ${status}.`);
  }
}

export async function createDocker(name: string, requested: MachineSize) {
  const size = capMachineSize(requested);
  const cpus = Math.min(size.cpus, availableParallelism());
  const memoryGb = Math.min(size.memoryGb, Math.floor(totalmem() / 1024 ** 3));
  const tools = await sandboxTools('shell');
  const sandbox = await sandboxes().create({
    displayName: name,
    automaticBinding: false,
    resources: { cpus, memoryMib: memoryGb * 1024 },
    environment: {
      ORIGIN_SESSION: name,
      TERM: 'xterm-256color',
      DISPLAY: ':99',
      NODE_PATH: '/usr/local/lib/node_modules',
    },
  });
  try {
    await sandbox
      .command(
        'bash',
        '-ec',
        `sudo tar --skip-old-files -xzf - -C /
sudo mkdir -p /workspace /tmp/agent
sudo chown "$(id -u):$(id -g)" /workspace /tmp/agent
${workspaceSetup(false)}`,
      )
      .run({
        stdin: createReadStream(tools),
        signal: AbortSignal.timeout(120_000),
      });
    await sandbox.createPort(CONTROL_PORT);
    return { sandbox, size: { cpus, memoryGb, sandboxId: sandbox.id } };
  } catch (error) {
    await sandbox.delete();
    throw error;
  }
}

const desktops = workspaceCache<void>(5 * 60_000);

export async function prepareLocalDesktop(sandbox: Sandbox) {
  await desktops.get(sandbox.id, async () => {
    const installed = await sandbox.exec([
      'test',
      '-f',
      '/var/lib/origin-desktop-ready',
    ]);
    if (installed.exitCode === 0) {
      return;
    }
    const archive = await sandboxTools('desktop');
    await sandbox
      .command(
        'bash',
        '-ec',
        'tar --skip-old-files -xzf - -C / && touch /var/lib/origin-desktop-ready',
      )
      .run({
        user: 'root',
        stdin: createReadStream(archive),
        signal: AbortSignal.timeout(120_000),
      });
  });
}

export async function execSandbox(
  sandbox: Sandbox,
  script: string,
  options: ProcessOptions = {},
): Promise<ProcessResult> {
  const {
    cwd,
    env,
    stdin,
    signal,
    timeoutMs = 30_000,
    outputLimit = 256 * 1024,
  } = options;
  signal?.throwIfAborted();
  const timeout = AbortSignal.timeout(timeoutMs);
  const stdout = options.stdout ?? new Tail(outputLimit);
  const stderr = new Tail(outputLimit);
  let exitCode = 0;
  try {
    await sandbox.command('bash', '-c', script).run({
      workingDir: cwd,
      env,
      stdin,
      stdout,
      stderr,
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    });
  } catch (error) {
    signal?.throwIfAborted();
    if (timeout.aborted) {
      exitCode = 124;
    } else if (error instanceof ProcessExitError) {
      exitCode = error.exitCode;
    } else {
      throw error;
    }
  }
  return {
    exitCode,
    stdout: options.stdout ? '' : stdout.toString(),
    stderr: stderr.toString(),
    timedOut: timeout.aborted,
    truncated: stdout.truncated || stderr.truncated,
  };
}

export async function dockerPorts(sandbox: Sandbox, signal?: AbortSignal) {
  const result = await execSandbox(
    sandbox,
    `awk '$4 == "0A" {print $2}' /proc/net/tcp /proc/net/tcp6`,
    { timeoutMs: 4000, signal },
  );
  return [...result.stdout.matchAll(/:([0-9A-F]{4})$/gm)].map(match =>
    Number.parseInt(match[1], 16),
  );
}
