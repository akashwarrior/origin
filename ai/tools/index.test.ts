import { describe, expect, it } from 'vitest';

import { agentTools } from '@/ai/tools';
import { validateUserInputResponse } from '@/ai/tools/request-user-input';
import { fakeEnv, memoryStore } from '@/ai/test/fakes';

const options = (id: string) => ({ toolCallId: id });

describe('tool call ordering', () => {
  it('saves plans in call order even when the first write takes longer', async () => {
    const env = fakeEnv();
    const gate = Promise.withResolvers<void>();
    const writes: string[] = [];
    env.savePlan = async ([item]) => {
      if (item.title === 'first') {
        await gate.promise;
      }
      writes.push(item.title);
    };
    const { updatePlan } = agentTools(env, new AbortController().signal);
    const completed = Promise.all(
      ['first', 'second'].map(title =>
        updatePlan!.execute!(
          { items: [{ title, status: 'pending' }] },
          options(title),
        ),
      ),
    );
    gate.resolve();
    await completed;
    expect(writes).toEqual(['first', 'second']);
  });

  it('runs reads together, but a change waits for the calls before it and later reads wait for it', async () => {
    const env = fakeEnv({
      files: { '/workspace/a': '1', '/workspace/b': '2' },
    });
    const gate = Promise.withResolvers<void>();
    const read = env.readFile;
    env.readFile = async (path, signal) => {
      if (path === '/workspace/a') {
        await gate.promise;
      }
      const result = await read(path, signal);
      if (path === '/workspace/b') {
        gate.resolve();
      }
      return result;
    };
    const tools = agentTools(env, new AbortController().signal);
    const exec = <T>(
      tool: {
        execute?: (input: T, opts: ReturnType<typeof options>) => unknown;
      },
      input: T,
      id: string,
    ) => tool.execute!(input, options(id));

    await Promise.all([
      exec(tools.readFile, { path: '/workspace/a', offset: 1, limit: 10 }, '1'),
      exec(tools.readFile, { path: '/workspace/b', offset: 1, limit: 10 }, '2'),
      exec(tools.writeFile!, { path: '/workspace/c', content: '3' }, '3'),
      exec(tools.readFile, { path: '/workspace/c', offset: 1, limit: 10 }, '4'),
    ]);
    expect(env.log).toEqual([
      'read:/workspace/b',
      'read:/workspace/a',
      'write:/workspace/c',
      'read:/workspace/c',
    ]);
  });
});

it('requires exactly one valid choice on an option-only question', () => {
  const question = {
    id: 'mode',
    header: 'Mode',
    question: 'Which?',
    options: [
      { id: 'a', label: 'A' },
      { id: 'b', label: 'B' },
    ],
    allowFreeText: false,
  };
  const answer = (fields: object) =>
    validateUserInputResponse(
      { questions: [question] },
      { answers: [{ questionId: 'mode', ...fields }] },
    );
  expect(answer({ selectedOptionId: 'a' }).answers[0].selectedOptionId).toBe(
    'a',
  );
  expect(() => answer({ selectedOptionId: 'a', text: 'other' })).toThrow();
  expect(() => answer({ selectedOptionId: '', text: 'other' })).toThrow();
  expect(() => answer({ text: 'other' })).toThrow();
});

describe('remember', () => {
  it('saves, changes and deletes notes', async () => {
    const memory = memoryStore();
    const { remember } = agentTools(
      { ...fakeEnv(), memory },
      new AbortController().signal,
    );
    const call = (input: unknown) =>
      remember!.execute!(remember!.inputSchema.parse(input), options('m'));

    const saved = (await call({
      action: 'save',
      content: 'Prefers small pull requests.',
    })) as { id: string };
    expect(memory.notes).toMatchObject([
      {
        id: saved.id,
        repository: null,
        content: 'Prefers small pull requests.',
      },
    ]);
    await call({
      action: 'save',
      id: saved.id,
      repository: 'acme/app',
      content: 'Use pnpm.',
    });
    expect(memory.notes).toMatchObject([
      { repository: 'acme/app', content: 'Use pnpm.' },
    ]);
    expect(await call({ action: 'delete', id: 'missing' })).toMatchObject({
      status: 'error',
    });
    expect(await call({ action: 'delete', id: saved.id })).toMatchObject({
      status: 'deleted',
    });
    expect(memory.notes).toHaveLength(0);
  });

  it('reports when there is no memory', async () => {
    const { remember } = agentTools(fakeEnv(), new AbortController().signal);
    expect(
      await remember!.execute!(
        { action: 'save', repository: null, content: 'x' },
        options('m'),
      ),
    ).toMatchObject({ error: { code: 'MEMORY_UNAVAILABLE' } });
  });
});

it('offers publishing only to the main agent with a publishing capability', () => {
  const signal = new AbortController().signal;
  const env = fakeEnv();
  expect(agentTools(env, signal)).not.toHaveProperty('openPullRequest');
  env.openPullRequest = async () => {
    throw new Error('unexpected publish');
  };
  expect(agentTools(env, signal)).toHaveProperty('openPullRequest');
  expect(agentTools(env, signal, 'worker')).not.toHaveProperty(
    'openPullRequest',
  );
});

it('restricts side chats to local reads and keeps main-only actions out of worker sessions', () => {
  const env = {
    ...fakeEnv(),
    browser: {} as NonNullable<ReturnType<typeof fakeEnv>['browser']>,
  };
  const signal = new AbortController().signal;
  const reads = ['findFiles', 'readFile', 'searchCode'];
  expect(Object.keys(agentTools(env, signal, 'side')).sort()).toEqual(reads);
  expect(Object.keys(agentTools(env, signal, 'worker')).sort()).toEqual(
    [
      ...reads,
      'browser',
      'editFile',
      'fetchUrl',
      'shell',
      'stopProcess',
      'webSearch',
      'writeFile',
    ].sort(),
  );
});

it('does not start queued writes after the run is cancelled', async () => {
  const env = fakeEnv();
  const controller = new AbortController();
  const gate = Promise.withResolvers<void>();
  const started = Promise.withResolvers<void>();
  env.run = async () => {
    started.resolve();
    await gate.promise;
    return { exitCode: 0, output: '', timedOut: false };
  };
  const { shell, writeFile } = agentTools(env, controller.signal);
  const command = shell!.execute!(
    { command: 'check', timeoutSeconds: 30 },
    options('first'),
  );
  const write = writeFile!.execute!(
    { path: '/workspace/a', content: 'late' },
    options('second'),
  );
  await started.promise;
  controller.abort();
  gate.resolve();
  await command;
  await expect(write).rejects.toMatchObject({ name: 'AbortError' });
  expect(env.files.has('/workspace/a')).toBe(false);
});
