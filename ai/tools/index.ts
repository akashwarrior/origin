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
import type { AgentTool, ToolSet as AgentToolSet } from './tool';
import { webSearch } from './web';

/**
 * Orders the tool calls of a run. The model can ask for several tools in one step, and they may run
 * at once, but in the order it wrote them: a call that only reads runs as soon as every change before
 * it has finished, and a call that changes the machine waits for every call before it. So five file
 * reads run together, while an edit followed by a test run tests the edit.
 */
function callOrder() {
  let everything: Promise<unknown> = Promise.resolve();
  let lastChange: Promise<unknown> = Promise.resolve();

  return function inOrder<Input, Output>(
    tool: AgentTool<Input, Output>,
    changes: boolean,
  ): AgentTool<Input, Output> {
    const execute = tool.execute;
    if (!execute) {
      return tool;
    }

    return {
      ...tool,
      execute: (input, options) => {
        const turn = changes ? everything : lastChange;
        const { promise: settled, resolve: finish } =
          Promise.withResolvers<void>();
        everything = Promise.all([everything, settled]);
        if (changes) {
          lastChange = settled;
        }
        const started = turn.then(
          () => execute(input, options) as Promise<Output> | Output,
        );
        started.then(
          () => finish(),
          () => finish(),
        );
        return started;
      },
    };
  };
}

/** Who the agent is: the session's agent, a subagent of one kind, or a side chat (read-only questions). */
export type AgentRole = 'main' | 'explore' | 'worker' | 'side';

type AgentToolOptions = { attachImage?: AttachImage };

export function agentTools(
  env: AgentEnvironment,
  signal: AbortSignal,
  role?: 'main',
  options?: AgentToolOptions,
): MainTools;

export function agentTools(
  env: AgentEnvironment,
  signal: AbortSignal,
  role: AgentRole,
  options?: AgentToolOptions,
): AgentToolSet;

export function agentTools(
  env: AgentEnvironment,
  signal: AbortSignal,
  role: AgentRole = 'main',
  { attachImage }: AgentToolOptions = {},
): AgentToolSet {
  const inOrder = callOrder();

  const read = {
    readFile: inOrder(readFile(env, signal, attachImage), false),
    searchCode: inOrder(searchCode(env, signal), false),
    findFiles: inOrder(findFiles(env, signal), false),
    fetchUrl: inOrder(fetchUrl(env, signal), false),
    webSearch: inOrder(webSearch, false),
  };
  const write = {
    shell: inOrder(shell(env, signal), true),
    stopProcess: inOrder(stopProcess(env), true),
    editFile: inOrder(editFile(env, signal), true),
    writeFile: inOrder(writeFile(env, signal), true),
  };
  const browserTool = env.browser
    ? { browser: inOrder(browser(env.browser, signal, attachImage), true) }
    : {};
  // Starting a subagent returns at once, so it never waits for other calls.
  const subagents = env.subagents?.kinds.length
    ? {
        subagent: subagent(env.subagents),
        messageSubagent: messageSubagent(env.subagents),
        stopSubagent: stopSubagent(env.subagents),
      }
    : {};
  if (role === 'side') {
    return {
      readFile: read.readFile,
      searchCode: read.searchCode,
      findFiles: read.findFiles,
    } as AgentToolSet;
  }
  if (role === 'explore') {
    return { ...read, ...subagents } as AgentToolSet;
  }
  if (role === 'worker') {
    return { ...read, ...write, ...browserTool, ...subagents } as AgentToolSet;
  }
  return mainTools(
    env,
    signal,
    inOrder,
    read,
    write,
    browserTool,
    subagents,
  ) as AgentToolSet;
}

function mainTools(
  env: AgentEnvironment,
  signal: AbortSignal,
  inOrder: ReturnType<typeof callOrder>,
  read: ReadTools,
  { shell, stopProcess, editFile, writeFile }: WriteTools,
  browserTool: { browser?: ReturnType<typeof browser> },
  subagents: {
    subagent?: ReturnType<typeof subagent>;
    messageSubagent?: ReturnType<typeof messageSubagent>;
    stopSubagent?: ReturnType<typeof stopSubagent>;
  },
) {
  return {
    updatePlan: inOrder(updatePlan(env), true),
    shell,
    stopProcess,
    ...read,
    editFile,
    writeFile,
    ...browserTool,
    ...(env.openPullRequest && {
      openPullRequest: inOrder(openPullRequest(env, signal), true),
    }),
    remember: inOrder(remember(env), true),
    ...subagents,
    requestUserInput,
  };
}

type ReadTools = {
  readFile: ReturnType<typeof readFile>;
  searchCode: ReturnType<typeof searchCode>;
  findFiles: ReturnType<typeof findFiles>;
  fetchUrl: ReturnType<typeof fetchUrl>;
  webSearch: typeof webSearch;
};

type WriteTools = {
  shell: ReturnType<typeof shell>;
  stopProcess: ReturnType<typeof stopProcess>;
  editFile: ReturnType<typeof editFile>;
  writeFile: ReturnType<typeof writeFile>;
};

type MainTools = Omit<
  ReturnType<typeof mainTools>,
  | 'browser'
  | 'openPullRequest'
  | 'subagent'
  | 'messageSubagent'
  | 'stopSubagent'
> & {
  openPullRequest: ReturnType<typeof openPullRequest>;
  browser: ReturnType<typeof browser>;
  subagent: ReturnType<typeof subagent>;
  messageSubagent: ReturnType<typeof messageSubagent>;
  stopSubagent: ReturnType<typeof stopSubagent>;
};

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
