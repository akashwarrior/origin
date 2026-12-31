import { randomUUID } from 'node:crypto';
import { appendFile, mkdir } from 'node:fs/promises';
import path from 'node:path';

/**
 * One JSON line per agent event, in `<directory>/<time>_<trace>.jsonl`. Only metadata (names, counts,
 * timings) is logged, never message or tool content.
 */

const metadataFields = new Set([
  'toolName',
  'toolCallId',
  'stepNumber',
  'status',
  'errorCode',
  'finishReason',
  'messageCount',
  'durationMs',
  'sourceTokenCount',
  'estimatedTokens',
  'reportedInputTokens',
  'tokenLimit',
  'finalTextCharacters',
  'textCharacters',
  'modelId',
  'steps',
  'toolCalls',
  'toolErrors',
  'commandFailures',
  'subagentRuns',
  'inputTokens',
  'cachedInputTokens',
  'outputTokens',
  'reasoningTokens',
  'costUsd',
]);

function metadataOnly(data: unknown) {
  if (!data || typeof data !== 'object') {
    return {};
  }
  return Object.fromEntries(
    Object.entries(data).flatMap(([key, value]) => {
      if (key === 'error' && value instanceof Error) {
        return [
          [
            'errorType',
            /^[A-Za-z]+Error$/.test(value.name) ? value.name : 'Error',
          ],
        ];
      }
      if (
        key === 'errorCode' &&
        !/^[A-Z][A-Z0-9_]{0,79}$/.test(String(value))
      ) {
        return [];
      }
      if (
        !metadataFields.has(key) ||
        !['number', 'boolean', 'string'].includes(typeof value)
      ) {
        return [];
      }
      return [[key, typeof value === 'string' ? value.slice(0, 128) : value]];
    }),
  );
}

export class TraceLogger {
  readonly traceId = randomUUID();
  readonly filePath: string;
  #seq = 0;
  #dirReady?: Promise<unknown>;
  #queue: Promise<void> = Promise.resolve();

  constructor(directory: string) {
    const timestamp = new Date().toISOString().replaceAll(':', '-');
    this.filePath = path.join(directory, `${timestamp}_${this.traceId}.jsonl`);
  }

  write(event: string, data?: unknown) {
    const line = JSON.stringify({
      seq: this.#seq++,
      timestamp: new Date().toISOString(),
      traceId: this.traceId,
      event,
      data: metadataOnly(data),
    });
    if (process.env.VERCEL === '1') {
      console.info(line);
      return this.#queue;
    }
    this.#queue = this.#queue
      .then(async () => {
        this.#dirReady ??= mkdir(path.dirname(this.filePath), {
          recursive: true,
        });
        await this.#dirReady;
        await appendFile(this.filePath, line + '\n', 'utf8');
      })
      .catch(() => {});
    return this.#queue;
  }

  async flush() {
    await this.#queue;
  }
}
