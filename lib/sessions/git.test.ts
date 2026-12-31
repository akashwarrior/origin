import { execFileSync, spawnSync } from 'node:child_process';
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';

import { daytonaToolbox } from './daytona';
import {
  checkoutRepository,
  importCommits,
  repositoryUrl,
  withBareRepo,
} from './git.server';

vi.mock('./daytona', () => ({ daytonaToolbox: vi.fn() }));
vi.mock('server-only', () => ({}));
vi.mock('@/lib/auth', () => ({ auth: {} }));

const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    timeout: 5000,
  }).trim();

it('accepts only a GitHub owner and repository, never remote URLs or path traversal', () => {
  expect(repositoryUrl('acme/app')).toBe('https://github.com/acme/app.git');
  for (const invalid of [
    'acme/..',
    'foo/.',
    'acme/a?redirect=1',
    'https://other.example/acme/app',
    'a/b/c',
  ]) {
    expect(() => repositoryUrl(invalid)).toThrow();
  }
});

it('transfers new commits twice without copying sandbox config, hooks or working tree files', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'origin-transfer-'));
  try {
    const source = join(dir, 'sandbox');
    const remote = join(dir, 'remote');
    git(dir, 'init', '-b', 'main', source);
    git(source, 'config', 'user.name', 'Test');
    git(source, 'config', 'user.email', 'local@example.test');
    git(source, 'commit', '--allow-empty', '-m', 'initial');
    git(source, 'commit', '--allow-empty', '-m', 'base');
    git(dir, 'clone', '--bare', source, remote);
    const base = git(source, 'rev-parse', 'HEAD');
    git(source, 'checkout', '-b', 'agent/change');
    git(source, 'config', 'core.hooksPath', '/untrusted');
    for (const change of ['a', 'b']) {
      writeFileSync(join(source, change), change);
      git(source, 'add', change);
      git(source, 'commit', '-m', change);
      writeFileSync(join(source, 'draft'), 'uncommitted');
      const head = git(source, 'rev-parse', 'HEAD');
      await withBareRepo(async work => {
        const file = join(work, 'changes.bundle');
        git(source, 'bundle', 'create', file, 'HEAD', '^' + base);
        git(
          work,
          'fetch',
          '--depth=1',
          '--no-tags',
          remote,
          base + ':refs/heads/ancestor',
        );
        await expect(importCommits(work, file, base, base)).rejects.toThrow(
          'branch changed',
        );
        await importCommits(work, file, base, head);
        expect(git(work, 'config', '--local', '--list')).not.toContain(
          'untrusted',
        );
        git(work, 'push', remote, head + ':refs/heads/agent/change');
        expect(git(remote, 'rev-parse', 'agent/change')).toBe(head);
        expect(git(remote, 'ls-tree', '--name-only', head)).not.toContain(
          'draft',
        );
        expect(git(remote, 'rev-parse', 'main')).toBe(base);
      });
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

it('retries a failed agent checkout without resetting the working branch or local edits', async () => {
  const home = mkdtempSync(join(tmpdir(), 'origin-checkout-'));
  try {
    const remote = join(home, 'source');
    const workspace = join(home, 'workspace');
    mkdirSync(workspace);
    const repo = join(workspace, 'app');
    const branch = "topic/it's-ready";
    git(home, 'init', '-q', '-b', branch, remote);
    git(
      remote,
      '-c',
      'user.name=Test',
      '-c',
      'user.email=test@example.org',
      'commit',
      '--allow-empty',
      '-m',
      'initial',
    );
    const machine = { name: 'test', remote: true, workspace };
    const checkout = (ref: string) =>
      checkoutRepository(
        machine,
        'acme/app',
        ref,
        'owner',
        AbortSignal.timeout(5000),
      );
    vi.mocked(daytonaToolbox, { partial: true }).mockResolvedValue({
      execute: async (script, _timeout, _signal, cwd) => {
        const result = spawnSync('bash', ['-c', script], {
          cwd,
          encoding: 'utf8',
          timeout: 5000,
          env: {
            NODE_ENV: 'test',
            HOME: home,
            PATH: process.env.PATH,
            GIT_CONFIG_NOSYSTEM: '1',
            GIT_CONFIG_GLOBAL: '/dev/null',
            GIT_ALLOW_PROTOCOL: 'file',
            GIT_CONFIG_COUNT: '1',
            GIT_CONFIG_KEY_0: 'url.file://' + remote + '.insteadOf',
            GIT_CONFIG_VALUE_0: 'https://github.com/acme/app.git',
          },
        });
        if (result.error) {
          throw result.error;
        }
        return {
          exitCode: result.status!,
          stdout: result.stdout,
          stderr: result.stderr,
          reason: 'exited' as const,
          processId: 'test',
          output: result.stdout,
          logs: [],
        };
      },
    });
    await expect(checkout('missing')).rejects.toThrow('Could not check out');
    expect(readdirSync(workspace)).toEqual([]);
    await checkout(branch);
    expect(git(repo, 'branch', '--show-current')).toBe(branch);
    git(repo, 'switch', '-c', 'agent/changes');
    writeFileSync(join(repo, 'draft'), 'unsaved work');
    await checkout(branch);
    expect(git(repo, 'branch', '--show-current')).toBe('agent/changes');
    expect(readFileSync(join(repo, 'draft'), 'utf8')).toBe('unsaved work');
  } finally {
    vi.mocked(daytonaToolbox).mockReset();
    rmSync(home, { recursive: true, force: true });
  }
});
