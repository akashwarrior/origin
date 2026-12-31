import 'server-only';

import { z } from 'zod';

import { addStepUsage, emptyScorecard } from '@/ai/agent';
import { runLoop } from '@/ai/loop';
import type { ModelMessage } from '@/ai/model/messages';
import { tool, type ToolSet } from '@/ai/tools/tool';
import { sseStream, UI_STREAM_HEADERS, type UIChunk } from '@/ai/ui-stream';
import { BRAND } from '@/lib/brand';
import { checkFrequency } from '@/lib/sessions/limits.server';
import {
  checkpointUsage,
  recordUsage,
  checkUsageLimit,
} from '@/lib/sessions/usage.server';
import { errorMessage } from '@/lib/utils';

import type { PullRequestRef, PullRequestSummary } from './pull-request-review';
import {
  getPullRequestChatContext,
  getPullRequestFileContent,
} from './pull-request-review.server';

const FILE_READ_LIMIT = 24_000;

function buildPrContext({
  summary: details,
  files,
  patches,
  truncated,
  threads,
}: Awaited<ReturnType<typeof getPullRequestChatContext>>) {
  const lines = [
    `# Pull Request #${details.number} in ${details.repository.fullName}`,
    `Title: ${details.title}`,
    `State: ${details.state} | Branch: ${details.head.ref} -> ${details.base.ref}`,
    `Author: ${details.author?.login ?? 'unknown'} | Stats: ${details.stats.changedFiles} files, +${details.stats.additions} -${details.stats.deletions}, ${details.stats.commits} commits`,
  ];
  const body = details.body.trim();
  if (body) {
    lines.push('', '## Description', body.slice(0, 6_000));
  }
  lines.push('', '## Changed files');
  for (const file of files) {
    lines.push(
      `- ${file.path} (${file.status}, +${file.additions} -${file.deletions})`,
    );
  }
  if (details.stats.changedFiles > files.length) {
    lines.push('GitHub omitted some changed files.');
  }

  if (threads.length) {
    lines.push('', '## Inline review threads');
    for (const thread of threads) {
      const first = thread.comments.nodes[0];
      lines.push(
        `- ${thread.path}${thread.line == null ? '' : `:${thread.line}`} (${thread.isResolved ? 'resolved' : 'open'}): ${first?.author?.login ?? 'user'}: ${first?.body.slice(0, 300) ?? ''}`,
      );
    }
  }

  lines.push('', '## Diff');
  for (const { path, patch } of patches) {
    lines.push(`### ${path}`, '```diff', patch, '```');
  }
  if (truncated) {
    lines.push(
      'Some diffs were omitted. Use readPrFile to inspect those files.',
    );
  }
  return lines.join('\n');
}

function prChatTools(
  userId: string,
  ref: PullRequestRef,
  details: PullRequestSummary,
): ToolSet {
  return {
    readPrFile: tool({
      description:
        "Read a file from the pull request's head (or base) branch on GitHub when the diff does not show enough context.",
      inputSchema: z.strictObject({
        path: z
          .string()
          .min(1)
          .max(1_000)
          .describe('Repository-relative file path, e.g. src/app.ts.'),
        ref: z
          .enum(['head', 'base'])
          .default('head')
          .describe(
            'Which commit to read from (head = PR branch, base = target branch).',
          ),
        offset: z
          .number()
          .int()
          .min(1)
          .default(1)
          .describe('1-based start line.'),
        limit: z
          .number()
          .int()
          .min(1)
          .max(500)
          .default(250)
          .describe('Max lines to return.'),
      }),
      execute: async ({ path, ref: which, offset, limit }, { signal }) => {
        const sha = which === 'base' ? details.base.sha : details.head.sha;
        const content = await getPullRequestFileContent(
          userId,
          ref,
          path,
          sha,
          signal,
        );
        if (content === null) {
          return { error: `File not found at ${which}: ${path}` };
        }
        const allLines = content.split('\n');
        const slice = allLines.slice(offset - 1, offset - 1 + limit);
        const numbered = slice
          .map((line, i) => `${offset + i}\t${line}`)
          .join('\n');
        return {
          path,
          ref: which,
          totalLines: allLines.length,
          content:
            numbered.length > FILE_READ_LIMIT
              ? `${numbered.slice(0, FILE_READ_LIMIT)}\n…[truncated]`
              : numbered,
        };
      },
    }),
  };
}

export async function streamPrChat(
  userId: string,
  ref: PullRequestRef,
  history: Array<{ role: 'user' | 'assistant'; text: string }>,
  signal: AbortSignal,
) {
  await checkUsageLimit(userId);
  await checkFrequency(userId, 'reviews');
  const context = await getPullRequestChatContext(userId, ref, signal);
  const { summary: details } = context;
  const instructions = [
    `You are ${BRAND.name}, a senior code reviewer helping a developer inspect GitHub pull request #${details.number} in ${details.repository.fullName}.`,
    "You are read-only here: you cannot edit files or push commits directly, though the user can click 'Edit in Origin' to launch an Origin coding session on this PR's branch.",
    'Be direct, concrete, and concise. Cite exact files and line numbers (`path/to/file.ts:42`) when pointing out bugs, security issues, edge cases, or architecture details. Use `readPrFile` when you need more surrounding code than the diff shows.',
    buildPrContext(context),
  ].join('\n\n');

  const messages: ModelMessage[] = history.map((item): ModelMessage =>
    item.role === 'assistant'
      ? { role: 'assistant', content: [{ type: 'text', text: item.text }] }
      : { role: 'user', content: item.text },
  );

  const tools = prChatTools(userId, ref, details);

  const card = emptyScorecard();
  const startedAt = new Date();
  const runId = crypto.randomUUID();
  const projectId = `pr:${ref.owner}/${ref.repo}#${ref.number}`;
  const cancelled = new AbortController();
  const runSignal = AbortSignal.any([signal, cancelled.signal]);
  const chunks = new ReadableStream<UIChunk>({
    async start(controller) {
      const write = (chunk: UIChunk) => {
        if (!runSignal.aborted) {
          controller.enqueue(chunk);
        }
      };
      write({ type: 'start', messageId: crypto.randomUUID() });
      try {
        const result = await runLoop({
          purpose: 'sideChat',
          promptCacheKey: `pr-chat:${ref.owner}/${ref.repo}#${ref.number}:${details.head.sha}`,
          instructions,
          messages,
          tools,
          maxSteps: 8,
          prepareStep: async () => {
            await checkpointUsage(userId, projectId, runId, startedAt, card);
            return {};
          },
          signal: runSignal,
          onUsage: usage => addStepUsage(card, usage),
          onToolEnd: ({ error }) => {
            card.toolCalls++;
            if (error) {
              card.toolErrors++;
            }
          },
          write,
        });
        write({ type: 'finish', finishReason: result.finishReason });
      } catch (error) {
        write({
          type: 'error',
          errorText: errorMessage(error, 'Could not answer right now.'),
        });
      } finally {
        card.durationMs = Date.now() - startedAt.getTime();
        if (card.steps) {
          await recordUsage(userId, projectId, runId, startedAt, card).catch(
            console.error,
          );
        }
        if (!cancelled.signal.aborted) {
          controller.close();
        }
      }
    },
    cancel() {
      cancelled.abort();
    },
  });

  return new Response(sseStream(chunks).pipeThrough(new TextEncoderStream()), {
    headers: UI_STREAM_HEADERS,
  });
}
