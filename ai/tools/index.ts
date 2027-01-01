import type { AgentEnvironment } from '@/ai/environment';
import { browser } from './browser';
import {
  type AttachImage,
  editFile,
  fetchUrl,
  findFiles,
  readFile,
  searchCode,
  shell,
  stopProcess,
  writeFile,
} from './machine';
import { requestUserInput, type UserInputResponse } from './request-user-input';
import { openPullRequest, remember, updatePlan } from './session';
import { messageSubagent, stopSubagent, subagent } from './subagent';
import type { AgentTool } from './tool';
import { webSearch } from './web';

// Reads can overlap. A change waits for every earlier call and blocks later reads.
function callOrder(signal: AbortSignal) {
  let all = Promise.resolve();
  let lastChange = all;

  return function inOrder<Input, Output>(
    tool: AgentTool<Input, Output>,
    mode: 'read' | 'change',
  ): AgentTool<Input, Output> {
    const { execute } = tool;
    if (!execute) {
      return tool;
    }
    return {
      ...tool,
      execute(input, options) {
        const before = mode === 'change' ? all : lastChange;
        const result = before.then(() => {
          signal.throwIfAborted();
          return execute(input, options);
        });
        // A failed call must release its place without retaining its output.
        const settled = result.then(
          () => {},
          () => {},
        );
        if (mode === 'change') {
          lastChange = all = settled;
        } else {
          all = Promise.all([all, settled]).then(() => {});
        }
        return result;
      },
    };
  };
}

export type AgentRole = 'main' | 'explore' | 'worker' | 'side';

export function agentTools(
  env: AgentEnvironment,
  signal: AbortSignal,
  role: AgentRole = 'main',
  { attachImage }: { attachImage?: AttachImage } = {},
) {
  const inOrder = callOrder(signal);
  const main = role === 'main';
  const canWrite = main || role === 'worker';
  const host = role === 'side' ? undefined : env.subagents;
  return {
    ...(main && { updatePlan: inOrder(updatePlan(env), 'change') }),
    ...(canWrite && {
      shell: inOrder(shell(env, signal), 'change'),
      stopProcess: inOrder(stopProcess(env), 'change'),
    }),
    readFile: inOrder(readFile(env, signal, attachImage), 'read'),
    searchCode: inOrder(searchCode(env, signal), 'read'),
    findFiles: inOrder(findFiles(env, signal), 'read'),
    ...(role !== 'side' && {
      fetchUrl: inOrder(fetchUrl(env, signal), 'read'),
      webSearch: inOrder(webSearch, 'read'),
    }),
    ...(canWrite && {
      editFile: inOrder(editFile(env, signal), 'change'),
      writeFile: inOrder(writeFile(env, signal), 'change'),
    }),
    ...(canWrite &&
      env.browser && {
        browser: inOrder(browser(env.browser, signal, attachImage), 'change'),
      }),
    ...(main &&
      env.openPullRequest && {
        openPullRequest: inOrder(openPullRequest(env, signal), 'change'),
      }),
    ...(main && { remember: inOrder(remember(env), 'change') }),
    ...(host?.kinds.length && {
      subagent: subagent(host),
      messageSubagent: messageSubagent(host),
      stopSubagent: stopSubagent(host),
    }),
    ...(main && { requestUserInput }),
  };
}

// Chat can display any tool, even when it isn't available in the current role.
type MainTools = Required<ReturnType<typeof agentTools>>;
type ToolIO<T> =
  T extends AgentTool<infer Input, infer Output>
    ? { input: Input; output: Output }
    : never;

/** The tools as the chat's messages type them: each tool's input and output. */
export type ToolSet = {
  [Name in keyof MainTools]: Name extends 'requestUserInput'
    ? { input: ToolIO<MainTools[Name]>['input']; output: UserInputResponse }
    : ToolIO<MainTools[Name]>;
};
