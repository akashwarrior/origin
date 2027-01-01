import type { ResponseStreamEvent } from 'openai/resources/responses/responses';
import { onTestFinished, vi } from 'vitest';

import * as config from '@/ai/config';
import type { ModelClient, ModelRequest } from '@/ai/config';
import type {
  AgentEnvironment,
  MemoryNote,
  MemoryStore,
} from '@/ai/environment';
import type { ModelMessage } from '@/ai/model/messages';

/** Test doubles for the agent core: a machine in memory and canned model responses. */

interface Usage {
  input?: number;
  cached?: number;
  output?: number;
}

/** One streamed response, as the Responses API sends it: a reply, or tool calls. */
export function streamed(
  step:
    | {
        text: string;
        finish?: 'stop' | 'length';
        reasoning?: { id: string; summary?: string; encrypted?: string };
      }
    | { toolName: string; input: unknown; toolCallId?: string }
    | {
        calls: Array<{ toolName: string; input: unknown; toolCallId?: string }>;
      },
  usage: Usage = {},
): ResponseStreamEvent[] {
  const response = (status: string) => ({
    id: 'resp',
    model: 'muse-test',
    status,
    incomplete_details:
      status === 'incomplete' ? { reason: 'max_output_tokens' } : null,
    usage: {
      input_tokens: usage.input ?? 100,
      input_tokens_details: { cached_tokens: usage.cached ?? 0 },
      output_tokens: usage.output ?? 10,
      output_tokens_details: { reasoning_tokens: 0 },
      total_tokens: (usage.input ?? 100) + (usage.output ?? 10),
    },
  });
  const events: unknown[] = [
    { type: 'response.created', response: response('in_progress') },
  ];
  if ('text' in step) {
    if (step.reasoning) {
      const item = {
        type: 'reasoning',
        id: step.reasoning.id,
        summary: step.reasoning.summary
          ? [{ type: 'summary_text', text: step.reasoning.summary }]
          : [],
        encrypted_content: step.reasoning.encrypted ?? null,
      };
      events.push({
        type: 'response.output_item.added',
        item: { ...item, summary: [] },
        output_index: 0,
      });
      if (step.reasoning.summary) {
        events.push({
          type: 'response.reasoning_summary_text.delta',
          item_id: item.id,
          delta: step.reasoning.summary,
          summary_index: 0,
        });
      }
      events.push({ type: 'response.output_item.done', item, output_index: 0 });
    }
    const message = {
      type: 'message',
      id: 'msg',
      role: 'assistant',
      status: 'completed',
      content: [{ type: 'output_text', text: step.text, annotations: [] }],
    };
    events.push(
      {
        type: 'response.output_item.added',
        item: { ...message, content: [] },
        output_index: 1,
      },
      {
        type: 'response.output_text.delta',
        item_id: 'msg',
        delta: step.text,
        output_index: 1,
        content_index: 0,
      },
      { type: 'response.output_item.done', item: message, output_index: 1 },
      {
        type:
          step.finish === 'length'
            ? 'response.incomplete'
            : 'response.completed',
        response: response(
          step.finish === 'length' ? 'incomplete' : 'completed',
        ),
      },
    );
  } else {
    const calls = 'calls' in step ? step.calls : [step];
    calls.forEach((call, index) => {
      const id = call.toolCallId ?? (index ? `call-${index + 1}` : 'call-1');
      const item = {
        type: 'function_call',
        id: `fc_${id}`,
        call_id: id,
        name: call.toolName,
        arguments: JSON.stringify(call.input),
        status: 'completed',
      };
      events.push(
        {
          type: 'response.output_item.added',
          item: { ...item, arguments: '' },
          output_index: index,
        },
        {
          type: 'response.function_call_arguments.delta',
          item_id: item.id,
          output_index: index,
          delta: item.arguments,
        },
        { type: 'response.output_item.done', item, output_index: index },
      );
    });
    events.push({
      type: 'response.completed',
      response: response('completed'),
    });
  }
  return events as ResponseStreamEvent[];
}

export type Reply =
  | ResponseStreamEvent[]
  | ((
      request: ModelRequest,
      signal?: AbortSignal,
    ) => ResponseStreamEvent[] | Promise<ResponseStreamEvent[]>);

/** Records each request and returns the next reply (repeating the last), or one chosen by the callback. */
export function mockModel(
  replies: Reply[] | ((request: ModelRequest) => Reply),
) {
  const calls: ModelRequest[] = [];
  let next = 0;
  const client: ModelClient & { calls: ModelRequest[] } = {
    calls,
    async stream(request, signal) {
      calls.push(request);
      const reply =
        typeof replies === 'function'
          ? replies(request)
          : replies[Math.min(next++, replies.length - 1)];
      const events = await (typeof reply === 'function'
        ? reply(request, signal)
        : reply);
      return (async function* () {
        for (const event of events) {
          signal?.throwIfAborted();
          yield event;
        }
      })();
    },
  };
  const spy = vi.spyOn(config, 'modelClient').mockReturnValue(client);
  onTestFinished(() => spy.mockRestore());
  return client;
}

/** The text of what a request sent the model, for assertions. */
export const sent = (request: ModelRequest) => JSON.stringify(request.input);

export function memoryStore(
  initial: MemoryNote[] = [],
): MemoryStore & { notes: MemoryNote[] } {
  const notes = [...initial];
  let next = notes.length + 1;
  return {
    notes,
    async list(repositories) {
      return notes.filter(
        note =>
          note.repository === null || repositories.includes(note.repository),
      );
    },
    async save({ id, repository, content }) {
      const existing = id ? notes.find(note => note.id === id) : undefined;
      if (id && !existing) {
        throw new Error(`No note ${id}.`);
      }
      const fields = { repository, content, updatedAt: new Date() };
      if (existing) {
        return Object.assign(existing, fields);
      }
      const note = { id: 'note-' + next++, ...fields };
      notes.unshift(note);
      return note;
    },
    async delete(id) {
      const index = notes.findIndex(note => note.id === id);
      if (index === -1) {
        return false;
      }
      notes.splice(index, 1);
      return true;
    },
  };
}

/** A machine whose files live in a map; `inspect` answers with whatever the test sets. */
export function fakeEnv(
  options: {
    files?: Record<string, string>;
    inspect?: (script: string) => string;
  } = {},
) {
  const files = new Map(Object.entries(options.files ?? {}));
  const log: string[] = [];
  const env: AgentEnvironment & { files: Map<string, string>; log: string[] } =
    {
      files,
      log,
      workspace: '/workspace',
      async run(command) {
        log.push(`run:${command}`);
        return { exitCode: 0, output: `ran ${command}`, timedOut: false };
      },
      async startBackground(name) {
        return { logFile: `/tmp/${name}.log`, output: '' };
      },
      async stopBackground(name) {
        log.push(`stop:${name}`);
      },
      async inspect(script) {
        return {
          exitCode: 0,
          stdout: options.inspect?.(script) ?? '',
          stderr: '',
        };
      },
      async readFileBytes(path, limit) {
        const content = files.get(path);
        if (content === undefined || Buffer.byteLength(content) > limit) {
          throw new Error('Cannot read file');
        }
        return Buffer.from(content);
      },
      async readFile(path) {
        log.push(`read:${path}`);
        const content = files.get(path);
        if (content === undefined) {
          throw new Error(`ENOENT: ${path}`);
        }
        return { path, content };
      },
      async writeFile(path, content) {
        log.push(`write:${path}`);
        files.set(path, content);
        return { path };
      },
    };
  return env;
}

/** A finished step of the conversation: the model calls a tool and gets its result. */
export function toolStep(
  id: string,
  toolName: string,
  input: unknown,
  output: string | Record<string, unknown>,
): ModelMessage[] {
  return [
    {
      role: 'assistant',
      content: [{ type: 'tool-call', toolCallId: id, toolName, input }],
    },
    {
      role: 'tool',
      content: [
        {
          type: 'tool-result',
          toolCallId: id,
          toolName,
          output:
            typeof output === 'string'
              ? { type: 'text', value: output }
              : { type: 'json', value: output },
        },
      ],
    },
  ];
}

/** About `tokens` tokens of text, by the estimate's 3 characters per token. */
export function text(tokens: number, fill = 'x') {
  return fill.repeat(tokens * 3);
}
