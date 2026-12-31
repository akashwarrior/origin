import 'server-only';

import { z } from 'zod';

import { addStepUsage, emptyScorecard } from '@/ai/agent';
import { runLoop } from '@/ai/loop';
import type { ModelMessage } from '@/ai/model/messages';
import { tool, type ToolSet } from '@/ai/tools/tool';
import { sseStream, UI_STREAM_HEADERS, type UIChunk } from '@/ai/ui-stream';
import { checkFrequency } from '@/lib/sessions/limits.server';
import {
  checkpointUsage,
  recordUsage,
  checkUsageLimit,
} from '@/lib/sessions/usage.server';
import { BRAND } from '@/lib/brand';
import { errorMessage } from '@/lib/utils';

import type {
  PullRequestDetails,
  PullRequestFilesPayload,
  PullRequestRef,
  PullRequestSummary,
} from './pull-request-review';
import {
  getPullRequestActivity,
  getPullRequestFileContent,
  getPullRequestFiles,
  getPullRequestSummary,
} from './pull-request-review.server';

const DIFF_BUDGET = 60_000;
const FILE_READ_LIMIT = 24_000;

function buildPrContext(
  details: PullRequestDetails,
  filesPayload: PullRequestFilesPayload,
) {
  const lines = [
    `# Pull Request #${details.number} in ${details.repository.fullName}`,
    `Title: ${details.title}`,
    `State: ${details.state} | Branch: ${details.head.ref} -> ${details.base.ref}`,
    `Author: ${details.author?.login ?? 'unknown'} | Stats: ${details.stats.changedFiles} files, +${details.stats.additions} -${details.stats.deletions}, ${details.stats.commits} commits`,
  ];
  if (details.body.trim()) {
    lines.push('', '## Description', details.body.trim().slice(0, 6_000));
  }
  lines.push(
    '',
    '## Changed files',
    ...filesPayload.files.map(
      f => `- ${f.path} (${f.status}, +${f.additions} -${f.deletions})`,
    ),
    ...(details.stats.changedFiles > filesPayload.files.length
      ? ['GitHub omitted some changed files.']
      : []),
  );

  if (details.threads.length) {
    lines.push('', '## Inline review threads');
    for (const thread of details.threads.slice(0, 25)) {
      const first = thread.comments[0];
      lines.push(
        `- ${thread.path}${thread.line == null ? '' : `:${thread.line}`} (${thread.isResolved ? 'resolved' : 'open'}): ${first?.author?.login ?? 'user'}: ${first?.body.slice(0, 300) ?? ''}`,
      );
    }
  }

  lines.push('', '## Diff');
  let used = 0;
  for (const file of filesPayload.files) {
    const patch = filesPayload.patches[file.path];
    if (!patch) {
      continue;
    }
    const block = `### ${file.path}\n\`\`\`diff\n${patch}\n\`\`\``;
    if (used + block.length > DIFF_BUDGET) {
      lines.push(
        `\n…(remaining diffs omitted; use readPrFile to inspect any file in full)`,
      );
      break;
    }
    lines.push(block);
    used += block.length;
  }
  return lines.join('\n');
}

function prChatTools(
  userId: string,
  ref: PullRequestRef,
  details: PullRequestDetails,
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
      execute: async ({ path, ref: which, offset, limit }) => {
        const sha = which === 'base' ? details.base.sha : details.head.sha;
        const content = await getPullRequestFileContent(userId, ref, path, sha);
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

async function allChangedFiles(
  userId: string,
  ref: PullRequestRef,
  details: PullRequestSummary,
  signal: AbortSignal,
) {
  const revision = { base: details.base.sha, head: details.head.sha };
  const first = await getPullRequestFiles(userId, ref, revision);
  const files: PullRequestFilesPayload = {
    ...first,
    patches: Object.create(null),
  };
  let next = first.nextPage;
  let budget = DIFF_BUDGET;
  const keepPatches = (page: PullRequestFilesPayload) => {
    for (const [path, patch] of Object.entries(page.patches)) {
      if (budget <= 0) {
        break;
      }
      files.patches[path] = patch;
      budget -= patch.length;
    }
  };
  keepPatches(first);
  while (next) {
    signal.throwIfAborted();
    const batch = await getPullRequestFiles(
      userId,
      ref,
      revision,
      next,
      Math.min(next + 4, files.lastPage ?? next),
    );
    files.files.push(...batch.files);
    keepPatches(batch);
    next = batch.nextPage;
  }
  return files;
}

/** Streams a fast, read-only AI review chat about a GitHub pull request using `runLoop` over SSE. */
export async function streamPrChat(
  userId: string,
  ref: PullRequestRef,
  history: Array<{ role: 'user' | 'assistant'; text: string }>,
  signal: AbortSignal,
) {
  await checkUsageLimit(userId);
  await checkFrequency(userId, 'reviews');
  const summary = getPullRequestSummary(userId, ref);
  const [pull, activity, filesPayload] = await Promise.all([
    summary,
    getPullRequestActivity(userId, ref),
    summary.then(pr => allChangedFiles(userId, ref, pr, signal)),
  ]);
  const details = { ...pull, ...activity };

  const instructions = [
    `You are ${BRAND.name}, a senior code reviewer helping a developer inspect GitHub pull request #${details.number} in ${details.repository.fullName}.`,
    "You are read-only here: you cannot edit files or push commits directly, though the user can click 'Edit in Origin' to launch an Origin coding session on this PR's branch.",
    'Be direct, concrete, and concise. Cite exact files and line numbers (`path/to/file.ts:42`) when pointing out bugs, security issues, edge cases, or architecture details. Use `readPrFile` when you need more surrounding code than the diff shows.',
    buildPrContext(details, filesPayload),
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
  let closed = false;
  const chunks = new ReadableStream<UIChunk>({
    start(controller) {
      const write = (chunk: UIChunk) => {
        if (closed) {
          return;
        }
        try {
          controller.enqueue(chunk);
        } catch {
          closed = true;
        }
      };
      write({ type: 'start', messageId: crypto.randomUUID() });
      void runLoop({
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
        signal: AbortSignal.any([signal, cancelled.signal]),
        onUsage: usage => addStepUsage(card, usage),
        onToolEnd: ({ error }) => {
          card.toolCalls++;
          if (error) {
            card.toolErrors++;
          }
        },
        write,
      })
        .then(result => {
          write({ type: 'finish', finishReason: result.finishReason });
        })
        .catch(error => {
          if (!signal.aborted) {
            write({
              type: 'error',
              errorText: errorMessage(error, 'Could not answer right now.'),
            });
          }
        })
        .finally(async () => {
          card.durationMs = Date.now() - startedAt.getTime();
          if (card.steps) {
            await recordUsage(userId, projectId, runId, startedAt, card).catch(
              console.error,
            );
          }
          if (!closed) {
            closed = true;
            try {
              controller.close();
            } catch {
              // Consumer already cancelled.
            }
          }
        });
    },
    cancel() {
      cancelled.abort();
      closed = true;
    },
  });

  return new Response(sseStream(chunks).pipeThrough(new TextEncoderStream()), {
    headers: { ...UI_STREAM_HEADERS, 'Cache-Control': 'no-store' },
  });
}
