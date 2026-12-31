import 'server-only';

import prisma from '@/lib/prisma';
import { BRAND } from '@/lib/brand';

const TRANSCRIPT_LIMIT = 40_000;

type Part = {
  type: string;
  text?: string;
  input?: Record<string, unknown>;
  output?: Record<string, unknown>;
  state?: string;
};

function describePart(part: Part): string | null {
  const input = part.input ?? {};
  const first = (value: unknown) =>
    typeof value === 'string' ? value.split('\n')[0].slice(0, 200) : '';
  if (part.type.startsWith('tool-')) {
    if (part.state === 'output-error' || part.output?.status === 'error') {
      return `  ${part.type.slice(5)} failed${input.path ? ' for ' + first(input.path) : ''}`;
    }
    if (part.state !== 'output-available') {
      return null;
    }
  }
  switch (part.type) {
    case 'text':
      return part.text?.trim() ? `Agent: ${part.text.trim()}` : null;
    case 'tool-stopProcess':
      return `  stopped process: ${first(input.name)}`;
    case 'tool-shell':
      return `  ran: ${first(input.command)}${part.output && 'exitCode' in part.output ? ` (exit ${String(part.output.exitCode)})` : ''}`;
    case 'tool-readFile':
      return `  read ${first(input.path)}`;
    case 'tool-editFile':
      return `  edited ${first(input.path)}`;
    case 'tool-writeFile':
      return `  wrote ${first(input.path)}`;
    case 'tool-searchCode':
      return `  searched for ${first(input.pattern)}`;
    case 'tool-webSearch':
      return `  searched the web for ${first(input.query)}`;
    case 'tool-updatePlan': {
      const items = Array.isArray(input.items)
        ? (input.items as Array<{ title?: string; status?: string }>)
        : [];
      return `  plan: ${items.map(item => `[${item.status}] ${item.title}`).join('; ')}`;
    }
    case 'tool-openPullRequest': {
      const status = part.output?.status;
      return status === 'opened' || status === 'updated'
        ? `  ${status} pull request ${first(part.output?.url)}`
        : null;
    }
    default:
      return null;
  }
}

/** A plain-text account of the main session, most recent last, trimmed from the front to fit. */
async function sessionTranscript(projectId: string) {
  const rows = await prisma.chatMessage.findMany({
    where: {
      thread: { projectId, kind: 'MAIN' },
      role: { in: ['USER', 'ASSISTANT'] },
    },
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    select: { id: true, role: true, parts: true },
  });
  const lines: string[] = [];
  for (const row of rows) {
    const parts = (row.parts ?? []) as Part[];
    if (row.role === 'USER') {
      const text = parts
        .filter(part => part.type === 'text')
        .map(part => part.text)
        .join('\n')
        .trim();
      if (text) {
        lines.push(`\n[message ${row.id}] User: ${text}`);
      }
    } else {
      lines.push(`[message ${row.id}]`);
      for (const part of parts) {
        const line = describePart(part);
        if (line) {
          lines.push(line);
        }
      }
    }
  }
  const transcript = lines.join('\n');
  return transcript.length > TRANSCRIPT_LIMIT
    ? `…(earlier part omitted)\n${transcript.slice(-TRANSCRIPT_LIMIT)}`
    : transcript;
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
