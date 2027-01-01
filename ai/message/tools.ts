import { isRecord } from '@/ai/context/estimate';
import type { ToolSet } from '@/ai/tools';
import type { toolFailure } from '@/ai/tools/failure';

type Keys<T> = T extends unknown ? keyof T : never;
type SummaryTool = Exclude<keyof ToolSet, 'browser' | 'requestUserInput'>;

// The stream and saved activity use the same fields. The agent keeps the full call.
const fields = {
  shell: {
    input: ['command'],
    output: ['status', 'exitCode', 'timedOut', 'output'],
  },
  stopProcess: { input: ['name'], output: [] },
  readFile: { input: ['path'], output: ['imageUrl'] },
  writeFile: { input: ['path'], output: ['status', 'path', 'lines'] },
  editFile: { input: ['path'], output: ['status', 'path', 'lines'] },
  searchCode: { input: ['pattern'], output: [] },
  findFiles: { input: ['pattern'], output: [] },
  fetchUrl: { input: ['url'], output: ['status', 'httpStatus'] },
  webSearch: { input: ['query'], output: [] },
  remember: { input: ['action'], output: [] },
  updatePlan: { input: ['items'], output: ['progress'] },
  openPullRequest: {
    input: ['title'],
    output: ['status', 'state', 'number', 'url'],
  },
  subagent: { input: ['title'], output: ['name', 'threadId'] },
  messageSubagent: {
    input: ['id', 'message'],
    output: ['name', 'threadId', 'delivery'],
  },
  stopSubagent: { input: ['id'], output: ['name', 'threadId'] },
} as const satisfies {
  [Name in SummaryTool]: {
    input: readonly (keyof ToolSet[Name]['input'])[];
    output: readonly Keys<ToolSet[Name]['output']>[];
  };
};

type ChatFields<T, K> =
  T extends ReturnType<typeof toolFailure>
    ? { status: 'error'; error: Pick<T['error'], 'code' | 'message'> }
    : Pick<T, Extract<K, keyof T>>;

export type ChatTools = {
  [Name in keyof ToolSet]: Name extends SummaryTool
    ? {
        input: ChatFields<
          ToolSet[Name]['input'],
          (typeof fields)[Name]['input'][number]
        >;
        output: ChatFields<
          ToolSet[Name]['output'],
          (typeof fields)[Name]['output'][number]
        >;
      }
    : ToolSet[Name];
};

export function chatToolData(
  name: string,
  side: 'input' | 'output' | 'invalid',
  value: unknown,
) {
  if (name === 'browser') {
    return value;
  }
  if (side === 'invalid' || !isRecord(value)) {
    return {};
  }
  if (name === 'requestUserInput') {
    return value;
  }
  if (name === 'readPrFile') {
    return side === 'output' && value.path ? { path: value.path } : {};
  }
  if (side === 'output' && isRecord(value.error)) {
    const { code, message } = value.error;
    return { status: 'error', error: { code, message } };
  }
  const result: Record<string, unknown> = {};
  if (Object.hasOwn(fields, name)) {
    for (const key of fields[name as SummaryTool][side]) {
      if (value[key] !== undefined) {
        result[key] = value[key];
      }
    }
  }
  return result;
}
