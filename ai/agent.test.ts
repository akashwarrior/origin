import { describe, expect, it, vi } from 'vitest';

import { emptyScorecard, runAgent, type AgentRunOptions } from '@/ai/agent';
import { PRICE_PER_MILLION, type ModelRequest } from '@/ai/config';
import { budgetFor } from '@/ai/context/budget';
import { Inbox } from '@/ai/loop';
import { COMPLETION_CHECK, stuckMessage } from '@/ai/prompts/completion-check';
import { EXPLORE_PROMPT, WORKER_PROMPT } from '@/ai/prompts/subagent';
import type { ModelMessage } from '@/ai/model/messages';
import { LocalSubagents } from '@/ai/subagents';
import {
  fakeEnv,
  mockModel,
  memoryStore,
  sent,
  streamed,
  text,
  toolStep,
  type Reply,
} from '@/ai/test/fakes';
import type { TraceLogger } from '@/ai/trace-logger';
import type { UIChunk } from '@/ai/ui-stream';

const logger = {
  write: async () => {},
  flush: async () => {},
} as unknown as TraceLogger;
const env = {
  ...fakeEnv({
    files: { '/workspace/a.ts': 'export const a = 1;\n' },
    inspect: () => '',
  }),
  memory: memoryStore(),
};
const signal = new AbortController().signal;

function run(messages: ModelMessage[], options: Partial<AgentRunOptions> = {}) {
  return runAgent({
    env,
    messages,
    instructions: 'You are a test agent.',
    signal,
    logger,
    ...options,
  });
}
const instructionsOf = (request: ModelRequest) =>
  JSON.stringify(
    (request.input as Array<{ role?: string; content?: unknown }>)[0]
      ?.content ?? '',
  );
/** A prompt as it appears inside a JSON-encoded request. */
const encoded = (prompt: string) => JSON.stringify(prompt).slice(1, -1);
const toolNames = (request: ModelRequest) =>
  (request.tools ?? []).map(tool => ('name' in tool ? tool.name : ''));

describe('runAgent context management', () => {
  const model = () =>
    mockModel(request =>
      instructionsOf(request).includes('handoff summaries')
        ? streamed({ text: '## Goal\nRead a.ts.' })
        : request.input && sent(request).includes('export const a = 1;')
          ? streamed({ text: 'Done.' })
          : streamed({
              toolName: 'readFile',
              input: { path: '/workspace/a.ts' },
            }),
    );
  const agentCalls = (calls: ModelRequest[]) =>
    calls.filter(call => !instructionsOf(call).includes('handoff summaries'));

  it('sends a small conversation as is', async () => {
    const fake = model();
    const outcome = await run([{ role: 'user', content: 'Read a.ts' }]);
    expect(outcome.compacted).toBe(false);
    expect(fake.calls).toHaveLength(2);
    expect(sent(fake.calls[1])).toContain('export const a = 1;');
    expect(outcome.text).toBe('Done.');
  });

  it('clears old tool output past the first threshold, without a model call', async () => {
    const fake = model();
    const outcome = await run([
      { role: 'user', content: 'Investigate' },
      ...toolStep('1', 'shell', { command: 'a' }, text(80_000)),
      ...toolStep('2', 'shell', { command: 'b' }, text(80_000)),
      ...toolStep('3', 'shell', { command: 'c' }, text(80_000)),
    ]);
    expect(outcome.compacted).toBe(false);
    expect(
      fake.calls.every(
        call => !instructionsOf(call).includes('handoff summaries'),
      ),
    ).toBe(true);
    expect(sent(fake.calls[0])).toContain('Output cleared to save context');
  });

  it('compacts once past the second threshold, and later steps build on the compacted context', async () => {
    const fake = model();
    const outcome = await run([
      { role: 'user', content: 'Refactor the shop' },
      ...toolStep(
        '1',
        'readFile',
        { path: '/workspace/big.ts' },
        text(450_000),
      ),
      { role: 'user', content: 'Then read a.ts' },
    ]);
    expect(outcome.compacted).toBe(true);
    expect(
      fake.calls.filter(call =>
        instructionsOf(call).includes('handoff summaries'),
      ),
    ).toHaveLength(1);
    const [first, second] = agentCalls(fake.calls).map(sent);
    expect(first).toContain('<context-checkpoint>');
    expect(first).toContain('Refactor the shop');
    expect(first.length).toBeLessThan(200_000);
    expect(second).toContain('<context-checkpoint>');
    expect(second).toContain('export const a = 1;');
    expect(outcome.finalMessages[0].role).toBe('user');
  });
});

describe('runAgent requests', () => {
  it('serializes developer instructions, encrypted reasoning and tool calls for replay', async () => {
    const fake = mockModel([streamed({ text: 'Done.' })]);
    await run(
      [
        { role: 'user', content: 'hi' },
        {
          role: 'assistant',
          content: [
            {
              type: 'reasoning',
              id: 'rs_1',
              text: 'thinking',
              encrypted: 'ENC',
            },
            { type: 'text', text: 'Reading.' },
            {
              type: 'tool-call',
              toolCallId: 'call_1',
              toolName: 'readFile',
              input: { path: '/workspace/a.ts' },
            },
          ],
        },
        {
          role: 'tool',
          content: [
            {
              type: 'tool-result',
              toolCallId: 'call_1',
              toolName: 'readFile',
              output: { type: 'json', value: { content: 'x' } },
            },
          ],
        },
        { role: 'user', content: 'next' },
      ],
      { promptCacheKey: 'key-1' },
    );
    const request = fake.calls[0];
    expect(request).toMatchObject({
      store: false,
      include: ['reasoning.encrypted_content'],
      prompt_cache_key: 'key-1',
    });
    expect(request.input).toEqual([
      { role: 'developer', content: 'You are a test agent.' },
      { role: 'user', content: [{ type: 'input_text', text: 'hi' }] },
      {
        type: 'reasoning',
        id: 'rs_1',
        encrypted_content: 'ENC',
        summary: [{ type: 'summary_text', text: 'thinking' }],
      },
      { role: 'assistant', content: 'Reading.' },
      {
        type: 'function_call',
        call_id: 'call_1',
        name: 'readFile',
        arguments: '{"path":"/workspace/a.ts"}',
      },
      {
        type: 'function_call_output',
        call_id: 'call_1',
        output: '{"content":"x"}',
      },
      { role: 'user', content: [{ type: 'input_text', text: 'next' }] },
    ]);
    expect(toolNames(request)).toContain('readFile');
    expect(toolNames(request)).not.toContain('subagent');
    expect(
      request.tools?.every(
        tool => tool.type === 'function' && tool.strict === false,
      ),
    ).toBe(true);
  });

  it("keeps the turn's reasoning, encrypted, for replay", async () => {
    mockModel([
      streamed({
        text: 'Done.',
        reasoning: { id: 'rs_9', summary: 'Plan', encrypted: 'SECRET' },
      }),
    ]);
    const outcome = await run([{ role: 'user', content: 'Hi' }]);
    expect(outcome.responseMessages).toEqual([
      {
        role: 'assistant',
        content: [
          { type: 'reasoning', id: 'rs_9', text: 'Plan', encrypted: 'SECRET' },
          { type: 'text', text: 'Done.' },
        ],
      },
    ]);
  });

  it('streams the run as chat chunks', async () => {
    mockModel([
      streamed({ toolName: 'readFile', input: { path: '/workspace/a.ts' } }),
      streamed({ text: 'Done.' }),
    ]);
    const chunks: UIChunk[] = [];
    await run([{ role: 'user', content: 'Read a.ts' }], {
      write: chunk => chunks.push(chunk),
    });
    const types = chunks
      .map(chunk => chunk.type)
      .filter(type => !type.startsWith('data-'));
    expect(types).toEqual([
      'start-step',
      'tool-input-start',
      'tool-input-available',
      'tool-output-available',
      'finish-step',
      'start-step',
      'text-start',
      'text-delta',
      'text-end',
      'finish-step',
    ]);
  });

  it('rejects invalid input without running the tool, and tells the model why', async () => {
    const fake = mockModel([
      streamed({ toolName: 'readFile', input: { nope: 1 } }),
      streamed({ text: 'Sorry.' }),
    ]);
    const machine = fakeEnv();
    const outcome = await run([{ role: 'user', content: 'Read' }], {
      env: machine,
    });
    expect(machine.log).toEqual([]);
    expect(sent(fake.calls[1])).toContain('Invalid input for readFile');
    expect(outcome.scorecard.toolErrors).toBe(1);
  });

  it('stops on a question to the user, for the client to answer', async () => {
    const question = {
      questions: [
        {
          id: 'db',
          header: 'Database',
          question: 'Which one?',
          options: [
            { id: 'pg', label: 'Postgres' },
            { id: 'my', label: 'MySQL' },
          ],
        },
      ],
    };
    const fake = mockModel([
      streamed({ toolName: 'requestUserInput', input: question }),
    ]);
    const outcome = await run([{ role: 'user', content: 'Set up a database' }]);
    expect(outcome.awaitingUserInput).toBe(true);
    expect(fake.calls).toHaveLength(1);
  });
});

describe('runAgent completion check', () => {
  it('asks once for a review after the agent changed files, then takes the next answer as final', async () => {
    const fake = mockModel([
      streamed({
        toolName: 'writeFile',
        input: { path: '/workspace/b.ts', content: 'export const b = 2;' },
      }),
      streamed({ text: 'Done.' }),
      streamed({
        toolName: 'readFile',
        input: { path: '/workspace/b.ts' },
        toolCallId: 'call-2',
      }),
      streamed({ text: 'Checked edge cases; done.' }),
    ]);
    const outcome = await run([{ role: 'user', content: 'Write b.ts' }]);
    expect(outcome.checkedWork).toBe(true);
    expect(outcome.responseMessages).toContainEqual({
      role: 'user',
      origin: 'steering',
      content: COMPLETION_CHECK,
    });
    expect(fake.calls).toHaveLength(4);
    const calls = fake.calls.map(sent);
    const check = encoded(COMPLETION_CHECK);
    expect(calls[1]).not.toContain(check);
    expect(calls[2]).toContain(check);
    expect(calls[3].split(check).length - 1).toBe(1);
    expect(outcome.text).toBe('Checked edge cases; done.');
  });

  it('rejects missing replacements and skips the review after unsuccessful edits', async () => {
    const machine = fakeEnv({ files: { 'file.txt': 'keep' } });
    const fake = mockModel([
      streamed({
        toolName: 'editFile',
        input: { path: 'file.txt', oldString: 'keep' },
      }),
      streamed({
        toolName: 'editFile',
        input: { path: 'file.txt', oldString: 'keep', newString: null },
      }),
      streamed({
        toolName: 'editFile',
        input: { path: 'file.txt', oldString: 'missing', newString: 'new' },
      }),
      streamed({ text: 'No changes.' }),
    ]);
    const outcome = await run([{ role: 'user', content: 'Edit file.txt' }], {
      env: machine,
    });
    expect(outcome.scorecard.toolErrors).toBe(3);
    expect(machine.log).toEqual(['read:file.txt']);
    expect(machine.files.get('file.txt')).toBe('keep');
    expect(outcome.checkedWork).toBe(false);
    expect(fake.calls).toHaveLength(4);
  });

  it('asks for a review after the code changed through the shell', async () => {
    let edited = false;
    const shellEnv = {
      ...env,
      run: async () => {
        edited = true;
        return { exitCode: 0, output: '', timedOut: false };
      },
      inspect: async (script: string) => ({
        exitCode: 0,
        stdout: script.includes('md5sum')
          ? edited
            ? '/workspace/app abc 2'
            : '/workspace/app abc 1'
          : '',
        stderr: '',
      }),
    };
    const fake = mockModel([
      streamed({ toolName: 'shell', input: { command: 'sed -i s/1/2/ a.ts' } }),
      streamed({ text: 'Done.' }),
      streamed({ text: 'Checked; done.' }),
    ]);
    const outcome = await run([{ role: 'user', content: 'Change a' }], {
      env: shellEnv,
    });
    expect(outcome.checkedWork).toBe(true);
    expect(sent(fake.calls[2])).toContain(encoded(COMPLETION_CHECK));
  });

  it('does not repeat setup checks for a fresh clean clone', async () => {
    let cloned = false;
    const machine = fakeEnv();
    machine.run = async () => {
      cloned = true;
      return { exitCode: 0, output: '', timedOut: false };
    };
    machine.inspect = async () => ({
      exitCode: 0,
      stdout: cloned ? '/workspace/app\tclean\tabc\t\n' : '',
      stderr: '',
    });
    mockModel([
      streamed({
        toolName: 'shell',
        input: { command: 'git clone example app' },
      }),
      streamed({ text: 'Ready.' }),
    ]);
    const outcome = await run([{ role: 'user', content: 'Set up the repo' }], {
      env: machine,
    });
    expect(outcome.checkedWork).toBe(false);
  });

  it('does not ask when the run only read', async () => {
    const fake = mockModel([
      streamed({ toolName: 'readFile', input: { path: '/workspace/a.ts' } }),
      streamed({ text: 'It exports a.' }),
    ]);
    const outcome = await run([
      { role: 'user', content: 'What does a.ts export?' },
    ]);
    expect(outcome.checkedWork).toBe(false);
    expect(fake.calls).toHaveLength(2);
  });
});

describe('runAgent steering', () => {
  it('warns once when the same call keeps failing', async () => {
    const failing = (id: string) =>
      streamed({
        toolName: 'readFile',
        input: { path: '/workspace/missing.ts' },
        toolCallId: id,
      });
    const fake = mockModel([
      failing('c1'),
      failing('c2'),
      failing('c3'),
      streamed({ text: 'The file does not exist.' }),
    ]);
    await run([{ role: 'user', content: 'Read missing.ts' }]);
    const calls = fake.calls.map(sent);
    expect(calls[2]).not.toContain('failed 3 times');
    expect(calls[3]).toContain(encoded(stuckMessage('readFile', 3)));
  });

  it('continues a reply cut off at the output limit', async () => {
    const fake = mockModel([
      streamed({ text: 'Here is the first half', finish: 'length' }),
      streamed({ text: ' and the rest.' }),
    ]);
    await run([{ role: 'user', content: 'Explain' }]);
    expect(fake.calls).toHaveLength(2);
    expect(sent(fake.calls[1])).toContain('Your last response was cut off');
  });

  it('shows an image the agent reads in the next user message', async () => {
    const fake = mockModel([
      streamed({
        toolName: 'readFile',
        input: { path: '/workspace/shot.png' },
      }),
      streamed({ text: 'The button is red.' }),
    ]);
    await runAgent({
      env: {
        ...fakeEnv(),
        readFileBytes: async () => Buffer.from('iVBORw0KGgo=', 'base64'),
      },
      messages: [{ role: 'user', content: 'Look at shot.png' }],
      instructions: '',
      signal,
      logger,
    });
    const input = fake.calls[1].input as Array<{
      role?: string;
      content?: unknown;
    }>;
    const lastUser = JSON.stringify(
      input.findLast(item => item.role === 'user'),
    );
    expect(lastUser).toContain('The image /workspace/shot.png');
    expect(lastUser).toContain('data:image/png;base64,iVBORw0KGgo=');
  });

  it('delivers a message steered in while the agent works before its next step', async () => {
    const inbox = new Inbox();
    const fake = mockModel([
      () => {
        inbox.steer('note', { role: 'user', content: 'A note from outside.' });
        return streamed({
          toolName: 'readFile',
          input: { path: '/workspace/a.ts' },
        });
      },
      streamed({ text: 'Done.' }),
    ]);
    const chunks: UIChunk[] = [];
    const outcome = await run([{ role: 'user', content: 'Read a.ts' }], {
      inbox,
      write: chunk => chunks.push(chunk),
    });
    expect(sent(fake.calls[1])).toContain('A note from outside.');
    expect(chunks).toContainEqual({
      type: 'steering-message',
      id: 'note',
      parts: [{ type: 'text', text: 'A note from outside.' }],
    });
    expect(outcome.responseMessages).toContainEqual({
      role: 'user',
      origin: 'steering',
      content: 'A note from outside.',
    });
  });

  it('keeps a scorecard of steps, tools and tokens', async () => {
    mockModel([
      streamed({ toolName: 'readFile', input: { path: '/workspace/a.ts' } }),
      streamed({ text: 'Done.' }),
    ]);
    const outcome = await run([{ role: 'user', content: 'Read a.ts' }]);
    expect(outcome.scorecard).toMatchObject({
      steps: 2,
      toolCalls: 1,
      toolErrors: 0,
      inputTokens: 200,
      outputTokens: 20,
    });
    expect(outcome.scorecard.costUsd).toBeCloseTo(
      (200 * PRICE_PER_MILLION.input + 20 * PRICE_PER_MILLION.output) / 1e6,
      10,
    );
  });
});

describe('runAgent turn context', () => {
  it('goes just before the latest message, keeping the history in front of it unchanged', async () => {
    const fake = mockModel([streamed({ text: 'Done.' })]);
    await runAgent({
      env,
      instructions: 'Stable.',
      turnContext: '<turn-context>\nToday\n</turn-context>',
      signal,
      logger,
      messages: [
        { role: 'user', content: 'First' },
        { role: 'assistant', content: [{ type: 'text', text: 'Answer' }] },
        { role: 'user', content: 'Second' },
      ],
    });
    const input = (fake.calls[0].input as unknown[]).slice(1);
    expect(JSON.stringify(input.slice(0, 2))).toContain('Answer');
    expect(JSON.stringify(input.at(-2))).toContain('<turn-context>');
    expect(JSON.stringify(input.at(-1))).toContain('Second');
  });
});

describe('runAgent subagents', () => {
  const isSubagent = (request: ModelRequest) =>
    [EXPLORE_PROMPT, WORKER_PROMPT].some(prompt =>
      instructionsOf(request).includes(encoded(prompt)),
    );
  /** The agent's calls get `main`'s replies in order; subagents' get `sub`'s. */
  function routed(main: Reply[], sub: Reply[]) {
    let m = 0;
    let k = 0;
    const fake = mockModel(request =>
      isSubagent(request)
        ? sub[Math.min(k++, sub.length - 1)]
        : main[Math.min(m++, main.length - 1)],
    );
    return {
      main: () => fake.calls.filter(call => !isSubagent(call)),
      sub: () => fake.calls.filter(isSubagent),
    };
  }
  const subagents = (maxDepth = 3) =>
    new LocalSubagents({ env, logger, signal, maxDepth });
  const call = (input: Record<string, unknown>, toolCallId = 's1') =>
    streamed({
      toolName: 'subagent',
      input: { type: 'explore', title: 'Find a', effort: 'low', ...input },
      toolCallId,
    });

  it('holds a background report for the agent after its turn ends', async () => {
    const calls = routed(
      [
        call({ task: 'Where is a defined, exactly?' }),
        streamed({ text: 'Started Subagent 1.' }),
      ],
      [streamed({ text: 'a is exported from /workspace/a.ts:1.' })],
    );
    const host = subagents();
    const first = await run([{ role: 'user', content: 'Where is a?' }], {
      env: { ...env, subagents: host.host },
    });
    expect(first.text).toBe('Started Subagent 1.');
    // The tool's answer names the subagent, not its thread.
    expect(sent(calls.main()[1])).toContain('subagent-1');
    await host.settled();
    const [report] = host.takeUndelivered();
    expect(report).toContain(
      '<subagent-report id="subagent-1" name="Subagent 1"',
    );
    expect(report).toContain('a is exported from /workspace/a.ts:1.');
  });

  const start = async (parent: LocalSubagents, task: string) => {
    const { id } = await parent.host!.start({
      kind: 'explore',
      effort: 'low',
      title: task,
      task,
      toolCallId: task,
    });
    return parent.children.get(id)!;
  };

  it('reports a stopped waiting parent once and only resumes on an explicit message', async () => {
    const leaf = Promise.withResolvers<void>();
    const fake = mockModel(request =>
      sent(request).includes('Blocked child')
        ? async () => {
            await leaf.promise;
            return streamed({ text: 'Too late.' });
          }
        : streamed({ text: 'Finished review.' }),
    );
    const host = subagents();
    const child = await start(host, 'Parent');
    await start(child.nested, 'Blocked child');
    await child.running;
    await host.host!.stop({ id: child.handle.id });
    leaf.resolve();
    await host.settled();
    expect(host.takeUndelivered()).toEqual([
      expect.stringContaining('status="stopped"'),
    ]);
    expect(fake.calls).toHaveLength(2);
    await host.host!.message({
      id: child.handle.id,
      message: 'Resume now',
      interrupt: false,
      toolCallId: 'resume',
    });
    await host.settled();
    expect(host.takeUndelivered()).toEqual([
      expect.stringContaining('Finished review.'),
    ]);
    expect(fake.calls).toHaveLength(3);
  });

  it('reserves the worker slot before another synchronous start', async () => {
    const host = subagents();
    mockModel([streamed({ text: 'Done.' })]);
    const workers = await Promise.all(
      ['A', 'B'].map(task =>
        host.host!.start({
          kind: 'worker',
          effort: 'low',
          task,
          title: task,
          toolCallId: task,
        }),
      ),
    );
    expect(workers.map(worker => worker.status)).toEqual(['running', 'queued']);
    await host.settled();
  });

  it('waits for nested work and wakes each waiting ancestor exactly once', async () => {
    const leaf = Promise.withResolvers<void>();
    mockModel(request => {
      const input = sent(request);
      if (input.includes('Verified dependency.')) {
        return streamed({ text: 'Finished review.' });
      }
      if (input.includes('Found definition.')) {
        return streamed({ text: 'Verified dependency.' });
      }
      if (input.includes('Find definition')) {
        return async () => {
          await leaf.promise;
          return streamed({ text: 'Found definition.' });
        };
      }
      return streamed({ text: 'Still waiting.' });
    });
    const host = subagents();
    const first = await start(host, 'Review');
    const second = await start(first.nested, 'Check dependency');
    await start(second.nested, 'Find definition');
    await Promise.all([first.running, second.running]);
    expect(host.takeUndelivered()).toEqual([]);
    const done = host.settled();
    leaf.resolve();
    await done;
    expect(host.takeUndelivered()).toEqual([
      expect.stringContaining('Finished review.'),
    ]);
  });

  it("delivers a report into the agent's running turn", async () => {
    const host = subagents();
    const inbox = new Inbox();
    host.inbox = inbox;
    const { promise: done, resolve: reported } = Promise.withResolvers<void>();
    const original = inbox.steer.bind(inbox);
    inbox.steer = (id, message) => {
      original(id, message);
      reported();
    };
    const calls = routed(
      [
        call({ task: 'Where is a defined, exactly?' }),
        async () => {
          await done;
          return streamed({
            toolName: 'readFile',
            input: { path: '/workspace/a.ts' },
          });
        },
        streamed({ text: 'Both agree.' }),
      ],
      [streamed({ text: 'In a.ts:1.' })],
    );
    const outcome = await run([{ role: 'user', content: 'Where is a?' }], {
      env: { ...env, subagents: host.host },
      inbox,
    });
    expect(sent(calls.main()[2])).toContain('In a.ts:1.');
    expect(outcome.responseMessages).toContainEqual(
      expect.objectContaining({ role: 'user', origin: 'report' }),
    );
    expect(outcome.text).toBe('Both agree.');
    expect(host.takeUndelivered()).toEqual([]);
  });

  it('resumes a finished subagent on a message, with what it already learned', async () => {
    const calls = routed(
      [
        call({ task: 'Find where a is defined.' }),
        streamed({ text: 'Waiting.' }),
      ],
      [
        streamed({ text: 'Defined in a.ts:1.' }),
        streamed({ text: 'Used nowhere else.' }),
      ],
    );
    const host = subagents();
    await run([{ role: 'user', content: 'Tell me about a' }], {
      env: { ...env, subagents: host.host },
    });
    await host.settled();
    host.takeUndelivered();
    const handle = await host.host!.message({
      id: 'subagent-1',
      message: 'And where is it used?',
      interrupt: false,
      toolCallId: 's2',
    });
    expect(handle.delivery).toBe('resumed');
    await host.settled();
    const followUp = sent(calls.sub()[1]);
    expect(followUp).toContain('Find where a is defined.');
    expect(followUp).toContain('Defined in a.ts:1.');
    expect(followUp).toContain('And where is it used?');
  });

  it('takes up a message sent while it works in its next turn, as its own message', async () => {
    const { promise: held, resolve: release } = Promise.withResolvers<void>();
    const calls = routed(
      [
        call({ task: 'Find where a is defined.' }),
        streamed({ text: 'Waiting.' }),
      ],
      [
        async () => {
          await held;
          return streamed({ text: 'Defined in a.ts:1.' });
        },
        streamed({ text: 'Used nowhere else.' }),
      ],
    );
    const host = subagents();
    await run([{ role: 'user', content: 'Tell me about a' }], {
      env: { ...env, subagents: host.host },
    });
    const handle = await host.host!.message({
      id: 'subagent-1',
      message: 'And where is it used?',
      interrupt: false,
      toolCallId: 's2',
    });
    expect(handle.delivery).toBe('after-turn');
    release();
    await host.settled();
    expect(calls.sub()).toHaveLength(2);
    // Not slipped into the first turn: the second turn starts with it, after the first turn's answer.
    expect(sent(calls.sub()[0])).not.toContain('And where is it used?');
    const second = sent(calls.sub()[1]);
    expect(second).toContain('Defined in a.ts:1.');
    expect(second.indexOf('Defined in a.ts:1.')).toBeLessThan(
      second.indexOf('And where is it used?'),
    );
  });

  it('hands an interrupting message to a running subagent before its next step', async () => {
    const { promise: held, resolve: release } = Promise.withResolvers<void>();
    const calls = routed(
      [
        call({ task: 'Find where a is defined.' }),
        streamed({ text: 'Waiting.' }),
      ],
      [
        async () => {
          await held;
          return streamed({
            toolName: 'readFile',
            input: { path: '/workspace/a.ts' },
          });
        },
        streamed({ text: 'Defined in a.ts:1, used in b.ts:2.' }),
      ],
    );
    const host = subagents();
    await run([{ role: 'user', content: 'Tell me about a' }], {
      env: { ...env, subagents: host.host },
    });
    const handle = await host.host!.message({
      id: 'subagent-1',
      message: 'Also find where it is used.',
      interrupt: true,
      toolCallId: 's2',
    });
    expect(handle.delivery).toBe('now');
    release();
    await host.settled();
    // Read within the same turn, not as a turn of its own.
    expect(calls.sub()).toHaveLength(2);
    expect(sent(calls.sub()[0])).not.toContain('Also find where it is used.');
    expect(sent(calls.sub()[1])).toContain('Also find where it is used.');
    expect(host.children.get('subagent-1')!.messages).toContainEqual({
      role: 'user',
      origin: 'brief',
      content: 'Also find where it is used.',
    });
  });

  it('gives a message to a worker waiting for the machine with its first turn', async () => {
    const { promise: held, resolve: release } = Promise.withResolvers<void>();
    const calls = routed(
      [
        call({ type: 'worker', task: 'Run the tests.' }, 'w1'),
        call({ type: 'worker', task: 'Run the linter.' }, 'w2'),
        streamed({ text: 'Waiting.' }),
      ],
      [
        async () => {
          await held;
          return streamed({ text: 'Tests pass.' });
        },
        streamed({ text: 'Lint is clean.' }),
      ],
    );
    const host = subagents();
    await run([{ role: 'user', content: 'Check everything' }], {
      env: { ...env, subagents: host.host },
    });
    const handle = await host.host!.message({
      id: 'subagent-2',
      message: 'Only the src folder.',
      interrupt: true,
      toolCallId: 's3',
    });
    expect(handle.delivery).toBe('on-start');
    release();
    await host.settled();
    expect(calls.sub()).toHaveLength(2);
    expect(sent(calls.sub()[1])).toContain('Only the src folder.');
  });

  it('gives each kind its tools, and stops offering subagents at the depth limit', async () => {
    const calls = routed(
      [
        streamed({
          calls: [
            {
              toolName: 'subagent',
              input: {
                type: 'worker',
                title: 'Fix tests',
                task: 'Run the tests and fix the failure.',
              },
              toolCallId: 'w',
            },
            {
              toolName: 'subagent',
              input: {
                type: 'explore',
                title: 'Find a',
                task: 'Where is a defined, exactly?',
              },
              toolCallId: 'e',
            },
          ],
        }),
        streamed({ text: 'Started two.' }),
      ],
      [streamed({ text: 'Done.' })],
    );
    const host = subagents(1);
    await run([{ role: 'user', content: 'Go' }], {
      env: { ...env, subagents: host.host },
    });
    await host.settled();
    const [first, second] = calls.sub();
    const worker = [first, second].find(request =>
      instructionsOf(request).includes(encoded(WORKER_PROMPT)),
    )!;
    const explore = [first, second].find(request =>
      instructionsOf(request).includes(encoded(EXPLORE_PROMPT)),
    )!;
    expect(toolNames(worker)).toEqual(
      expect.arrayContaining(['editFile', 'writeFile', 'shell']),
    );
    expect(toolNames(explore).sort()).toEqual([
      'fetchUrl',
      'findFiles',
      'readFile',
      'searchCode',
      'webSearch',
    ]);
    // Depth 1: subagents can't start their own.
    expect(toolNames(worker)).not.toContain('subagent');
    expect(toolNames(calls.main()[0])).toContain('subagent');
  });

  it('lets explore subagents start only explore subagents', async () => {
    routed(
      [
        call({ task: 'Where is a defined, exactly?' }),
        streamed({ text: 'Ok.' }),
      ],
      [streamed({ text: 'In a.ts.' })],
    );
    const host = subagents(2);
    await run([{ role: 'user', content: 'Go' }], {
      env: { ...env, subagents: host.host },
    });
    await host.settled();
    const child = host.children.get('subagent-1')!;
    expect(child.nested.host?.kinds).toEqual(['explore']);
  });

  it('always ends a subagent with a report, even at its step limit', async () => {
    const calls = routed(
      [
        call({ task: 'Read everything about a, please.' }),
        streamed({ text: 'Ok.' }),
      ],
      [
        request =>
          request.tool_choice === 'none'
            ? streamed({ text: 'Final report.' })
            : streamed({
                toolName: 'readFile',
                input: { path: '/workspace/a.ts' },
                toolCallId: crypto.randomUUID(),
              }),
      ],
    );
    const host = subagents();
    await run([{ role: 'user', content: 'Look into a' }], {
      env: { ...env, subagents: host.host },
    });
    await host.settled();
    expect(calls.sub()).toHaveLength(25);
    expect(calls.sub().at(-1)?.tool_choice).toBe('none');
    expect(host.takeUndelivered()[0]).toContain('Final report.');
  });

  it('lets the agent stop a subagent that is still working, which then reports it was stopped', async () => {
    // The subagent's model call only ends when it is aborted.
    const working = (_request: ModelRequest, signal?: AbortSignal) =>
      new Promise<never>((_resolve, reject) =>
        signal?.addEventListener('abort', () =>
          reject(new DOMException('Aborted', 'AbortError')),
        ),
      );
    const calls = routed(
      [
        call({ task: 'Read everything about a, please.' }),
        streamed({
          toolName: 'stopSubagent',
          input: { id: 'subagent-1' },
          toolCallId: 'stop',
        }),
        streamed({ text: 'Stopped it.' }),
      ],
      [working],
    );
    const host = subagents();
    const inbox = new Inbox();
    host.inbox = inbox;
    await run([{ role: 'user', content: 'Look into a, then stop' }], {
      env: { ...env, subagents: host.host },
      inbox,
    });
    await host.settled();
    expect(toolNames(calls.main()[0])).toContain('stopSubagent');
    // The tool's answer, as the agent read it (JSON inside the request, so its quotes are escaped).
    expect(sent(calls.main()[2])).toMatch(/status\\+":\\+"stopped/);
    const report = [...calls.main().map(sent), ...host.takeUndelivered()].join(
      '\n',
    );
    expect(report).toMatch(/status=\\*"stopped/);
  });
});

describe('runAgent context report', () => {
  it('measures against the compaction threshold and breaks the context down', async () => {
    mockModel([streamed({ text: 'Done.' })]);
    const reports: unknown[] = [];
    await runAgent({
      env,
      messages: [{ role: 'user', content: 'Hello' }],
      signal,
      logger,
      features: { budget: budgetFor(100_000) },
      instructions:
        'You are a test agent.\n\n# Memory\n\nNotes: prefers tabs.\n\n# Repository guidance\n\nUse pnpm.',
      turnContext: '<turn-context>\nToday\n</turn-context>',
      write: chunk => {
        if (
          chunk.type === 'data-context-usage' &&
          !('transient' in chunk && chunk.transient)
        ) {
          reports.push((chunk as { data: unknown }).data);
        }
      },
    });
    const report = reports.at(-1) as {
      limit: number;
      window: number;
      composition: Record<string, number>;
    };
    expect(report.limit).toBe(100_000);
    expect(report.window).toBe(1_048_576);
    expect(Object.keys(report.composition)).toEqual([
      'system',
      'tools',
      'memory',
      'guidance',
      'session',
      'conversation',
    ]);
    expect(report.composition.memory).toBeGreaterThan(0);
    expect(report.composition.guidance).toBeGreaterThan(0);
    expect(report.composition.tools).toBeGreaterThan(500);
  });
});

describe('plan completion guard', () => {
  it('steers the agent when it stops with unfinished plan steps and finishes once they are done', async () => {
    const fake = mockModel([
      streamed({
        toolName: 'updatePlan',
        input: {
          items: [
            { title: 'Start app', status: 'done' },
            { title: 'Capture screenshots', status: 'pending' },
          ],
        },
      }),
      streamed({ text: 'App is running.' }),
      streamed({
        toolName: 'updatePlan',
        input: {
          items: [
            { title: 'Start app', status: 'done' },
            { title: 'Capture screenshots', status: 'done' },
          ],
        },
      }),
      streamed({ text: 'Captured all pages.' }),
    ]);
    const outcome = await run([{ role: 'user', content: 'Share screenshots' }]);
    expect(fake.calls).toHaveLength(4);
    expect(outcome.text).toBe('Captured all pages.');
  });

  it('does not steer on a question or nag repeatedly when the remaining plan is unchanged', async () => {
    const fakeQuestion = mockModel([
      streamed({
        toolName: 'updatePlan',
        input: { items: [{ title: 'Deploy app', status: 'pending' }] },
      }),
      streamed({ text: 'Which environment should I deploy to?' }),
    ]);
    const questionOutcome = await run([{ role: 'user', content: 'Deploy' }]);
    expect(fakeQuestion.calls).toHaveLength(2);
    expect(questionOutcome.text).toBe('Which environment should I deploy to?');

    const fakeBlocked = mockModel([
      streamed({
        toolName: 'updatePlan',
        input: { items: [{ title: 'Sign in', status: 'in_progress' }] },
      }),
      streamed({ text: 'Checking login.' }),
      streamed({ text: 'Blocked: missing credentials.' }),
    ]);
    const blockedOutcome = await run([{ role: 'user', content: 'Sign in' }]);
    expect(fakeBlocked.calls).toHaveLength(3);
    expect(blockedOutcome.text).toBe('Blocked: missing credentials.');
  });

  it('counts the plan left from an earlier turn once the run works, but not for a plain answer', async () => {
    const leftover = [{ title: 'Write docs', status: 'pending' as const }];
    const planned = { ...env, readPlan: async () => leftover };

    const working = mockModel([
      streamed({ toolName: 'readFile', input: { path: '/workspace/a.ts' } }),
      streamed({ text: 'Read it.' }),
      streamed({ text: 'Docs are left for later.' }),
    ]);
    await run([{ role: 'user', content: 'Carry on' }], { env: planned });
    expect(working.calls).toHaveLength(3);
    expect(sent(working.calls[2])).toContain('Write docs');

    const answering = mockModel([streamed({ text: 'It exports a.' })]);
    await run([{ role: 'user', content: 'What does a.ts export?' }], {
      env: planned,
    });
    expect(answering.calls).toHaveLength(1);
  });

  it('skips completion-check when only local .env setup files are written', async () => {
    const fake = mockModel([
      streamed({
        toolName: 'writeFile',
        input: {
          path: '/workspace/app/.env',
          content: 'DATABASE_URL=postgres://...',
        },
      }),
      streamed({ text: 'Repo is set up.' }),
    ]);
    const outcome = await run([{ role: 'user', content: 'Set up the repo' }]);
    expect(outcome.checkedWork).toBe(false);
    expect(fake.calls).toHaveLength(2);
  });
});

it('retains completed model usage after a later step aborts', async () => {
  const controller = new AbortController();
  const scorecard = emptyScorecard();
  mockModel([
    streamed(
      { toolName: 'readFile', input: { path: '/workspace/a.ts' } },
      { input: 1_000, cached: 200, output: 50 },
    ),
    () => {
      controller.abort();
      throw controller.signal.reason;
    },
  ]);
  await expect(
    run([{ role: 'user', content: 'Go' }], {
      signal: controller.signal,
      scorecard,
    }),
  ).rejects.toMatchObject({ name: 'AbortError' });
  expect(scorecard).toMatchObject({
    steps: 1,
    inputTokens: 800,
    cachedInputTokens: 200,
    outputTokens: 50,
  });
  expect(scorecard.costUsd).toBeGreaterThan(0);
});

it('keeps a saved image by reference in both the turn and its checkpoint', async () => {
  const bytes = Buffer.alloc(1024, 2);
  const read = vi.fn(async () => {
    throw new Error('Storage read unavailable');
  });
  const model = mockModel([
    streamed({ toolName: 'readFile', input: { path: 'sample.png' } }),
    streamed({ text: 'Done.' }),
  ]);
  const outcome = await run(
    [{ role: 'user', content: 'Show the screenshot.' }],
    {
      env: {
        ...fakeEnv(),
        readFileBytes: async () => bytes,
        assets: {
          save: async () => ({ id: 'shot', url: '/api/assets/shot' }),
          read,
          describe: async () => [],
        },
      },
    },
  );
  expect(sent(model.calls[1])).toContain(bytes.toString('base64'));
  expect(read).not.toHaveBeenCalled();
  for (const messages of [outcome.responseMessages, outcome.finalMessages]) {
    expect(JSON.stringify(messages)).toContain('"assetId":"shot"');
    expect(JSON.stringify(messages)).not.toContain(bytes.toString('base64'));
  }
});

it('uses a saved screenshot immediately and loads its stored reference only on a later turn', async () => {
  const bytes = Buffer.from('screenshot');
  const read = vi.fn(async () => bytes);
  const model = mockModel([
    streamed({ toolName: 'browser', input: { action: 'screenshot' } }),
    streamed({ text: '![Home](/api/assets/home)' }),
    streamed({ text: 'This is the homepage.' }),
  ]);
  const machine = fakeEnv();
  machine.assets = { read, describe: async () => [] };
  machine.browser = {
    screenshot: async () => ({
      title: 'Home',
      url: 'http://localhost:3000/',
      width: 800,
      height: 600,
      base64: bytes.toString('base64'),
      mediaType: 'image/jpeg',
      assetId: 'home',
      imageUrl: '/api/assets/home',
    }),
  } as NonNullable<typeof machine.browser>;
  const request = { role: 'user' as const, content: 'Show the homepage.' };
  const first = await run([request], { env: machine });
  expect(read).not.toHaveBeenCalled();
  expect(sent(model.calls[1])).toContain(bytes.toString('base64'));
  expect(sent(model.calls[1])).toContain('/api/assets/home');
  expect(JSON.stringify(first.responseMessages)).not.toContain(
    bytes.toString('base64'),
  );
  await run(
    [
      request,
      ...first.responseMessages,
      { role: 'user', content: 'Which page?' },
    ],
    { env: machine },
  );
  expect(read).toHaveBeenCalledExactlyOnceWith('home');
});

it('resumes between steps without repeating tools or losing results and usage', async () => {
  const model = mockModel([
    streamed({ toolName: 'readFile', input: { path: '/workspace/a.ts' } }),
    streamed({ text: 'Done.' }),
  ]);
  const clock = vi.spyOn(Date, 'now').mockReturnValue(100);
  try {
    const first = await run([{ role: 'user', content: 'Read a.ts' }], {
      pauseAt: 200,
      write(chunk) {
        if (chunk.type === 'tool-output-available') {
          clock.mockReturnValue(201);
        }
      },
    });
    expect(first.paused?.progress.steps).toHaveLength(1);
    expect(model.calls).toHaveLength(1);
    const resumed = await run([], {
      checkpoint: JSON.parse(JSON.stringify(first.paused)),
    });
    expect(resumed.text).toBe('Done.');
    expect(sent(model.calls[1])).toContain('export const a = 1;');
    expect(resumed.scorecard.steps).toBe(2);
    expect(resumed.scorecard.toolCalls).toBe(1);
    expect(
      resumed.responseMessages.filter(message => message.role === 'tool'),
    ).toHaveLength(1);
  } finally {
    clock.mockRestore();
  }
});

it('hands off mid-batch without repeating completed commands or billing the model twice', async () => {
  const machine = fakeEnv({
    files: { '/workspace/a.ts': 'const marker = 42;' },
  });
  const model = mockModel([
    streamed({
      calls: [
        { toolName: 'shell', input: { command: 'echo hello' } },
        { toolName: 'readFile', input: { path: '/workspace/a.ts' } },
      ],
    }),
    streamed({ text: 'Done.' }),
  ]);
  const clock = vi.spyOn(Date, 'now').mockReturnValue(249_000);
  try {
    const first = await run([{ role: 'user', content: 'Run both.' }], {
      env: machine,
      pauseAt: 250_000,
      write(chunk) {
        if (chunk.type === 'tool-input-available') {
          clock.mockReturnValue(250_000);
        }
      },
    });
    expect(machine.log).toEqual([expect.stringContaining('echo hello')]);
    expect(first.paused?.scorecard).toMatchObject({ steps: 1, toolCalls: 1 });
    const resumed = await run([], {
      env: machine,
      checkpoint: JSON.parse(JSON.stringify(first.paused)),
    });
    expect(machine.log).toEqual([
      expect.stringContaining('echo hello'),
      'read:/workspace/a.ts',
    ]);
    expect(model.calls).toHaveLength(2);
    expect(model.calls[1].input).toContainEqual({
      type: 'function_call_output',
      call_id: 'call-1',
      output: expect.stringContaining('echo hello'),
    });
    expect(sent(model.calls[1])).toContain('const marker = 42;');
    expect(resumed.scorecard).toMatchObject({
      steps: 2,
      toolCalls: 2,
      inputTokens: 200,
    });
    expect(resumed.text).toBe('Done.');
  } finally {
    clock.mockRestore();
  }
});
