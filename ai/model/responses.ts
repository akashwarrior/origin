import type {
  FunctionTool,
  ResponseInputContent,
  ResponseInputItem,
} from 'openai/resources/responses/responses';

import { textAttachmentLimits } from '@/ai/context/estimate';
import type { FilePart, ModelMessage, ToolOutput } from '@/ai/model/messages';
import { formatCheckpoint } from '@/ai/prompts/compaction';
import { toolParameters, type ToolSet } from '@/ai/tools/tool';

/** Reads a stored attachment's bytes (the session's asset store). */
export type ReadAsset = (assetId: string) => Promise<Uint8Array>;

function textAttachment(filename: string | undefined, text: string) {
  const name = filename || 'attachment.txt';
  return `Attached file "${name}":\n\n${text}\n\n[End of attached file "${name}"]`;
}

async function fileContent(
  part: FilePart,
  textLimit: number | undefined,
  readAsset: ReadAsset | undefined,
  cache: Map<string, string>,
): Promise<ResponseInputContent> {
  let data = part.data;
  if (!data && part.assetId) {
    data = cache.get(part.assetId);
    if (!data) {
      if (!readAsset) {
        throw new Error(`No asset store to read attachment ${part.assetId}`);
      }
      data = Buffer.from(await readAsset(part.assetId)).toString('base64');
      cache.set(part.assetId, data);
    }
  }
  if (!data) {
    throw new Error('An attachment has no content');
  }
  // The model takes images and PDFs as files, but not text: text attachments are inlined.
  if (textLimit !== undefined) {
    // Decode at most the allowance and one extra base64 group to detect truncation.
    const bytes = Buffer.from(
      data.slice(0, 4 * Math.ceil((textLimit + 1) / 3)),
      'base64',
    );
    const truncated = bytes.length > textLimit;
    const text = new TextDecoder().decode(bytes.subarray(0, textLimit), {
      stream: truncated,
    });
    const notice = truncated
      ? '\n[Attachment truncated to fit the context. Ask for an excerpt if needed.]'
      : '';
    return {
      type: 'input_text',
      text: textAttachment(part.filename, text + notice),
    };
  }
  const url = `data:${part.mediaType};base64,${data}`;
  if (part.mediaType.startsWith('image/')) {
    return { type: 'input_image', image_url: url, detail: 'auto' };
  }
  return {
    type: 'input_file',
    filename: part.filename || 'attachment',
    file_data: url,
  };
}

function outputText(output: ToolOutput) {
  return output.type === 'text'
    ? output.value
    : JSON.stringify(output.value ?? null);
}

/**
 * The conversation as Responses input items, after the instructions (sent as the developer
 * message). `cache` keeps attachments' base64 across a run's steps.
 */
export async function responsesInput(
  instructions: string,
  messages: ModelMessage[],
  {
    readAsset,
    cache = new Map(),
    textAttachmentBytes,
  }: {
    readAsset?: ReadAsset;
    cache?: Map<string, string>;
    textAttachmentBytes?: number;
  } = {},
): Promise<ResponseInputItem[]> {
  const { limits } = textAttachmentLimits(messages, textAttachmentBytes);
  const items: ResponseInputItem[] = instructions
    ? [{ role: 'developer', content: instructions }]
    : [];
  for (const message of messages) {
    if (message.role === 'user') {
      const parts =
        typeof message.content === 'string'
          ? [{ type: 'text' as const, text: message.content }]
          : message.content;
      const content: ResponseInputContent[] = [];
      for (const part of parts) {
        if (part.type === 'file') {
          content.push(
            await fileContent(part, limits.get(part), readAsset, cache),
          );
        } else {
          content.push({
            type: 'input_text',
            text:
              part.type === 'checkpoint' ? formatCheckpoint(part) : part.text,
          });
        }
      }
      if (content.length) {
        items.push({ role: 'user', content });
      }
      continue;
    }
    if (message.role === 'assistant') {
      for (const part of message.content) {
        if (part.type === 'reasoning') {
          // Reasoning goes back only with its encrypted form; without it the API rejects the item.
          if (!part.encrypted || !part.id) {
            continue;
          }
          items.push({
            type: 'reasoning',
            id: part.id,
            encrypted_content: part.encrypted,
            summary: part.text
              ? [{ type: 'summary_text', text: part.text }]
              : [],
          });
        } else if (part.type === 'text') {
          if (part.text) {
            items.push({ role: 'assistant', content: part.text });
          }
        } else {
          items.push({
            type: 'function_call',
            call_id: part.toolCallId,
            name: part.toolName,
            arguments: JSON.stringify(part.input ?? {}),
          });
        }
      }
      continue;
    }
    for (const part of message.content) {
      items.push({
        type: 'function_call_output',
        call_id: part.toolCallId,
        output: outputText(part.output),
      });
    }
  }
  return items;
}

/** The tools as the API takes them. Not strict: optional fields and defaults are allowed. */
export function responsesTools(tools: ToolSet): FunctionTool[] {
  return Object.entries(tools).map(([name, tool]) => ({
    type: 'function',
    name,
    description: tool.description,
    parameters: toolParameters(tool.inputSchema),
    strict: false,
  }));
}
