import 'server-only';

import type { PullRequestRequest, PullRequestResult } from '@/ai/environment';
import { BRAND } from '@/lib/brand';
import type { PublishIntent, PublishProgress } from '@/generated/prisma/enums';
import {
  existingSessionPull,
  publishPullRequest,
  requirePushAccess,
} from '@/lib/github/repositories.server';
import { HttpError } from '@/lib/http.server';
import prisma from '@/lib/prisma';
import { liveRun } from '@/lib/project-chat/runs.server';
import { exec } from './container';
import { publishBranch, remoteBranchHead, repositoryUrl } from './git.server';
import type { SessionMachine } from './machine.server';
import { withSessionLink } from './pr-body';

export interface PublishGrant {
  runId: string;
  messageId: string;
  intent: PublishIntent;
}

export async function publishSessionPull(
  projectId: string,
  machine: SessionMachine,
  grant: PublishGrant,
  request: PullRequestRequest,
): Promise<PullRequestResult> {
  const { repository, branch, repoPath, signal } = request;
  const { messageId, runId, intent } = grant;
  repositoryUrl(repository);
  const selected = await prisma.project.findUniqueOrThrow({
    where: { id: projectId },
    select: { repository: true, branch: true, userId: true },
  });
  if (selected.repository?.toLowerCase() !== repository.toLowerCase()) {
    throw new Error(
      'Publish only to the repository selected for this session.',
    );
  }
  const { token, defaultBranch } = await requirePushAccess(
    selected.userId,
    repository,
  );
  if (
    branch === defaultBranch ||
    branch === selected.branch ||
    !branch.startsWith(BRAND.branchPrefix + '/')
  ) {
    throw new Error(
      'Create a separate agent/<topic> branch before publishing.',
    );
  }
  const [local, saved] = await Promise.all([
    exec(machine, 'git rev-parse --verify HEAD', { cwd: repoPath, signal }),
    prisma.pullPublication.findUnique({ where: { messageId } }),
  ]);
  const head = local.stdout.trim();
  if (local.exitCode || !/^[a-f0-9]{40}$/.test(head)) {
    throw new Error('Cannot verify the committed HEAD.');
  }
  if (
    saved &&
    (saved.projectId !== projectId ||
      saved.repository !== repository ||
      saved.branch !== branch ||
      saved.head !== head ||
      (request.base && request.base !== saved.base))
  ) {
    throw new Error(
      'Publication conflict. The original branch, base or commit changed. Ask for a new request.',
    );
  }

  const inspect = async () => {
    const [remote, pull] = await Promise.all([
      remoteBranchHead(repository, branch, token, signal),
      existingSessionPull(token, repository, branch, projectId),
    ]);
    if (pull && pull.head !== remote) {
      throw new Error(
        'Remote branch and PR disagree. Check GitHub before retrying.',
      );
    }
    return { remote, pull };
  };
  const { remote, pull } = await inspect().catch((error: unknown) => {
    throw new Error(
      `Publication state unknown for ${repository}:${branch}. Check GitHub before retrying. ${error instanceof Error ? error.message : ''}`,
    );
  });
  const base = saved?.base ?? request.base ?? pull?.base ?? defaultBranch;
  if (
    branch === base ||
    (pull && pull.base !== base) ||
    (saved?.number && saved.number !== pull?.number)
  ) {
    throw new Error(
      'Publication conflict. Check the PR number and base on GitHub.',
    );
  }
  if (!saved && remote && !pull) {
    // A fresh user instruction can finish this session's confirmed branch-only push.
    const previous = await prisma.pullPublication.findFirst({
      where: { projectId, repository, branch },
      orderBy: { updatedAt: 'desc' },
    });
    if (previous?.progress === 'SUBMITTING') {
      throw new Error(
        'PR outcome unknown. Check GitHub before making another request.',
      );
    }
    if (
      !previous ||
      !['PUSHING', 'PUSHED'].includes(previous.progress) ||
      previous.base !== base ||
      previous.head !== head ||
      remote !== head
    ) {
      throw new Error(
        'Publication conflict. This branch has no matching session push. Check GitHub before retrying.',
      );
    }
  }
  const attempt =
    saved ??
    (await prisma.pullPublication.create({
      data: {
        messageId,
        projectId,
        repository,
        branch,
        base,
        head,
        previousHead: pull ? remote : null,
        title: request.title,
        body: withSessionLink(request.body, projectId),
        draft: intent === 'DRAFT' || request.draft,
        number: pull?.number,
      },
    }));
  const status = attempt.previousHead && attempt.number ? 'updated' : 'opened';
  const confirm = async (
    pr: Omit<PullRequestResult, 'status'>,
  ): Promise<PullRequestResult> => {
    await prisma.pullPublication.update({
      where: { messageId },
      data: { progress: 'PUBLISHED', number: pr.number },
    });
    return { status, number: pr.number, url: pr.url, state: pr.state };
  };
  if (
    pull &&
    remote === head &&
    (attempt.progress === 'PUBLISHED' ||
      !attempt.number ||
      (pull.title === attempt.title && pull.body === attempt.body))
  ) {
    return confirm(pull);
  }

  if (
    remote !== head &&
    (attempt.progress !== 'PREPARED' || remote !== attempt.previousHead)
  ) {
    throw new Error(
      `Publication conflict. ${branch} no longer points at the expected commit. No changes pushed.`,
    );
  }
  if (attempt.progress === 'SUBMITTING' || attempt.progress === 'PUBLISHED') {
    throw new Error(
      `PR outcome unknown for ${branch}. Check GitHub before making another request.`,
    );
  }
  const transition = async (from: PublishProgress, to: PublishProgress) => {
    const changed = await prisma.pullPublication.updateMany({
      where: { messageId, progress: from },
      data: { progress: to },
    });
    if (!changed.count) {
      throw new Error(
        'Another worker advanced this publication. Check GitHub before retrying.',
      );
    }
  };
  const authorize = async () => {
    const active = await prisma.chatRun.findFirst({
      where: {
        id: runId,
        targetMessageId: messageId,
        publishIntent: intent,
        stopRequestedAt: null,
        ...liveRun(),
        thread: { projectId, kind: 'MAIN' },
      },
      select: { id: true },
    });
    signal.throwIfAborted();
    if (!active) {
      throw new Error(
        'Publishing permission was revoked. Ask for a new explicit request.',
      );
    }
  };
  const beginWrite = async (from: PublishProgress, to: PublishProgress) => {
    await transition(from, to);
    try {
      await authorize();
    } catch (error) {
      await transition(to, from);
      throw error;
    }
  };
  if (remote !== head) {
    let pushing = false;
    try {
      await publishBranch(
        machine,
        repository,
        repoPath,
        branch,
        base,
        token,
        signal,
        attempt,
        async () => {
          await beginWrite('PREPARED', 'PUSHING');
          pushing = true;
        },
      );
    } catch (error) {
      if (!pushing) {
        throw error;
      }
      throw new Error(
        `Push outcome unknown. Check ${branch} against ${head} before retrying.`,
      );
    }
    await transition('PUSHING', 'PUSHED');
  } else if (attempt.progress !== 'PUSHED') {
    await transition(attempt.progress, 'PUSHED');
  }

  let submitted = false;
  try {
    const result = await publishPullRequest(
      repository,
      {
        title: attempt.title,
        body: attempt.body,
        ...(attempt.number
          ? { number: attempt.number }
          : { head: branch, base, draft: attempt.draft }),
      },
      async () => {
        if (
          (await remoteBranchHead(repository, branch, token, signal)) !== head
        ) {
          throw new Error(
            'Publication conflict. The branch moved before submitting the PR.',
          );
        }
        await beginWrite('PUSHED', 'SUBMITTING');
        submitted = true;
      },
      signal,
    );
    return await confirm(result);
  } catch (error) {
    if (
      !submitted ||
      (error instanceof HttpError &&
        [401, 403, 404, 409, 422].includes(error.status))
    ) {
      if (submitted) {
        await transition('SUBMITTING', 'PUSHED');
      }
      throw new Error(
        `Branch ${branch} pushed at ${head}. No PR was created or updated by this call. ${error instanceof Error ? error.message : ''}`,
      );
    }
    const current = await inspect().catch(() => null);
    const match = current?.pull;
    if (
      match &&
      current.remote === head &&
      match.base === base &&
      (!attempt.number ||
        (match.number === attempt.number &&
          match.title === attempt.title &&
          match.body === attempt.body))
    ) {
      return confirm(match);
    }
    throw new Error(
      `Branch ${branch} pushed at ${head}. PR outcome unknown. Check GitHub before retrying.`,
    );
  }
}
