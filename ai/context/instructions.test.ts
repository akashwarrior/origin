import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

import { CONTEXT_BUDGET } from '@/ai/context/budget';
import {
  agentInstructions,
  readRepositories,
  repositoryName,
  turnContext,
} from '@/ai/context/instructions';
import { fakeEnv, memoryStore } from '@/ai/test/fakes';

const RS = '\u001e';
const file = (content: string) =>
  `${RS}file\t/workspace/app/AGENTS.md\n${Buffer.from(content).toString('base64')}`;
const machine = [
  `${RS}repo\t/workspace/app\thttps://github.com/acme/app.git\n`,
  file('Use pnpm. Run pnpm test before pushing.\n'),
  `${RS}repo\t/workspace/lib\tgit@github.com:acme/lib.git\n`,
].join('');

describe('repositoryName', () => {
  it('reads owner/name from https and ssh remotes', () => {
    expect(repositoryName('https://github.com/acme/app.git')).toBe('acme/app');
    expect(repositoryName('git@github.com:acme/lib.git\n')).toBe('acme/lib');
    expect(repositoryName('ssh://git@github.com/acme/lib.git')).toBe(
      'acme/lib',
    );
    expect(repositoryName('https://notgithub.com/acme/app.git')).toBeNull();
    expect(repositoryName('https://gitlab.com/acme/app')).toBeNull();
  });
});

describe('readRepositories', () => {
  it('parses repositories and their guidance files', async () => {
    const result = await readRepositories(fakeEnv({ inspect: () => machine }));
    expect(result.repositories).toEqual([
      { path: '/workspace/app', fullName: 'acme/app' },
      { path: '/workspace/lib', fullName: 'acme/lib' },
    ]);
    expect(result.guidance).toEqual([
      {
        path: '/workspace/app/AGENTS.md',
        content: 'Use pnpm. Run pnpm test before pushing.',
        truncated: false,
      },
    ]);
  });
});

describe('agentInstructions', () => {
  const notes = [
    {
      id: 'n1',
      repository: null,
      content: 'Prefers small pull requests.',
      updatedAt: new Date(),
    },
    {
      id: 'n2',
      repository: 'acme/app',
      content: 'Tests need Postgres running.',
      updatedAt: new Date(),
    },
    {
      id: 'n3',
      repository: 'other/repo',
      content: 'Unrelated.',
      updatedAt: new Date(),
    },
  ];

  it('orders prompt, memory, then guidance, and leaves out anything that changes every turn', async () => {
    const env = {
      ...fakeEnv({ inspect: () => machine }),
      memory: memoryStore(notes),
    };
    const instructions = await agentInstructions(env);
    expect(instructions).not.toMatch(/\d{4}-\d{2}-\d{2}/);
    expect(await agentInstructions(env)).toBe(instructions);
    const order = ['# Tasks', '# Memory', '# Repository guidance'].map(
      heading => instructions.indexOf(heading),
    );
    expect(
      order.every((index, i) => index > 0 && (i === 0 || index > order[i - 1])),
    ).toBe(true);
    expect(instructions).toContain(
      '[n1] (about the user) Prefers small pull requests.',
    );
    expect(instructions).toContain(
      '[n2] (acme/app) Tests need Postgres running.',
    );
    expect(instructions).not.toContain('Unrelated.');
    expect(instructions).toContain('Use pnpm. Run pnpm test before pushing.');
  });

  it('keeps user memory when the machine cannot be read', async () => {
    const env = {
      ...fakeEnv(),
      inspect: async () => {
        throw new Error('machine asleep');
      },
      memory: memoryStore(notes),
    };
    const instructions = await agentInstructions(env);
    expect(instructions).not.toContain('# Repository guidance');
    // Notes about the user don't depend on the machine.
    expect(instructions).toContain('Prefers small pull requests.');
  });

  it('marks one clipped file even if the byte limit splits a character or leaves only spaces', async () => {
    const workspace = await mkdtemp(path.join(tmpdir(), 'agent-guidance-'));
    try {
      await mkdir(path.join(workspace, '.git'));
      const env = fakeEnv({
        inspect: script =>
          execFileSync('bash', ['-c', script], {
            env: { ...process.env, WORKSPACE: workspace },
            encoding: 'utf8',
          }),
      });
      const { guidanceFileBytes: limit } = CONTEXT_BUDGET;
      const target = path.join(workspace, 'AGENTS.md');
      await writeFile(target, 'y'.repeat(limit));
      expect(await agentInstructions(env)).not.toContain('[truncated');
      for (const content of [
        'y'.repeat(limit - 1) + '😀',
        ' '.repeat(limit + 1),
      ]) {
        await writeFile(target, content);
        const instructions = await agentInstructions(env);
        expect(instructions).toContain(
          '[truncated; read the file for the rest]',
        );
        expect(instructions).not.toContain('�');
      }
    } finally {
      await rm(workspace, { recursive: true, force: true });
    }
  });

  it('marks guidance that exceeds the aggregate budget', async () => {
    const huge = file('y'.repeat(15_000));
    const instructions = await agentInstructions(
      fakeEnv({ inspect: () => huge.repeat(3) }),
    );
    expect(instructions).toContain('[truncated; read the file for the rest]');
    expect(instructions.length).toBeLessThan(60_000);
  });
});

describe('turnContext', () => {
  it("carries the date and the session's state", () => {
    expect(
      turnContext(
        '# This session\nMachine: test.',
        new Date('2026-11-28T10:00:00Z'),
      ),
    ).toBe(
      '<turn-context>\nToday is 2026-11-28.\n\n# This session\nMachine: test.\n</turn-context>',
    );
  });
});
