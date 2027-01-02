import 'server-only';

import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { promisify } from 'node:util';

import { isRepositoryName } from '@/lib/github/repository-name';
import { userToken } from '@/lib/github/app.server';
import { HttpError } from '@/lib/http.server';
import { BRAND } from '@/lib/brand';
import { gitAuthHeader } from '@/lib/github/client.server';
import {
  exec,
  localFileChunks,
  shellQuote as quote,
  type Workspace,
} from './container';
import { withTempFile } from './daytona';
import { finishTogether } from './machine-runtime';
import type { SessionMachine } from './machine.server';

export function repositoryUrl(repo: string) {
  if (!isRepositoryName(repo)) {
    throw new Error('Invalid GitHub repository.');
  }
  return `https://github.com/${repo}.git`;
}

const run = promisify(execFile);
const timeout = 600_000;

// A new bare repo has no worktree, user config, remote helpers, or hooks from the machine.
export async function withBareRepo<T>(work: (dir: string) => Promise<T>) {
  const dir = await mkdtemp(join(tmpdir(), 'origin-git-'));
  try {
    await hostGit(dir, ['init', '--bare', '--template=']);
    return await work(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

async function hostGit(
  cwd: string,
  args: string[],
  token?: string,
  signal?: AbortSignal,
) {
  const env = {
    NODE_ENV: process.env.NODE_ENV,
    PATH: process.env.PATH,
    HOME: cwd,
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_GLOBAL: '/dev/null',
    GIT_TERMINAL_PROMPT: '0',
    GIT_ALLOW_PROTOCOL: 'https',
    ...(token && {
      GIT_CONFIG_COUNT: '1',
      GIT_CONFIG_KEY_0: 'http.https://github.com/.extraheader',
      GIT_CONFIG_VALUE_0: gitAuthHeader(token),
    }),
  };
  try {
    const { stdout } = await run(
      'git',
      [
        '-c',
        'core.hooksPath=/dev/null',
        '-c',
        'http.followRedirects=false',
        ...args,
      ],
      {
        cwd,
        timeout,
        signal,
        env,
        encoding: 'utf8',
      },
    );
    return stdout.trim();
  } catch (error) {
    signal?.throwIfAborted();
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
      throw new Error("Git is missing from the agent worker's PATH.");
    }
    throw new Error(
      `Git ${args[0]} failed. Check the branch, GitHub permissions and remote history.`,
    );
  }
}

// Never extract an archive supplied by the sandbox on the host.
async function downloadBundle(
  machine: Workspace,
  command: string,
  file: string,
  signal?: AbortSignal,
) {
  const maxBytes = 256 * 1024 * 1024;
  const cancel = AbortSignal.any([
    AbortSignal.timeout(timeout),
    ...(signal ? [signal] : []),
  ]);
  if (machine.kind === 'daytona') {
    const { sandbox } = machine;
    return withTempFile(sandbox, async path => {
      const { exitCode } = await sandbox.process.run(
        { argv: ['bash', '-c', `${command} > ${path}`] },
        { executionTimeoutSeconds: timeout / 1000, signal: cancel },
      );
      if (exitCode !== 0) {
        throw new Error('Git transfer failed.');
      }
      // The SDK catches exceptions from progress callbacks. Abort the transfer to enforce the cap.
      const limit = new AbortController();
      await sandbox.fs.downloadFile(path, file, {
        signal: AbortSignal.any([cancel, limit.signal]),
        onProgress(bytes, total) {
          if (bytes > maxBytes || (total && total > maxBytes)) {
            limit.abort(new Error('The PR bundle exceeds 256 MiB.'));
          }
        },
      });
    });
  }
  const temp = `/tmp/agent/${randomUUID()}.bundle`;
  try {
    await machine.sandbox
      .command('bash', '-c', `${command} > ${temp}`)
      .run({ signal: cancel });
    await pipeline(
      localFileChunks(machine, temp, maxBytes, cancel),
      createWriteStream(file),
      { signal: cancel },
    );
  } finally {
    await machine.sandbox.exec(['rm', '-f', temp], {
      signal: AbortSignal.timeout(5000),
    });
  }
}

export function checkoutPath(workspace: string, repository: string) {
  return workspace + '/' + repository.split('/')[1];
}

// Only the main agent prepares a checkout. A retry must preserve the user's current branch and edits.
export async function checkoutRepository(
  machine: SessionMachine,
  repository: string,
  branch: string | null,
  userId: string,
  signal: AbortSignal,
  onClone?: () => void,
) {
  const url = repositoryUrl(repository);
  if (!branch) {
    throw new HttpError(409, 'The selected repository has no branch.');
  }
  const path = checkoutPath(machine.workspace, repository);
  const existing = `test -d ${quote(path)}/.git`;
  const stage = `exec 9<.
flock -w 150 9
${existing} && exit 0
test ! -e ${quote(path)}
staging=$(mktemp -d .checkout-XXXXXXXX)
trap 'rm -rf -- "$staging"' EXIT`;

  if (machine.kind === 'daytona') {
    // The remote existence check runs inside the clone command. Only a fresh machine is known empty.
    if (machine.startup?.action === 'create') {
      onClone?.();
    }
    const result = await exec(
      machine,
      `set -eu
${existing} && exit 0
${stage}
GIT_TERMINAL_PROMPT=0 git clone --branch ${quote(branch)} -- ${quote(url)} "$staging/repo"
mv -T -- "$staging/repo" ${quote(path)}`,
      { signal, timeoutMs: 180_000 },
    );
    signal.throwIfAborted();
    if (result.exitCode !== 0) {
      throw new HttpError(
        409,
        'Could not check out the selected repository. Check the branch, GitHub access and workspace path.',
      );
    }
    return;
  }

  const check = await exec(machine, existing, { signal, timeoutMs: 15_000 });
  if (!check.exitCode) {
    return;
  }
  onClone?.();
  const token = await userToken(userId);
  await withBareRepo(async dir => {
    const file = join(dir, 'checkout.bundle');
    await hostGit(dir, ['check-ref-format', '--branch', branch]);
    const head = await hostGit(
      dir,
      ['ls-remote', '--symref', url, 'HEAD'],
      token,
      signal,
    );
    const defaultBranch = /^ref: refs\/heads\/(.+)\tHEAD$/m.exec(head)?.[1];
    if (!defaultBranch) {
      throw new Error("Could not determine the repository's default branch.");
    }
    const refs = [...new Set([branch, defaultBranch])].map(
      name => 'refs/heads/' + name,
    );
    await hostGit(
      dir,
      ['fetch', '--no-tags', url, ...refs.map(ref => ref + ':' + ref)],
      token,
      signal,
    );
    await hostGit(dir, ['symbolic-ref', 'HEAD', 'refs/heads/' + defaultBranch]);
    await hostGit(dir, ['bundle', 'create', file, 'HEAD', ...refs]);
    await machine.sandbox
      .command(
        'bash',
        '-c',
        `set -eu
cd -- ${quote(machine.workspace)}
${stage}
cat > "$staging/checkout.bundle"
git clone --quiet --branch ${quote(branch)} "$staging/checkout.bundle" "$staging/repo"
git -C "$staging/repo" remote set-url origin ${quote(url)}
git -C "$staging/repo" remote set-head origin ${quote(defaultBranch)}
mv -T -- "$staging/repo" ${quote(path)}`,
      )
      .run({
        stdin: createReadStream(file),
        signal: AbortSignal.any([signal, AbortSignal.timeout(timeout)]),
      });
  });
}

export async function importCommits(
  dir: string,
  file: string,
  base: string,
  head: string,
) {
  const refs = await hostGit(dir, [
    '-c',
    'fetch.fsckObjects=true',
    'bundle',
    'unbundle',
    file,
  ]);
  if (refs !== head + ' HEAD') {
    throw new Error('The branch changed during transfer. Retry the PR.');
  }
  await hostGit(dir, ['merge-base', '--is-ancestor', base, head]);
}

export async function remoteBranchHead(
  repository: string,
  branch: string,
  token: string,
  signal: AbortSignal,
) {
  const ref = 'refs/heads/' + branch;
  return withBareRepo(async dir => {
    await hostGit(dir, ['check-ref-format', '--branch', branch]);
    const line = await hostGit(
      dir,
      ['ls-remote', '--refs', repositoryUrl(repository), ref],
      token,
      signal,
    );
    if (!line) {
      return null;
    }
    const [sha, name] = line.split('\t');
    if (!/^[a-f0-9]{40}$/.test(sha) || name !== ref) {
      throw new Error('Could not verify the remote branch head.');
    }
    return sha;
  });
}

export async function publishBranch(
  machine: Workspace,
  repo: string,
  repoPath: string,
  branch: string,
  base: string,
  token: string,
  signal: AbortSignal,
  expected: { head: string; previousHead: string | null },
  beforePush: () => Promise<void>,
) {
  const url = repositoryUrl(repo);
  if (branch === base || !branch.startsWith(BRAND.branchPrefix + '/')) {
    throw new Error('Push a separate agent/<topic> branch.');
  }
  const cwd = quote(repoPath);
  await withBareRepo(async dir => {
    await finishTogether(
      [branch, base].map(name =>
        hostGit(dir, ['check-ref-format', '--branch', name]),
      ),
    );
    const refs = await exec(
      machine,
      `git rev-parse --verify ${quote('refs/heads/' + branch)} && git merge-base HEAD ${quote('refs/remotes/origin/' + base)}`,
      { cwd: repoPath, signal, timeoutMs: 30_000 },
    );
    const [head, parent] = refs.stdout.trim().split('\n');
    if (
      refs.exitCode ||
      ![head, parent].every(id => /^[a-f0-9]{40}$/.test(id)) ||
      head !== expected.head ||
      head === parent
    ) {
      throw new Error(
        'Make a commit on the PR branch and check the base branch before publishing.',
      );
    }
    // Only new commits cross the sandbox boundary. Fetch the common ancestor from GitHub directly.
    const file = join(dir, 'changes.bundle');
    await finishTogether([
      downloadBundle(
        machine,
        `cd -- ${cwd} && git bundle create - HEAD ^${parent}`,
        file,
        signal,
      ),
      hostGit(
        dir,
        [
          'fetch',
          '--depth=1',
          '--no-tags',
          url,
          parent + ':refs/heads/ancestor',
        ],
        token,
        signal,
      ),
    ]);
    await importCommits(dir, file, parent, head);
    // Require both fast-forward ancestry and the exact ref we inspected, including an absent ref.
    if (expected.previousHead) {
      await hostGit(dir, [
        'merge-base',
        '--is-ancestor',
        expected.previousHead,
        head,
      ]);
    }
    const ref = 'refs/heads/' + branch;
    await beforePush();
    signal.throwIfAborted();
    await hostGit(
      dir,
      [
        'push',
        '--force-with-lease=' + ref + ':' + (expected.previousHead ?? ''),
        url,
        head + ':' + ref,
      ],
      token,
      signal,
    );
    await exec(
      machine,
      `git update-ref ${quote('refs/remotes/origin/' + branch)} ${head} && git branch --set-upstream-to=${quote('origin/' + branch)} ${quote(branch)}`,
      { cwd: repoPath, timeoutMs: 15_000 },
    ).catch(() => undefined);
  });
}
