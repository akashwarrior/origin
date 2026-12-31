/**
 * The stream the browser's chat reads: the UI message stream protocol (JSON events over SSE) that
 * `useChat` consumes. The agent loop writes these chunks; `UIMessageBuilder` turns them into the
 * message that is stored, the same way the browser does.
 */

type DataChunk = {
  type: `data-${string}`;
  id?: string;
  data: unknown;
  transient?: boolean;
};

export type UIChunk =
  | { type: 'start'; messageId?: string }
  | { type: 'start-step' }
  | { type: 'finish-step' }
  | {
      type: 'text-start' | 'text-end' | 'reasoning-start' | 'reasoning-end';
      id: string;
    }
  | { type: 'text-delta' | 'reasoning-delta'; id: string; delta: string }
  | { type: 'tool-input-start'; toolCallId: string; toolName: string }
  | { type: 'tool-input-delta'; toolCallId: string; inputTextDelta: string }
  | {
      type: 'tool-input-available';
      toolCallId: string;
      toolName: string;
      input: unknown;
    }
  | {
      type: 'tool-input-error';
      toolCallId: string;
      toolName: string;
      input: unknown;
      errorText: string;
    }
  | { type: 'tool-output-available'; toolCallId: string; output: unknown }
  | { type: 'tool-output-error'; toolCallId: string; errorText: string }
  | {
      type: 'steering-message';
      id: string;
      parts: Array<{ type: 'text'; text: string }>;
    }
  | DataChunk
  | { type: 'error'; errorText: string }
  | { type: 'abort'; reason?: string }
  | { type: 'finish'; finishReason?: string };

export const UI_STREAM_HEADERS = {
  'content-type': 'text/event-stream',
  'cache-control': 'no-cache',
  connection: 'keep-alive',
  'x-vercel-ai-ui-message-stream': 'v1',
  'x-accel-buffering': 'no',
} as const;

/** Chunks as SSE text, with a keep-alive comment when nothing was sent for `keepAliveMs`. */
export function sseStream(
  chunks: ReadableStream<UIChunk>,
  keepAliveMs = 15_000,
): ReadableStream<string> {
  const reader = chunks.getReader();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let schedule = () => {};
  return new ReadableStream<string>({
    start(controller) {
      controller.enqueue(': stream-open\n\n');
      schedule = () => {
        clearTimeout(timer);
        timer = setTimeout(() => {
          try {
            controller.enqueue(': keep-alive\n\n');
          } catch {
            return;
          }
          schedule();
        }, keepAliveMs);
      };
      schedule();
    },
    async pull(controller) {
      try {
        const { done, value } = await reader.read();
        if (done) {
          clearTimeout(timer);
          controller.enqueue('data: [DONE]\n\n');
          controller.close();
          return;
        }
        controller.enqueue(`data: ${JSON.stringify(value)}\n\n`);
        schedule();
      } catch (error) {
        clearTimeout(timer);
        throw error;
      }
    },
    cancel(reason) {
      clearTimeout(timer);
      return reader.cancel(reason);
    },
  });
}

export type UIPart = { type: string; [key: string]: unknown };

/** Builds a message's parts from its chunks, as the browser's chat does. */
export class UIMessageBuilder {
  parts: UIPart[];
  private open = new Map<string, UIPart>();
  private tools = new Map<string, UIPart>();

  constructor(parts: UIPart[] = []) {
    this.parts = parts.map(part => ({ ...part }));
    for (const part of this.parts) {
      if (typeof part.toolCallId === 'string') {
        this.tools.set(part.toolCallId, part);
      }
    }
  }

  apply(chunk: UIChunk) {
    switch (chunk.type) {
      case 'start-step':
        this.parts.push({ type: 'step-start' });
        return;
      case 'text-start':
      case 'reasoning-start': {
        const part: UIPart = {
          type: chunk.type === 'text-start' ? 'text' : 'reasoning',
          text: '',
          state: 'streaming',
        };
        this.open.set(`${part.type}:${chunk.id}`, part);
        this.parts.push(part);
        return;
      }
      case 'text-delta':
      case 'reasoning-delta': {
        const part = this.open.get(
          `${chunk.type === 'text-delta' ? 'text' : 'reasoning'}:${chunk.id}`,
        );
        if (part) {
          part.text = `${part.text as string}${chunk.delta}`;
        }
        return;
      }
      case 'text-end':
      case 'reasoning-end': {
        const key = `${chunk.type === 'text-end' ? 'text' : 'reasoning'}:${chunk.id}`;
        const part = this.open.get(key);
        if (part) {
          part.state = 'done';
        }
        this.open.delete(key);
        return;
      }
      case 'tool-input-start':
        this.tool(chunk.toolCallId, chunk.toolName, {
          state: 'input-streaming',
          input: undefined,
        });
        return;
      case 'tool-input-delta':
        return;
      case 'tool-input-available':
        this.tool(chunk.toolCallId, chunk.toolName, {
          state: 'input-available',
          input: chunk.input,
        });
        return;
      case 'tool-input-error':
        this.tool(chunk.toolCallId, chunk.toolName, {
          state: 'output-error',
          input: chunk.input,
          errorText: chunk.errorText,
        });
        return;
      case 'tool-output-available': {
        const part = this.tools.get(chunk.toolCallId);
        if (part) {
          Object.assign(part, {
            state: 'output-available',
            output: chunk.output,
          });
        }
        return;
      }
      case 'tool-output-error': {
        const part = this.tools.get(chunk.toolCallId);
        if (part) {
          Object.assign(part, {
            state: 'output-error',
            errorText: chunk.errorText,
          });
        }
        return;
      }
      case 'steering-message':
        this.parts.push({
          type: 'steering-message',
          id: chunk.id,
          parts: chunk.parts,
        });
        return;
      default:
        if (chunk.type.startsWith('data-')) {
          const data = chunk as DataChunk;
          if (data.transient) {
            return;
          }
          const existing = data.id
            ? this.parts.find(
                part => part.type === data.type && part.id === data.id,
              )
            : undefined;
          if (existing) {
            existing.data = data.data;
          } else {
            this.parts.push({
              type: data.type,
              ...(data.id && { id: data.id }),
              data: data.data,
            });
          }
        }
    }
  }

  private tool(
    toolCallId: string,
    toolName: string,
    fields: Record<string, unknown>,
  ) {
    const existing = this.tools.get(toolCallId);
    if (existing) {
      Object.assign(existing, fields);
      return;
    }
    const part: UIPart = { type: `tool-${toolName}`, toolCallId, ...fields };
    this.tools.set(toolCallId, part);
    this.parts.push(part);
  }
}
