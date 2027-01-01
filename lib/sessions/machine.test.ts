import { execFileSync, spawnSync } from 'node:child_process';
import {
  closeSync,
  mkdtempSync,
  openSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  truncateSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { SandboxError } from '@docker/sandbox-sdk';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import {
  machineDiff,
  machineFileDiff,
  machineGitStatus,
} from './changes.server';
import {
  FileConflict,
  readFile,
  readFileBytes,
  runCommand,
  startBackground,
  stopBackground,
  writeFile,
} from './container';
import { execSandbox } from './docker-machine.server';
import { reserveMachine } from './limits.server';
import { describeWorkspace } from './session-context.server';
import { machineName } from './machine-runtime';
import {
  runOnMachine,
  runningMachine,
  listMachineFiles,
  searchMachineFiles,
  ensureMachine,
  removeMachine,
  sleepMachine,
} from './machine.server';

const localProject = vi.hoisted(() =>
  vi.fn(() => ({
    cpus: 8,
    memoryGb: 16,
    machineState: 'NONE',
    sandboxId: null,
    repository: 'acme/app',
    branch: 'main',
  })),
);
const updateProject = vi.hoisted(() => vi.fn(async () => undefined));
vi.mock('./limits.server', () => ({ reserveMachine: vi.fn() }));
vi.mock('server-only', () => ({}));
vi.mock('@/lib/github/app.server', () => ({ userToken: vi.fn() }));
vi.mock('@/lib/prisma', () => ({
  default: {
    project: {
      update: updateProject,
      findUniqueOrThrow: localProject,
    },
  },
}));
const sdk = vi.hoisted(() => ({
  create: vi.fn(),
  getByDisplayName: vi.fn(),
  start: vi.fn(),
  stop: vi.fn(),
  delete: vi.fn(),
  createPort: vi.fn(),
}));
vi.mock('@docker/sandbox-sdk', async original => ({
  ...(await original<typeof import('@docker/sandbox-sdk')>()),
  Client: { local: () => ({ sandboxes: sdk }) },
}));
vi.mock('./machine-image', async original => ({
  ...(await original<typeof import('./machine-image')>()),
  sandboxTools: () => '/dev/null',
}));
vi.mock('./docker-machine.server', async original => ({
  ...(await original<typeof import('./docker-machine.server')>()),
  execSandbox: vi.fn(),
}));

function sandbox(name: string, status = 'running') {
  return {
    info: () => ({ status, environment: { ORIGIN_SESSION: name } }),
    command: () => ({ run: vi.fn() }),
    start: sdk.start,
    stop: sdk.stop,
    delete: sdk.delete,
    createPort: sdk.createPort,
  };
}

const missing = new SandboxError('Missing sandbox', { code: 'not_found' });

let workspace: string;
const project = 'test-only';
const machine = { name: machineName(project), workspace: '/workspace' };
const git = (...args: string[]) =>
  execFileSync('git', args, {
    cwd: workspace,
    stdio: ['ignore', 'pipe', 'pipe'],
    timeout: 5000,
  });
const success = {
  stdout: '',
  stderr: '',
  exitCode: 0,
  truncated: false,
  timedOut: false,
};

// Run the actual file and diff scripts against a throwaway checkout. No Docker daemon or network.
beforeEach(() => {
  workspace = mkdtempSync(join(tmpdir(), 'origin-test-'));
  sdk.getByDisplayName.mockImplementation(async name => sandbox(name));
  vi.mocked(execSandbox).mockImplementation(async (_, script, options) => {
    const input = join(workspace, '.stdin');
    if (options?.stdin !== undefined) {
      writeFileSync(input, options.stdin);
    }
    const fd = options?.stdin !== undefined ? openSync(input, 'r') : undefined;
    const result = spawnSync(
      'bash',
      ['-c', script.replaceAll('/workspace/', workspace + '/')],
      {
        cwd: workspace,
        maxBuffer: 3 * 1024 * 1024,
        timeout: 5_000,
        stdio: [fd ?? 'ignore', 'pipe', 'pipe'],
        env: { ...process.env, ...options?.env },
      },
    );
    if (fd !== undefined) {
      closeSync(fd);
    }
    if (result.error) {
      throw result.error;
    }
    options?.stdout?.write(result.stdout);
    return {
      ...success,
      stdout: result.stdout.toString(),
      stderr: result.stderr.toString(),
      exitCode: result.status ?? 1,
    };
  });
});

afterEach(async () => {
  sdk.getByDisplayName.mockRejectedValue(missing);
  await removeMachine(project);
  rmSync(workspace, { recursive: true, force: true });
  vi.resetAllMocks();
});

it('does not silently replace a missing workspace when waking a session', async () => {
  sdk.getByDisplayName.mockRejectedValueOnce(missing);
  localProject.mockReturnValueOnce({
    ...localProject(),
    machineState: 'SLEEPING',
  });
  await expect(ensureMachine(project)).rejects.toThrow('sandbox is missing');
  expect(reserveMachine).not.toHaveBeenCalled();
  expect(sdk.create).not.toHaveBeenCalled();
});

it('isolates new sessions and cleans up when the controller port cannot be published', async () => {
  sdk.getByDisplayName.mockRejectedValueOnce(missing);
  sdk.create.mockResolvedValueOnce(sandbox(machine.name));
  sdk.createPort.mockRejectedValueOnce(new Error('port unavailable'));
  await expect(ensureMachine(project)).rejects.toThrow('port unavailable');
  const [request] = sdk.create.mock.calls[0];
  expect(request.automaticBinding).toBe(false);
  expect(request.resources.cpus).toBeLessThanOrEqual(4);
  expect(request.resources.memoryMib).toBeLessThanOrEqual(8192);
  expect(request.storageMounts).toBeUndefined();
  expect(sdk.delete).toHaveBeenCalledOnce();
});

it('keeps machine reads and idle sleep separate from the session activity timestamp', async () => {
  await machineDiff((await runningMachine(project))!);
  sdk.getByDisplayName.mockResolvedValueOnce(sandbox(machine.name, 'stopped'));
  await sleepMachine(project);
  expect(updateProject.mock.calls).toEqual([
    [
      {
        where: { id: project },
        data: {
          machineState: 'SLEEPING',
          machineError: null,
          bootStartedAt: null,
        },
      },
    ],
  ]);
});

it('distinguishes inactive sandboxes from inspection failures while reclaiming quota', async () => {
  sdk.getByDisplayName.mockImplementation(async name => {
    if (name === machineName('gone')) {
      throw missing;
    }
    if (name === machineName('unavailable')) {
      throw new Error('daemon unavailable');
    }
    return sandbox(
      name,
      name === machineName('invalid') ? 'failed' : 'stopped',
    );
  });
  vi.mocked(reserveMachine).mockImplementationOnce(async (_, inspect) => {
    expect(await inspect(project)).toBeNull();
    expect(await inspect('asleep')).toBe('SLEEPING');
    expect(await inspect('gone')).toBe('MISSING');
    await expect(inspect('unavailable')).rejects.toThrow('daemon unavailable');
    await expect(inspect('invalid')).rejects.toThrow(
      'Docker sandbox is failed',
    );
  });
  await ensureMachine(project);
  expect(reserveMachine).toHaveBeenCalledOnce();
});

it('preserves the machine version on a stale save and keeps permissions on success', async () => {
  const machine = { name: 'ignored', workspace };
  const path = join(workspace, 'file with spaces');
  writeFileSync(path, 'original', { mode: 0o755 });
  const initial = await readFile(machine, path);
  const saved = await writeFile(
    machine,
    path,
    'new',
    undefined,
    initial.revision,
  );
  expect(statSync(path).mode & 0o777).toBe(0o755);
  expect((await readFile(machine, path)).revision).toBe(saved.revision);
  await expect(
    writeFile(machine, path, 'stale', undefined, initial.revision),
  ).rejects.toBeInstanceOf(FileConflict);
  expect(readFileSync(path, 'utf8')).toBe('new');
});

it('lists changed paths independently from a multi-megabyte patch and bounds each preview', async () => {
  git('init', '-q');
  const name = 'large [1].txt';
  writeFileSync(join(workspace, name), 'old\n');
  git('add', '.');
  git(
    '-c',
    'user.name=Test',
    '-c',
    'user.email=test@example.test',
    'commit',
    '-qm',
    'initial',
  );
  writeFileSync(join(workspace, name), 'changed line\n'.repeat(400_000));
  writeFileSync(join(workspace, 'new file'), 'another\n');
  const index = await machineDiff(machine);
  expect(index.truncated).toBe(false);
  expect(index.repos[0].files).toMatchObject([
    { path: name, added: 400_000, removed: 1 },
    { path: 'new file', untracked: true },
  ]);
  const preview = await machineFileDiff(machine, '.', name);
  expect(preview.truncated).toBe(true);
  expect(preview.chunk).toMatch(/^diff --git /);
  expect((await machineFileDiff(machine, '.', 'new file')).chunk).toContain(
    '+another',
  );
});

it('reports Docker failures and tolerates missing resources on a retry', async () => {
  sdk.getByDisplayName.mockRejectedValueOnce(new Error('daemon busy'));
  await expect(removeMachine(project)).rejects.toThrow('daemon busy');
  sdk.getByDisplayName.mockRejectedValueOnce(missing);
  await expect(removeMachine(project)).resolves.toBeUndefined();
});

it('preserves the exit status and cleans up the shell PID in one execution', async () => {
  const command = 'echo failure >&2; exit 17';
  const logFile = join(workspace, 'test output.log');
  const result = await runCommand(machine, command, {
    logFile,
    timeoutMs: 5000,
  });
  expect(readFileSync(logFile, 'utf8')).toBe('failure\n');
  expect(result).toMatchObject({
    exitCode: 17,
    output: 'failure\n',
    timedOut: false,
  });
  const commands = vi.mocked(execSandbox).mock.calls;
  expect(commands).toHaveLength(1);
  expect(commands[0][2]?.env?.AGENT_CMD).toBe(command);
  const pidFile = commands[0][1].match(/\/tmp\/agent\/cmd-[\w-]+\.pid/)?.[0];
  expect(pidFile).toBeDefined();
  expect(() => statSync(pidFile!)).toThrow(/ENOENT/);
});

it('keeps literal Git filenames and consumes the source path of a rename', async () => {
  git('init', '-q');
  writeFileSync(join(workspace, 'original'), 'a');
  git('add', 'original');
  git(
    '-c',
    'user.name=Test',
    '-c',
    'user.email=test@example.com',
    'commit',
    '-qm',
    'init',
  );
  git('mv', 'original', '日本語 -> new');
  writeFileSync(join(workspace, 'untracked\\name'), 'b');
  expect(await machineGitStatus(machine)).toEqual({
    '日本語 -> new': 'M',
    'untracked\\name': 'U',
  });
});

it('reads binary files exactly up to the byte limit, including through symlinks', async () => {
  const target = join(workspace, 'large');
  const link = join(workspace, 'link');
  symlinkSync(target, link);
  const bytes = Buffer.alloc(2 * 1024 * 1024 + 1);
  bytes.set([0, 255, 128, 42], bytes.length - 4);
  writeFileSync(target, bytes);
  expect((await readFileBytes(machine, link, bytes.length)).equals(bytes)).toBe(
    true,
  );
  truncateSync(target, 16 * 1024 * 1024);
  await expect(readFileBytes(machine, link, bytes.length)).rejects.toThrow(
    'File exceeds',
  );
});

it('bounds shell work by the remaining worker time and refuses a late command', async () => {
  const options = { timeoutMs: 120_000 };
  const result = await runOnMachine(
    project,
    'echo ready',
    options,
    Date.now() + 45_000,
  );
  expect(result.output).toBe('ready\n');
  const commands = vi.mocked(execSandbox).mock.calls;
  const timeoutMs = commands[0][2]?.timeoutMs;
  expect(timeoutMs).toBeGreaterThan(0);
  expect(timeoutMs).toBeLessThanOrEqual(30_000);
  await expect(
    runOnMachine(project, 'echo late', options, Date.now() + 1000),
  ).rejects.toThrow('Too little time');
  expect(commands).toHaveLength(1);
});

it('never wakes a stopped sandbox for a read even if the session still says running', async () => {
  sdk.getByDisplayName.mockResolvedValueOnce(sandbox(machine.name, 'stopped'));
  expect(await runningMachine(project)).toBeNull();
  expect(sdk.start).not.toHaveBeenCalled();
  expect(reserveMachine).not.toHaveBeenCalled();
});

it('restarts and stops the named server independently of foreground commands', async () => {
  const evalMachine = {
    ...machine,
    execute: execSandbox.bind(null, machine.name),
  };
  const name = `dev--${process.pid}-`;
  const pidFile = `/tmp/agent/bg-${name}.pid`;
  const logFile = `/tmp/agent/bg-${name}.log`;
  try {
    const result = await startBackground(
      evalMachine,
      name,
      'echo listening; exec sleep 30',
      {},
    );
    expect(result.output).toContain('listening');
    const pid = Number(readFileSync(pidFile, 'utf8'));
    expect(
      (await runCommand(evalMachine, 'echo foreground', { timeoutMs: 5000 }))
        .output,
    ).toBe('foreground\n');
    expect(() => process.kill(pid, 0)).not.toThrow();
    await startBackground(
      evalMachine,
      name,
      'echo restarted; exec sleep 30',
      {},
    );
    expect(readFileSync(logFile, 'utf8')).toBe('restarted\n');
    expect(Number(readFileSync(pidFile, 'utf8'))).not.toBe(pid);
    await stopBackground(evalMachine, name);
    expect(() => statSync(pidFile)).toThrow(/ENOENT/);
  } finally {
    await stopBackground(evalMachine, name);
    rmSync(logFile, { force: true });
  }
});

it('includes loose files and dotfiles in the agent’s workspace context', async () => {
  writeFileSync(join(workspace, 'main.ts'), '');
  writeFileSync(join(workspace, '.gitignore'), '');
  const listing = await describeWorkspace(project);
  expect(listing).toContain('main.ts');
  expect(listing).toContain('.gitignore');
});

it('preserves repository and file names containing line breaks and search delimiters', async () => {
  const repo = 'repo\nname';
  git('init', '-q', repo);
  const file = 'example:42:input\n.txt';
  const path = repo + '/' + file;
  writeFileSync(join(workspace, path), 'hit:12:text\n');
  expect(await listMachineFiles(machine)).toContain(path);
  expect((await machineGitStatus(machine))[path]).toBe('U');
  expect((await machineDiff(machine)).repos).toMatchObject([
    { repo, files: [{ path: file }] },
  ]);
  expect((await searchMachineFiles(machine, 'hit')).matches).toEqual([
    { path, line: 1, text: 'hit:12:text' },
  ]);
});

it.each([500, 501])(
  'reports truncation only when there are extra results (%i hits)',
  async count => {
    writeFileSync(join(workspace, 'main.ts'), 'hit\n'.repeat(count));
    const result = await searchMachineFiles(machine, 'hit');
    expect(result.matches).toHaveLength(500);
    expect(result.truncated).toBe(count > 500);
  },
);

it('keeps a shared boot alive when the first caller cancels', async () => {
  const inspected = Promise.withResolvers<ReturnType<typeof sandbox>>();
  sdk.getByDisplayName.mockReturnValueOnce(inspected.promise);
  const first = new AbortController();
  const pending = ensureMachine(project, first.signal);
  const second = ensureMachine(project);
  first.abort();
  await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
  inspected.resolve(sandbox(machine.name, 'stopped'));
  await expect(second).resolves.toMatchObject({ name: machine.name });
  expect(sdk.start).toHaveBeenCalledOnce();
});

it('does not mark a sleeping machine as failed when its owner is at capacity', async () => {
  sdk.getByDisplayName.mockResolvedValueOnce(sandbox(machine.name, 'stopped'));
  vi.mocked(reserveMachine).mockRejectedValueOnce(new Error('no free slot'));
  await expect(ensureMachine(project)).rejects.toThrow('no free slot');
  expect(updateProject).not.toHaveBeenCalled();
});
