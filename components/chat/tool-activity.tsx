import Link from 'next/link';
import {
  BotIcon,
  FilePenIcon,
  FileTextIcon,
  FolderSearchIcon,
  GitPullRequestIcon,
  GlobeIcon,
  ListChecksIcon,
  MessageSquareIcon,
  NotebookPenIcon,
  SearchIcon,
  SquareIcon,
  SquareTerminalIcon,
  type LucideIcon,
} from 'lucide-react';

import {
  parsePullRequestInput,
  pullRequestPath,
} from '@/lib/github/pull-request-review';
import type { ChatPart } from '@/lib/project-chat/activity';

/** The agent's tools as a run's steps show them: an icon, and what the status line says while one runs. */
export const TOOLS = {
  'tool-stopProcess': { icon: SquareIcon, doing: 'Stopping a process' },
  'tool-shell': { icon: SquareTerminalIcon, doing: 'Running a command' },
  'tool-readFile': { icon: FileTextIcon, doing: 'Reading files' },
  'tool-editFile': { icon: FilePenIcon, doing: 'Editing files' },
  'tool-writeFile': { icon: FilePenIcon, doing: 'Writing files' },
  'tool-searchCode': { icon: SearchIcon, doing: 'Searching the code' },
  'tool-findFiles': { icon: FolderSearchIcon, doing: 'Finding files' },
  'tool-fetchUrl': { icon: GlobeIcon, doing: 'Reading a web page' },
  'tool-subagent': { icon: BotIcon, doing: 'Starting a subagent' },
  'tool-messageSubagent': {
    icon: MessageSquareIcon,
    doing: 'Messaging a subagent',
  },
  'tool-stopSubagent': { icon: SquareIcon, doing: 'Stopping a subagent' },
  'tool-remember': { icon: NotebookPenIcon, doing: 'Updating memory' },
  'tool-updatePlan': { icon: ListChecksIcon, doing: 'Updating the plan' },
  'tool-openPullRequest': {
    icon: GitPullRequestIcon,
    doing: 'Opening a pull request',
  },
  'tool-webSearch': { icon: GlobeIcon, doing: 'Searching the web' },
  'tool-browser': { icon: GlobeIcon, doing: 'Using the browser' },
} satisfies Record<string, { icon: LucideIcon; doing: string }>;
export type ToolActivityPart = Extract<ChatPart, { type: keyof typeof TOOLS }>;

export function isToolActivityPart(part: ChatPart): part is ToolActivityPart {
  return Object.hasOwn(TOOLS, part.type);
}

function shortPath(path: unknown) {
  return typeof path === 'string'
    ? path.replace(/^\/workspace\//, '')
    : 'a file';
}

export function getToolFailureMessage(part: ToolActivityPart) {
  if (part.state === 'output-error') {
    return part.errorText;
  }
  if (part.state !== 'output-available') {
    return null;
  }
  const output: unknown = part.output;
  if (typeof output !== 'object' || output === null) {
    return null;
  }
  if ('error' in output && typeof output.error === 'string') {
    return output.error;
  }
  if (
    part.type === 'tool-fetchUrl' &&
    'status' in output &&
    output.status === 'error' &&
    'httpStatus' in output
  ) {
    return `HTTP ${output.httpStatus}`;
  }
  if (
    'error' in output &&
    typeof output.error === 'object' &&
    output.error !== null &&
    'message' in output.error &&
    typeof output.error.message === 'string'
  ) {
    return output.error.message.split('\n').slice(-3).join('\n');
  }
  if (
    part.type === 'tool-shell' &&
    'exitCode' in output &&
    output.exitCode !== 0
  ) {
    return 'timedOut' in output && output.timedOut
      ? 'Timed out'
      : `Exited with code ${String(output.exitCode)}`;
  }
  return null;
}

type StepState = 'loading' | 'complete' | 'error';

/** "Reading" while it runs, "Read" once done, "Could not read" if it failed. */
function verb(
  state: StepState,
  loading: string,
  complete: string,
  error: string,
) {
  return state === 'loading'
    ? loading
    : state === 'complete'
      ? complete
      : error;
}

function text(value: unknown, fallback: string) {
  return typeof value === 'string' ? value : fallback;
}

export function getToolActivityLabel(part: ToolActivityPart, state: StepState) {
  const input = part.input as Record<string, unknown> | undefined;
  if (
    part.state === 'output-available' &&
    (part.type === 'tool-browser' || part.type === 'tool-readFile')
  ) {
    const failure =
      part.output && typeof part.output === 'object' && 'error' in part.output
        ? part.output.error
        : null;
    if (typeof failure === 'object' && failure?.code === 'IMAGE_SAVE_FAILED') {
      return part.type === 'tool-browser'
        ? 'Could not save screenshot'
        : `Could not save image ${shortPath(input?.path)}`;
    }
  }
  switch (part.type) {
    case 'tool-stopProcess':
      return `${verb(state, 'Stopping', 'Stopped', 'Could not stop')} ${text(input?.name, 'a process')}`;
    case 'tool-shell': {
      const command = text(input?.command, 'a command').split('\n')[0];
      return (
        <>
          {verb(state, 'Running', 'Ran', 'Ran')}{' '}
          <code className="font-mono text-sm">
            {command.length > 120 ? `${command.slice(0, 120)}…` : command}
          </code>
        </>
      );
    }
    case 'tool-readFile':
      return `${verb(state, 'Reading', 'Read', 'Could not read')} ${shortPath(input?.path)}`;
    case 'tool-editFile':
      return `${verb(state, 'Editing', 'Edited', 'Could not edit')} ${shortPath(input?.path)}`;
    case 'tool-writeFile':
      return `${verb(state, 'Writing', 'Wrote', 'Could not write')} ${shortPath(input?.path)}`;
    case 'tool-searchCode':
      return `${verb(state, 'Searching for', 'Searched for', 'Search failed for')} ${typeof input?.pattern === 'string' ? `“${input.pattern}”` : 'code'}`;
    case 'tool-findFiles':
      return `${verb(state, 'Finding', 'Found', 'Could not find')} ${typeof input?.pattern === 'string' ? `“${input.pattern}”` : 'files'}`;
    case 'tool-fetchUrl':
      return `${verb(state, 'Reading', 'Read', 'Could not read')} ${typeof input?.url === 'string' ? input.url.replace(/^https?:\/\//, '').slice(0, 80) : 'a page'}`;
    case 'tool-remember':
      return state === 'complete'
        ? input?.action === 'delete'
          ? 'Forgot a note'
          : 'Saved a note'
        : verb(state, 'Updating memory', '', 'Could not update memory');
    case 'tool-updatePlan': {
      const progress =
        part.state === 'output-available'
          ? (part.output as { progress?: string } | undefined)?.progress
          : undefined;
      return verb(
        state,
        'Updating the plan',
        `Updated the plan${progress ? ` · ${progress}` : ''}`,
        'Could not update the plan',
      );
    }
    case 'tool-openPullRequest': {
      const output =
        part.state === 'output-available'
          ? (part.output as { url?: string; number?: number; status?: string })
          : null;
      const pull =
        state === 'complete' && output?.url
          ? parsePullRequestInput(output.url)
          : null;
      if (pull) {
        return (
          <Link
            href={pullRequestPath(pull)}
            className="underline underline-offset-2"
          >
            {output?.status === 'updated' ? 'Updated' : 'Opened'} pull request #
            {pull.number}
          </Link>
        );
      }
      return verb(
        state,
        'Pushing and opening a pull request',
        'Published pull request',
        'Pull request failed',
      );
    }
    case 'tool-webSearch':
      return `${verb(state, 'Searching the web for', 'Searched the web for', 'Web search failed for')} ${text(input?.query, 'the web')}`;
    case 'tool-browser': {
      const action = text(input?.action, 'browse');
      const url =
        typeof input?.url === 'string'
          ? input.url.replace(/^https?:\/\//, '').slice(0, 80)
          : '';
      switch (action) {
        case 'open':
          return `${verb(state, 'Opening', 'Opened', 'Could not open')} ${url || 'a page'}`;
        case 'screenshot':
          return verb(
            state,
            'Taking a screenshot',
            'Took a screenshot',
            'Screenshot failed',
          );
        case 'snapshot':
          return verb(
            state,
            'Inspecting the page',
            'Inspected the page',
            'Could not inspect the page',
          );
        case 'run':
          return verb(
            state,
            'Running Playwright in the browser',
            'Ran Playwright in the browser',
            'Playwright script failed',
          );
        case 'console':
          return verb(
            state,
            'Checking browser console',
            'Checked browser console',
            'Could not read browser console',
          );
        case 'ports':
          return verb(
            state,
            'Checking active ports',
            'Checked active ports',
            'Could not check active ports',
          );
        case 'close':
          return verb(
            state,
            'Closing the browser',
            'Closed the browser',
            'Could not close the browser',
          );
        default:
          return `${verb(state, 'Using', 'Used', 'Browser failed on')} browser (${action})`;
      }
    }
  }
}
