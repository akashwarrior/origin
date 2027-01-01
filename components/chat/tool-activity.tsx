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
import Image from 'next/image';
import Link from 'next/link';

import {
  CodeBlock,
  CodeBlockActions,
  CodeBlockContent,
  CodeBlockCopyButton,
} from '@/components/ui/code-block';
import {
  TraceLine,
  TraceIcon,
  TraceTitle,
  TraceCollapsible,
  TraceCollapsibleContent,
  TraceCollapsibleTrigger,
} from '@/components/ui/trace';
import { pullRequestPath } from '@/lib/github/pull-request-review';
import { publishedPull, type ChatPart } from '@/lib/project-chat/activity';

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

function shortPath(path?: string) {
  return path?.replace(/^\/workspace\//, '') ?? 'a file';
}

function shortUrl(url?: string) {
  return url?.replace(/^https?:\/\//, '').slice(0, 80) || 'a page';
}

function getToolFailureMessage(part: ToolActivityPart) {
  if (part.state === 'output-error') {
    return part.errorText;
  }
  if (part.state !== 'output-available') {
    return null;
  }
  const { output } = part;
  if ('error' in output && output.error) {
    return typeof output.error === 'string'
      ? output.error
      : output.error.message.split('\n').slice(-3).join('\n');
  }
  if ('httpStatus' in output && output.status === 'error') {
    return `HTTP ${output.httpStatus}`;
  }
  if ('exitCode' in output && output.exitCode !== 0) {
    return output.timedOut
      ? 'Timed out'
      : `Exited with code ${output.exitCode}`;
  }
  return null;
}

function labels(running: string, complete: string, error: string) {
  return { running, complete, error };
}

const browserLabels = {
  screenshot: labels(
    'Taking a screenshot',
    'Took a screenshot',
    'Screenshot failed',
  ),
  snapshot: labels(
    'Inspecting the page',
    'Inspected the page',
    'Could not inspect the page',
  ),
  run: labels(
    'Running Playwright in the browser',
    'Ran Playwright in the browser',
    'Playwright script failed',
  ),
  console: labels(
    'Checking browser console',
    'Checked browser console',
    'Could not read browser console',
  ),
  ports: labels(
    'Checking active ports',
    'Checked active ports',
    'Could not check active ports',
  ),
  close: labels(
    'Closing the browser',
    'Closed the browser',
    'Could not close the browser',
  ),
  preview: labels('Using the browser', 'Used the browser', 'Browser failed'),
};

type StepState = keyof ReturnType<typeof labels>;

type InlineToolPart = Exclude<
  ToolActivityPart,
  { type: 'tool-subagent' | 'tool-messageSubagent' | 'tool-stopSubagent' }
>;

function getToolActivityLabel(part: InlineToolPart, state: StepState) {
  function verb(running: string, complete: string, error: string) {
    return labels(running, complete, error)[state];
  }
  if (
    part.state === 'output-available' &&
    (part.type === 'tool-browser' || part.type === 'tool-readFile')
  ) {
    const failure = 'error' in part.output ? part.output.error : null;
    if (typeof failure === 'object' && failure?.code === 'IMAGE_SAVE_FAILED') {
      return part.type === 'tool-browser'
        ? 'Could not save screenshot'
        : `Could not save image ${shortPath(part.input?.path)}`;
    }
  }
  switch (part.type) {
    case 'tool-stopProcess':
      return `${verb('Stopping', 'Stopped', 'Could not stop')} ${part.input?.name ?? 'a process'}`;
    case 'tool-shell': {
      const command = part.input?.command?.split('\n', 1)[0] ?? 'a command';
      return (
        <>
          {verb('Running', 'Ran', 'Ran')}{' '}
          <code className="font-mono text-sm">
            {command.length > 120 ? `${command.slice(0, 120)}…` : command}
          </code>
        </>
      );
    }
    case 'tool-readFile':
      return `${verb('Reading', 'Read', 'Could not read')} ${shortPath(part.input?.path)}`;
    case 'tool-editFile':
      return `${verb('Editing', 'Edited', 'Could not edit')} ${shortPath(part.input?.path)}`;
    case 'tool-writeFile':
      return `${verb('Writing', 'Wrote', 'Could not write')} ${shortPath(part.input?.path)}`;
    case 'tool-searchCode':
      return `${verb('Searching for', 'Searched for', 'Search failed for')} ${part.input?.pattern ? `“${part.input.pattern}”` : 'code'}`;
    case 'tool-findFiles':
      return `${verb('Finding', 'Found', 'Could not find')} ${part.input?.pattern ? `“${part.input.pattern}”` : 'files'}`;
    case 'tool-fetchUrl':
      return `${verb('Reading', 'Read', 'Could not read')} ${shortUrl(part.input?.url)}`;
    case 'tool-remember':
      return verb(
        'Updating memory',
        part.input?.action === 'delete' ? 'Forgot a note' : 'Saved a note',
        'Could not update memory',
      );
    case 'tool-updatePlan': {
      const progress =
        part.state === 'output-available' ? part.output.progress : undefined;
      return verb(
        'Updating the plan',
        `Updated the plan${progress ? ` · ${progress}` : ''}`,
        'Could not update the plan',
      );
    }
    case 'tool-openPullRequest': {
      const pull = publishedPull(part);
      if (pull) {
        return (
          <Link
            href={pullRequestPath(pull)}
            className="underline underline-offset-2"
          >
            {pull.status === 'updated' ? 'Updated' : 'Opened'} pull request #
            {pull.number}
          </Link>
        );
      }
      return verb(
        'Pushing and opening a pull request',
        'Published pull request',
        'Pull request failed',
      );
    }
    case 'tool-webSearch':
      return `${verb('Searching the web for', 'Searched the web for', 'Web search failed for')} ${part.input?.query ?? 'the web'}`;
    case 'tool-browser': {
      const action = part.input?.action;
      if (action === 'open') {
        return `${verb('Opening', 'Opened', 'Could not open')} ${shortUrl(part.input?.url)}`;
      }
      return browserLabels[action ?? 'preview'][state];
    }
  }
}

function ShellOutput({
  part,
  error,
}: {
  part: Extract<ToolActivityPart, { type: 'tool-shell' }>;
  error: string | null;
}) {
  const input = part.input;
  const output = part.state === 'output-available' ? part.output : undefined;
  const text = [
    input?.command ? `$ ${input.command}` : '',
    output && 'output' in output ? output.output.trim() : '',
    error,
  ]
    .filter(Boolean)
    .join('\n\n');
  return (
    <CodeBlock
      size="sm"
      variant={error ? 'destructive' : 'default'}
      className="max-h-72"
    >
      <CodeBlockActions>
        <CodeBlockCopyButton
          value={text}
          aria-label="Copy shell output"
          title="Copy shell output"
        />
      </CodeBlockActions>
      <CodeBlockContent wrap className="text-xs">
        {text}
      </CodeBlockContent>
    </CodeBlock>
  );
}

function toolDetails(part: ToolActivityPart, error: string | null) {
  if (
    part.type === 'tool-shell' &&
    (part.state === 'output-available' || part.state === 'output-error')
  ) {
    return <ShellOutput part={part} error={error} />;
  }
  if (error) {
    return (
      <div className="text-xs whitespace-pre-wrap text-destructive">
        {error}
      </div>
    );
  }
  if (
    part.state !== 'output-available' ||
    (part.type !== 'tool-browser' && part.type !== 'tool-readFile')
  ) {
    return null;
  }
  const { output } = part;
  if (!('imageUrl' in output) || !output.imageUrl) {
    return null;
  }
  const alt =
    part.type === 'tool-readFile'
      ? `Image ${part.input.path}`
      : 'url' in part.output && part.output.url
        ? `Screenshot of ${part.output.url}`
        : 'Browser screenshot';
  return (
    <a
      href={output.imageUrl}
      target="_blank"
      rel="noopener noreferrer"
      className="mt-1.5 block max-w-md overflow-hidden rounded-lg border border-border/80 bg-muted/20 shadow-xs"
    >
      <Image
        src={output.imageUrl}
        alt={alt}
        width={
          'width' in output && typeof output.width === 'number'
            ? output.width
            : 1280
        }
        height={
          'height' in output && typeof output.height === 'number'
            ? output.height
            : 800
        }
        unoptimized
        className="h-auto w-full object-contain"
      />
    </a>
  );
}

export function ToolActivity({ part }: { part: InlineToolPart }) {
  const error = getToolFailureMessage(part);
  const state =
    error !== null || part.state === 'output-denied'
      ? 'error'
      : part.state === 'output-available'
        ? 'complete'
        : 'running';
  const Icon = TOOLS[part.type].icon;
  const line = (
    <TraceLine status={state === 'complete' ? undefined : state}>
      <TraceIcon>
        <Icon />
      </TraceIcon>
      <TraceTitle>{getToolActivityLabel(part, state)}</TraceTitle>
    </TraceLine>
  );
  const details = toolDetails(part, error);
  if (!details) {
    return line;
  }
  return (
    <TraceCollapsible>
      <TraceCollapsibleTrigger>{line}</TraceCollapsibleTrigger>
      <TraceCollapsibleContent
        className={error && part.type !== 'tool-shell' ? undefined : 'pl-3'}
      >
        {details}
      </TraceCollapsibleContent>
    </TraceCollapsible>
  );
}
