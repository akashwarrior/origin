import { promisify } from 'node:util';
import { brotliCompress, brotliDecompress, constants } from 'node:zlib';

import type { ModelMessage } from '@/ai/model/messages';

const compress = promisify(brotliCompress);
const decompress = promisify(brotliDecompress);

export function compressJson(value: unknown) {
  return compress(JSON.stringify(value), {
    params: { [constants.BROTLI_PARAM_QUALITY]: 3 },
  });
}

export async function decompressJson(bytes: Uint8Array): Promise<unknown> {
  const json = await decompress(bytes);
  return JSON.parse(json.toString());
}

export async function compressMessages(messages: ModelMessage[]) {
  return (await compressJson(messages)).toString('base64');
}

export async function decompressMessages(
  encoded: string,
): Promise<ModelMessage[]> {
  const messages = await decompressJson(Buffer.from(encoded, 'base64'));
  if (
    !Array.isArray(messages) ||
    !messages.every(
      (message: unknown) =>
        typeof message === 'object' &&
        message !== null &&
        'role' in message &&
        (message.role === 'user' ||
          message.role === 'assistant' ||
          message.role === 'tool'),
    )
  ) {
    throw new Error('Invalid model history.');
  }
  return messages;
}
