import {
  JsonToSseTransformStream,
  UI_MESSAGE_STREAM_HEADERS,
  type UIMessageChunk,
} from 'ai';
import type { DataPart } from './message/data-part';
import type { Metadata } from './message/metadata';

export type UIChunk = Exclude<
  UIMessageChunk<Metadata, DataPart>,
  { type: 'tool-input-delta' }
>;

export const UI_STREAM_HEADERS = {
  ...UI_MESSAGE_STREAM_HEADERS,
  'cache-control': 'no-store',
};

/** Chunks as SSE text, with a keep-alive comment when nothing was sent for `keepAliveMs`. */
export function sseStream(
  chunks: ReadableStream<UIChunk>,
  keepAliveMs = 15_000,
): ReadableStream<string> {
  const reader = chunks.pipeThrough(new JsonToSseTransformStream()).getReader();
  let timer: NodeJS.Timeout;
  return new ReadableStream<string>({
    start(controller) {
      controller.enqueue(': stream-open\n\n');
      timer = setInterval(
        () => controller.enqueue(': keep-alive\n\n'),
        keepAliveMs,
      );
    },
    async pull(controller) {
      try {
        const { done, value } = await reader.read();
        if (done) {
          clearInterval(timer);
          controller.close();
          return;
        }
        timer.refresh();
        controller.enqueue(value);
      } catch (error) {
        clearInterval(timer);
        throw error;
      }
    },
    cancel(reason) {
      clearInterval(timer);
      return reader.cancel(reason);
    },
  });
}
