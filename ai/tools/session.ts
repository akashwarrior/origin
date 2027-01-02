import { tool } from '@/ai/tools/tool';
import { z } from 'zod';

import { repositoryName } from '@/ai/context/instructions';
import type { AgentEnvironment } from '@/ai/environment';
import { toolFailure } from '@/ai/tools/failure';

const planItemSchema = z.strictObject({
  title: z.string().min(1).max(200),
  status: z.enum(['pending', 'in_progress', 'done']),
});

export const updatePlan = (env: AgentEnvironment) =>
  tool({
    description:
      'Set the plan for a task of several steps: the whole ordered list, sent again whenever a step starts or finishes. The user sees it live. ' +
      'Keep exactly one step in_progress. Skip it for questions and one-step tasks.',
    inputSchema: z.strictObject({
      items: z.array(planItemSchema).min(1).max(20),
    }),
    execute: async ({ items }) => {
      await env.savePlan?.(items);
      const done = items.filter(item => item.status === 'done').length;
      return {
        status: 'saved' as const,
        progress: `${done}/${items.length} done`,
      };
    },
  });

export const openPullRequest = (env: AgentEnvironment, signal: AbortSignal) =>
  tool({
    description:
      'Only when the user explicitly requests a pull request, publish the committed agent/<topic> branch to the selected repository and open or update its pull request. ' +
      'A request to commit or push alone does not authorize this action.',
    inputSchema: z.strictObject({
      repoPath: z
        .string()
        .min(1)
        .max(500)
        .describe(
          'Absolute path of the git checkout, e.g. /workspace/my-repo.',
        ),
      title: z.string().min(1).max(200),
      body: z
        .string()
        .max(20_000)
        .describe(
          'Markdown in this shape: a one-paragraph summary of what changed and why; `## Changes` (the notable changes, by file or area); ' +
            "`## Testing` (the commands you ran and their results, and anything you couldn't test); `## Notes` only for follow-ups or risks. No filler.",
        ),
      base: z
        .string()
        .min(1)
        .max(200)
        .optional()
        .describe(
          "Branch to merge into. Defaults to the repository's default branch.",
        ),
      draft: z.boolean().default(false),
    }),
    execute: async ({ repoPath, title, body, base, draft }) => {
      if (!env.openPullRequest) {
        return toolFailure(
          'UNAVAILABLE',
          'Pull requests cannot be opened from this environment.',
        );
      }
      try {
        const info = await env.inspect(
          `git remote get-url origin && git rev-parse --abbrev-ref HEAD`,
          {
            cwd: repoPath,
            signal,
          },
        );
        if (info.exitCode !== 0) {
          return toolFailure(
            'NOT_A_REPOSITORY',
            info.stderr ||
              `${repoPath} is not a git checkout with an origin remote.`,
          );
        }
        const [remote = '', branch = ''] = info.stdout.trim().split('\n');
        const repository = repositoryName(remote);
        if (!repository) {
          return toolFailure(
            'NOT_GITHUB',
            'The origin remote is not a GitHub repository.',
          );
        }
        if (branch === 'HEAD') {
          return toolFailure(
            'DETACHED_HEAD',
            'Check out a branch before opening a pull request.',
          );
        }
        if (branch === base) {
          return toolFailure(
            'ON_BASE_BRANCH',
            `You are on ${branch}, the base branch.`,
            'Create a branch, commit there, and call again.',
          );
        }

        const status = await env.inspect('git status --porcelain', {
          cwd: repoPath,
          signal,
        });
        const uncommitted = status.stdout.split('\n').filter(Boolean);
        const pr = await env.openPullRequest({
          repoPath,
          signal,
          repository,
          branch,
          base,
          title,
          body,
          draft,
        });
        return {
          ...pr,
          repository,
          ...(uncommitted.length && {
            warning: `${uncommitted.length} uncommitted change(s) are not in the pull request: ${uncommitted.slice(0, 10).join(', ')}${uncommitted.length > 10 ? ', …' : ''}.`,
          }),
        };
      } catch (error) {
        return toolFailure(
          'PULL_REQUEST_FAILED',
          error,
          'Report the confirmed branch or PR state. Stop on cancellation, conflict or unknown outcome. Ask for clarification before publishing again.',
        );
      }
    },
  });

export const remember = (env: AgentEnvironment) =>
  tool({
    description:
      'Save, change or delete a memory note: something you should know in later sessions. Use it only when the user asks you to remember, ' +
      'forget or correct something, and save what they meant in one or two plain sentences. A note is about the user (their preferences) or about one repository (how to build, test or work in it). ' +
      'Notes you already have are listed under Memory with their ids; change one instead of adding a near-duplicate.',
    inputSchema: z.strictObject({
      action: z.enum(['save', 'delete']),
      id: z
        .string()
        .max(100)
        .optional()
        .describe(
          'The note to change or delete. Leave out to save a new note.',
        ),
      repository: z
        .string()
        .max(200)
        .nullable()
        .default(null)
        .describe(
          '"owner/name" for a note about a repository; null for a note about the user.',
        ),
      content: z.string().max(500).optional().describe('The note, for save.'),
    }),
    execute: async ({ action, id, repository, content }) => {
      if (!env.memory) {
        return toolFailure(
          'MEMORY_UNAVAILABLE',
          'Memory is not available here.',
        );
      }
      try {
        if (action === 'delete') {
          if (!id) {
            return toolFailure('MISSING_ID', 'delete needs the id of a note.');
          }
          return (await env.memory.delete(id))
            ? { status: 'deleted' as const, id }
            : toolFailure('NOT_FOUND', `No note ${id}.`);
        }
        if (!content?.trim()) {
          return toolFailure('MISSING_CONTENT', 'save needs content.');
        }
        const note = await env.memory.save({
          id,
          repository,
          content: content.trim(),
        });
        return { status: 'saved' as const, id: note.id };
      } catch (error) {
        return toolFailure('MEMORY_FAILED', error);
      }
    },
  });
