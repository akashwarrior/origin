import { expect, it, vi } from 'vitest';
import { z } from 'zod';

import { Inbox, runLoop, type LoopOptions } from '@/ai/loop';
import { mockModel, sent, streamed } from '@/ai/test/fakes';
import { tool } from '@/ai/tools/tool';

vi.mock('node:timers/promises', () => ({ setTimeout: async () => undefined }));

function run(overrides: Partial<LoopOptions> = {}) {
  return runLoop({
    purpose: 'agent',
    instructions: '',
    messages: [{ role: 'user', content: 'Go' }],
    tools: {},
    maxSteps: 1,
    signal: new AbortController().signal,
    ...overrides,
  });
}

it('rejects inherited tool names and lets the model recover', async () => {
  mockModel([
    streamed({ toolName: 'constructor', input: {} }),
    streamed({ text: 'Recovered.' }),
  ]);
  const result = await run({ maxSteps: 2 });
  expect(result.responseMessages[1]).toMatchObject({
    role: 'tool',
    content: [
      {
        output: { value: expect.stringContaining('No tool named constructor') },
      },
    ],
  });
  expect(result.text).toBe('Recovered.');
});

it('reads interrupts that arrived during a worker handoff before calling the model', async () => {
  const model = mockModel([streamed({ text: 'Understood.' })]);
  const inbox = new Inbox();
  inbox.steer('live', { role: 'user', content: 'New report' });
  inbox.restore(new Inbox().snapshot());
  const pending = ['Pause the rollout'];
  inbox.refresh = async () => {
    const content = pending.shift();
    if (content) {
      inbox.steer('interrupt', { role: 'user', content });
    }
  };
  await run({ inbox });
  expect(sent(model.calls[0])).toContain('Pause the rollout');
  expect(sent(model.calls[0])).toContain('New report');
});

it('leaves a waiting message unread when no step is left to answer it', async () => {
  mockModel([streamed({ text: 'Done.' })]);
  const inbox = new Inbox();
  const result = await run({
    inbox,
    onStepEnd: () =>
      inbox.steer('report', { role: 'user', content: 'A new report.' }),
  });
  expect(result.text).toBe('Done.');
  expect(result.responseMessages.at(-1)?.role).toBe('assistant');
  expect(inbox.handedOver.has('report')).toBe(false);
});

it('lets the model recover when a client tool receives invalid input', async () => {
  const ask = tool({
    description: 'Ask the user',
    inputSchema: z.strictObject({ question: z.string().min(1) }),
  });
  mockModel([
    streamed({ toolName: 'ask', input: { question: '' } }),
    streamed({ toolName: 'ask', input: { question: 'Which DB?' } }),
  ]);
  const result = await run({ tools: { ask }, maxSteps: 3 });
  expect(result.stepCount).toBe(2);
  expect(result.awaitingClient).toBe(true);
});

it('retries a transient mid-stream failure before any tools or text ran', async () => {
  const model = mockModel([
    [
      {
        type: 'error',
        code: null,
        message: 'Upstream stream reset',
        param: null,
        sequence_number: 0,
      },
    ],
    streamed({ text: 'Recovered.' }),
  ]);
  expect((await run()).text).toBe('Recovered.');
  expect(model.calls).toHaveLength(2);
});

it('does not retry non-retryable 4xx API errors', async () => {
  const model = mockModel(() => {
    throw Object.assign(new Error('Bad request'), { status: 400 });
  });
  await expect(run()).rejects.toThrow('Bad request');
  expect(model.calls).toHaveLength(1);
});

it('rejects a stream that ends without a terminal response event', async () => {
  mockModel([streamed({ text: 'Partial' }).slice(0, -1)]);
  await expect(run()).rejects.toThrow('ended before completion');
});

it('resumes a timed-out model request after a completed step without repeating the tool', async () => {
  const controller = new AbortController();
  const clock = vi.spyOn(Date, 'now').mockReturnValue(100);
  const model = mockModel([
    streamed({ toolName: 'check', input: {} }),
    () => {
      clock.mockReturnValue(270_000);
      controller.abort(new DOMException('Worker deadline', 'TimeoutError'));
      return streamed({ text: 'Lost' });
    },
    streamed({ text: 'Done.' }),
  ]);
  const execute = vi.fn(async () => 'checked');
  const tools = {
    check: tool({
      description: 'Check',
      inputSchema: z.strictObject({}),
      execute,
    }),
  };
  try {
    const first = await run({
      maxSteps: 2,
      tools,
      signal: controller.signal,
      pauseAt: 250_000,
    });
    expect(first.paused).toBe(true);
    const checkpoint = structuredClone(first);
    const resumed = await run({ maxSteps: 2, tools, progress: first });
    expect(first).toEqual(checkpoint);
    expect(execute).toHaveBeenCalledTimes(1);
    expect(sent(model.calls[2])).toContain('checked');
    expect(resumed.text).toBe('Done.');
  } finally {
    clock.mockRestore();
  }
});

it('does not requeue an interrupted model response once a tool has started', async () => {
  const controller = new AbortController();
  const clock = vi.spyOn(Date, 'now').mockReturnValue(100);
  const model = mockModel([
    streamed({ toolName: 'write', input: {}, toolCallId: 'first' }),
    streamed({ toolName: 'write', input: {}, toolCallId: 'second' }),
  ]);
  const write = tool({
    description: 'Write',
    inputSchema: z.strictObject({}),
    async execute(_, { toolCallId }) {
      if (toolCallId === 'second') {
        clock.mockReturnValue(270_000);
        controller.abort(new DOMException('Worker deadline', 'TimeoutError'));
      }
      return 'written';
    },
  });
  try {
    await expect(
      run({
        maxSteps: 2,
        tools: { write },
        signal: controller.signal,
        pauseAt: 250_000,
      }),
    ).rejects.toMatchObject({ name: 'TimeoutError' });
    expect(model.calls).toHaveLength(2);
  } finally {
    clock.mockRestore();
  }
});

it('never executes an incomplete tool call even when its arguments are valid JSON', async () => {
  const events = streamed({ toolName: 'write', input: { text: 'partial' } });
  for (const event of events) {
    if (
      event.type === 'response.output_item.done' &&
      event.item.type === 'function_call'
    ) {
      event.item.status = 'incomplete';
    }
  }
  events.pop();
  events.push(...streamed({ text: '', finish: 'length' }).slice(-1));
  mockModel([events]);
  const execute = vi.fn();
  const write = vi.fn();
  const result = await run({
    write,
    tools: {
      write: tool({
        description: 'Write',
        inputSchema: z.strictObject({ text: z.string() }),
        execute,
      }),
    },
  });
  expect(execute).not.toHaveBeenCalled();
  expect(write).toHaveBeenCalledWith(
    expect.objectContaining({ type: 'tool-input-error', input: {} }),
  );
  expect(result.finishReason).toBe('length');
  expect(result.responseMessages).toEqual([]);
});

it('sends PR file text to the reviewer and only the successful path to chat', async () => {
  const model = mockModel([
    streamed({
      calls: ['readme', 'missing'].map(path => ({
        toolName: 'readPrFile',
        toolCallId: path,
        input: { path },
      })),
    }),
    streamed({ text: 'Done.' }),
  ]);
  const write = vi.fn();
  await run({
    maxSteps: 2,
    write,
    tools: {
      readPrFile: tool({
        description: 'Read a PR file',
        inputSchema: z.object({ path: z.string() }),
        execute: ({ path }) =>
          path === 'missing'
            ? { error: 'File not found' }
            : { path, content: 'PR file contents' },
      }),
    },
  });
  expect(sent(model.calls[1])).toContain('PR file contents');
  expect(sent(model.calls[1])).toContain('File not found');
  expect(write).toHaveBeenCalledWith({
    type: 'tool-output-available',
    toolCallId: 'readme',
    output: { path: 'readme' },
  });
  expect(write).toHaveBeenCalledWith({
    type: 'tool-output-available',
    toolCallId: 'missing',
    output: {},
  });
});

it('does not misreport a failed observer as a second tool result', async () => {
  mockModel([streamed({ toolName: 'check', input: {} })]);
  const onToolEnd = vi.fn(() => {
    throw new Error('Recording failed');
  });
  const write = vi.fn();
  await expect(
    run({
      tools: {
        check: tool({
          description: 'Check',
          inputSchema: z.strictObject({}),
          execute: () => 'done',
        }),
      },
      onToolEnd,
      write,
    }),
  ).rejects.toThrow('Recording failed');
  expect(onToolEnd).toHaveBeenCalledOnce();
  expect(write).not.toHaveBeenCalledWith(
    expect.objectContaining({ type: 'tool-output-error' }),
  );
});
