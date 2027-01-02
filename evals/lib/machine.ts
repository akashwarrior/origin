import { execFile } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { promisify } from 'node:util';

import type { AgentEnvironment } from '@/ai/environment';
import * as container from '@/lib/sessions/container';
import { docker, dockerLimits } from '@/lib/sessions/docker';
import { ensureImage, IMAGE, WORKSPACE } from '@/lib/sessions/machine-image';
import { DEFAULT_MACHINE } from '@/lib/sessions/machines';

const run = promisify(execFile);

const snapshotScript = readFileSync(
  new URL('./snapshot.py', import.meta.url),
  'utf8',
);
export type EvalMachine = {
  snapshot(): Promise<Record<string, string>>;
  env: AgentEnvironment;
  /** Runs a script as root in the machine, outside anything the agent sees. */
  sh(script: string): Promise<{ exitCode: number; output: string }>;
  copyIn(from: string, to: string): Promise<void>;
  remove(): Promise<void>;
};

export async function startMachine(): Promise<EvalMachine> {
  await ensureImage();
  const name = `eval-${randomUUID().slice(0, 8)}`;
  await run('docker', [
    'run',
    '-d',
    '--rm',
    '--label',
    'agent.eval=1',
    '--name',
    name,
    ...dockerLimits(DEFAULT_MACHINE),
    '--network',
    'none',
    IMAGE,
    'sleep',
    'infinity',
  ]);
  const c: container.Container = {
    kind: 'eval',
    workspace: WORKSPACE,
    execute(script, { cwd, ...options }) {
      return docker(
        [
          'exec',
          ...(options.stdin === undefined ? [] : ['-i']),
          '--workdir',
          cwd ?? WORKSPACE,
          ...Object.keys(options.env ?? {}).flatMap(key => ['-e', key]),
          name,
          'bash',
          '-c',
          script,
        ],
        options,
      );
    },
  };
  return {
    env: container.workspaceTools(c),
    async snapshot() {
      const { stdout, exitCode, truncated } = await container.exec(
        c,
        'python3 -',
        { stdin: snapshotScript, timeoutMs: 15_000 },
      );
      if (exitCode || truncated) {
        throw new Error('Could not measure workspace changes');
      }
      return JSON.parse(stdout);
    },
    async sh(script) {
      const result = await container.exec(c, script, {
        timeoutMs: 300_000,
        outputLimit: 4 * 1024 * 1024,
      });
      if (result.timedOut) {
        throw new Error(`Eval script timed out: ${script}`);
      }
      if (result.truncated) {
        throw new Error(`Eval script output truncated: ${script}`);
      }
      return {
        exitCode: result.exitCode,
        output: result.stdout + result.stderr,
      };
    },
    async copyIn(from, to) {
      await run('docker', ['cp', from, `${name}:${to}`]);
    },
    async remove() {
      await run('docker', ['rm', '-f', name]).catch(() => undefined);
    },
  };
}
