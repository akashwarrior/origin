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
import { docker } from './docker';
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

const updateProject = vi.hoisted(() => vi.fn(async () => undefined));
vi.mock('./limits.server', () => ({ reserveMachine: vi.fn() }));
vi.mock('server-only', () => ({}));
vi.mock('@/lib/github/app.server', () => ({ userToken: vi.fn() }));
vi.mock('@/lib/prisma', () => ({
  default: {
    project: {
      update: updateProject,
      findUniqueOrThrow: async () => ({
        cpus: 8,
        memoryGb: 16,
        repository: 'acme/app',
        branch: 'main',
      }),
    },
  },
}));
vi.mock('./docker', async original => ({
  ...(await original<typeof import('./docker')>()),
  docker: vi.fn(),
}));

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
  vi.mocked(docker).mockImplementation(async (args, options) => {
    if (args[0] === 'inspect') {
      return { ...success, stdout: 'true' };
    }
    if (args[0] !== 'exec') {
      throw new Error('Unexpected Docker invocation');
    }
    const input = join(workspace, '.stdin');
    if (options?.stdin !== undefined) {
      writeFileSync(input, options.stdin);
    }
    const fd = options?.stdin !== undefined ? openSync(input, 'r') : undefined;
    const result = spawnSync(
      'bash',
      ['-c', args.at(-1)!.replaceAll('/workspace/', workspace + '/')],
      {
        cwd: workspace,
        timeout: 5_000,
        stdio: [fd ?? 'ignore', 'pipe', 'pipe'],
        encoding: 'utf8',
        env: { ...process.env, ...options?.env },
      },
    );
    if (fd !== undefined) {
      closeSync(fd);
    }
    if (result.error) {
      throw result.error;
    }
    return {
      ...success,
      stdout: result.stdout,
      stderr: result.stderr,
      exitCode: result.status ?? 1,
    };
  });
});

afterEach(async () => {
  vi.mocked(docker).mockResolvedValue(success);
  await removeMachine(project);
  rmSync(workspace, { recursive: true, force: true });
  vi.resetAllMocks();
});

it('starts a size-limited local session with its own Docker storage', async () => {
  vi.mocked(docker).mockImplementation(async ([command]) => {
    if (command === 'inspect') {
      return { ...success, exitCode: 1, stderr: 'No such container' };
    }
    if (command === 'info') {
      return { ...success, stdout: '16 34359738368' };
    }
    return success;
  });
  await ensureMachine(project);
  const args = vi
    .mocked(docker)
    .mock.calls.find(([args]) => args[0] === 'run')![0];
  expect(args[args.indexOf('--cpus') + 1]).toBe('4');
  expect(args[args.indexOf('--memory') + 1]).toBe('8g');
  expect(args).toContain('--privileged');
  expect(args).toContain(
    `type=volume,source=agent-docker-${project},target=/var/lib/docker`,
  );
  expect(args.join(' ')).not.toContain('docker.sock');
  expect(args.join(' ')).not.toContain('GH_TOKEN');
  expect(vi.mocked(docker).mock.calls.map(([args]) => args[0])).not.toContain(
    'exec',
  );
});

it('keeps machine reads and idle sleep separate from the session activity timestamp', async () => {
  await machineDiff((await runningMachine(project))!);
  vi.mocked(docker).mockResolvedValueOnce({ ...success, stdout: 'false' });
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

it('distinguishes inactive containers from inspection failures while reclaiming quota', async () => {
  vi.mocked(docker).mockImplementation(async args => {
    const name = args.at(-1);
    if (name === machineName('gone')) {
      return { ...success, exitCode: 1, stderr: 'No such container' };
    }
    if (name === machineName('unavailable')) {
      return { ...success, exitCode: 1, stderr: 'daemon unavailable' };
    }
    if (name === machineName('invalid')) {
      return success;
    }
    return { ...success, stdout: 'false' };
  });
  vi.mocked(reserveMachine).mockImplementationOnce(async (_, inspect) => {
    expect(await inspect(project)).toBeNull();
    expect(await inspect('asleep')).toBe('SLEEPING');
    expect(await inspect('gone')).toBe('MISSING');
    await expect(inspect('unavailable')).rejects.toThrow('daemon unavailable');
    await expect(inspect('invalid')).rejects.toThrow(
      'Unexpected Docker machine state',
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
  vi.mocked(docker).mockResolvedValueOnce({
    ...success,
    exitCode: 1,
    stderr: 'daemon busy',
  });
  await expect(removeMachine(project)).rejects.toThrow('daemon busy');
  vi.mocked(docker)
    .mockResolvedValueOnce({
      ...success,
      exitCode: 1,
      stderr: 'No such container',
    })
    .mockResolvedValue(success);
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
  const commands = vi
    .mocked(docker)
    .mock.calls.filter(([args]) => args[0] === 'exec');
  expect(commands).toHaveLength(1);
  expect(commands[0][1]?.env?.AGENT_CMD).toBe(command);
  const pidFile = commands[0][0]
    .at(-1)
    ?.match(/\/tmp\/agent\/cmd-[\w-]+\.pid/)?.[0];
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

it('checks the size of the symlink target before encoding a preview', async () => {
  const target = join(workspace, 'large');
  writeFileSync(target, '');
  truncateSync(target, 16 * 1024 * 1024);
  const link = join(workspace, 'link');
  symlinkSync(target, link);
  await expect(readFileBytes(machine, link, 15 * 1024 * 1024)).rejects.toThrow(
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
  const commands = () =>
    vi.mocked(docker).mock.calls.filter(([args]) => args[0] === 'exec');
  const timeoutMs = commands()[0][1]?.timeoutMs;
  expect(timeoutMs).toBeGreaterThan(0);
  expect(timeoutMs).toBeLessThanOrEqual(30_000);
  await expect(
    runOnMachine(project, 'echo late', options, Date.now() + 1000),
  ).rejects.toThrow('Too little time');
  expect(commands()).toHaveLength(1);
});

it('never wakes a stopped container for a read even if the session still says running', async () => {
  vi.mocked(docker).mockResolvedValueOnce({ ...success, stdout: 'false' });
  expect(await runningMachine(project)).toBeNull();
  expect(vi.mocked(docker).mock.calls.map(([args]) => args[0])).toEqual([
    'inspect',
  ]);
  expect(reserveMachine).not.toHaveBeenCalled();
});

it('restarts and stops the named server independently of foreground commands', async () => {
  const name = `dev--${process.pid}-`;
  const pidFile = `/tmp/agent/bg-${name}.pid`;
  const logFile = `/tmp/agent/bg-${name}.log`;
  try {
    const result = await startBackground(
      machine,
      name,
      'echo listening; exec sleep 30',
      {},
    );
    expect(result.output).toContain('listening');
    const pid = Number(readFileSync(pidFile, 'utf8'));
    expect(
      (await runCommand(machine, 'echo foreground', { timeoutMs: 5000 }))
        .output,
    ).toBe('foreground\n');
    expect(() => process.kill(pid, 0)).not.toThrow();
    await startBackground(machine, name, 'echo restarted; exec sleep 30', {});
    expect(readFileSync(logFile, 'utf8')).toBe('restarted\n');
    expect(Number(readFileSync(pidFile, 'utf8'))).not.toBe(pid);
    await stopBackground(machine, name);
    expect(() => statSync(pidFile)).toThrow(/ENOENT/);
  } finally {
    await stopBackground(machine, name);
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
