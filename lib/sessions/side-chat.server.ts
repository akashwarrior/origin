import 'server-only';

import { isStaticToolUIPart } from 'ai';
import type { ChatMessageRole } from '@/generated/prisma/enums';
import type { ChatPart } from '@/lib/project-chat/activity';
import prisma from '@/lib/prisma';
import { BRAND } from '@/lib/brand';

const TRANSCRIPT_LIMIT = 40_000;
const PAGE_SIZE = 20;

function firstLine(value: string) {
  return value.slice(0, 200).split('\n', 1)[0];
}

function describePart(part: ChatPart): string | null {
  if (part.type === 'text') {
    const text = part.text.trim();
    return text ? `Agent: ${text}` : null;
  }
  if (!isStaticToolUIPart(part)) {
    return null;
  }
  if (
    part.state === 'output-error' ||
    (part.output &&
      typeof part.output === 'object' &&
      'status' in part.output &&
      part.output.status === 'error')
  ) {
    const path =
      part.input && typeof part.input === 'object' && 'path' in part.input
        ? part.input.path
        : null;
    return `  ${part.type.slice(5)} failed${typeof path === 'string' ? ' for ' + firstLine(path) : ''}`;
  }
  if (part.state !== 'output-available') {
    return null;
  }
  switch (part.type) {
    case 'tool-stopProcess':
      return `  stopped process: ${firstLine(part.input.name)}`;
    case 'tool-shell':
      return `  ran: ${firstLine(part.input.command)}${'exitCode' in part.output ? ` (exit ${part.output.exitCode})` : ''}`;
    case 'tool-readFile':
      return `  read ${firstLine(part.input.path)}`;
    case 'tool-editFile':
      return `  edited ${firstLine(part.input.path)}`;
    case 'tool-writeFile':
      return `  wrote ${firstLine(part.input.path)}`;
    case 'tool-searchCode':
      return `  searched for ${firstLine(part.input.pattern)}`;
    case 'tool-webSearch':
      return `  searched the web for ${firstLine(part.input.query)}`;
    case 'tool-updatePlan':
      return `  plan: ${part.input.items.map(item => `[${item.status}] ${item.title}`).join('; ')}`;
    case 'tool-openPullRequest': {
      const { status } = part.output;
      return status === 'opened' || status === 'updated'
        ? `  ${status} pull request ${firstLine(part.output.url)}`
        : null;
    }
    default:
      return null;
  }
}

function describeMessage(id: string, role: ChatMessageRole, parts: ChatPart[]) {
  const label = `[message ${id}]`;
  if (role === 'USER') {
    const text = parts
      .filter(part => part.type === 'text')
      .map(part => part.text)
      .join('\n')
      .trim();
    return text ? `\n${label} User: ${text}` : '';
  }
  return [label, ...parts.map(describePart)].filter(Boolean).join('\n');
}

// Tool results can dwarf the transcript. Stop reading older pages as soon as the context is full.
async function sessionTranscript(projectId: string) {
  let cursor: string | undefined;
  const messages: string[] = [];
  let length = 0;
  for (;;) {
    const rows = await prisma.chatMessage.findMany({
      where: {
        thread: { projectId, kind: 'MAIN' },
        role: { in: ['USER', 'ASSISTANT'] },
      },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      select: {
        id: true,
        role: true,
        parts: true,
        responseOf: { select: { id: true, activity: true } },
      },
      take: PAGE_SIZE,
      ...(cursor && { cursor: { id: cursor }, skip: 1 }),
    });
    for (const row of rows) {
      const parts = (row.parts as ChatPart[]).flatMap(part => {
        if (part.type !== 'data-steps') {
          return [part];
        }
        const run = row.responseOf.find(run => run.id === part.data.runId);
        return (run?.activity ?? []) as ChatPart[];
      });
      const message = describeMessage(row.id, row.role, parts);
      if (!message) {
        continue;
      }
      length += message.length + (messages.length ? 1 : 0);
      messages.push(message);
      if (length > TRANSCRIPT_LIMIT) {
        return `…(earlier part omitted)\n${messages.reverse().join('\n').slice(-TRANSCRIPT_LIMIT)}`;
      }
    }
    if (rows.length < PAGE_SIZE) {
      return messages.reverse().join('\n');
    }
    cursor = rows.at(-1)?.id;
  }
}

export async function sideChatInstructions(
  projectId: string,
  branchLabel: string | null,
) {
  const transcript = await sessionTranscript(projectId);
  return [
    `You are ${BRAND.name}, answering a side question about one of your work sessions while it carries on. You can read the transcript below and the session's files in /workspace; you can't change files, run commands or affect the session.`,
    "Answer in a sentence or two first, then any details that matter. Read files only for questions about code, and cite what you read as `path/to/file.ts:42`. If the answer depends on something you couldn't find, say what. No headings in short answers.",
    branchLabel
      ? `The user opened this side chat from this point in the session: "${branchLabel}"`
      : '',
    `# Session transcript\n${transcript || '(nothing has happened yet)'}`,
  ]
    .filter(Boolean)
    .join('\n\n');
}
