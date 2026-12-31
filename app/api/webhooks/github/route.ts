import { createHmac, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import { isRepositoryName } from '@/lib/github/repository-name';
import prisma from '@/lib/prisma';
import { lastPublishedPull, type ChatPart } from '@/lib/project-chat/activity';
import { latestRunOrder } from '@/lib/project-chat/runs.server';
import { linkedSession } from '@/lib/sessions/pr-body';
import { HttpError, parseJson, route } from '@/lib/http.server';

const delivery = z.object({
  action: z.string(),
  repository: z.object({ full_name: z.string().refine(isRepositoryName) }),
  pull_request: z.object({
    number: z.number().int().positive(),
    body: z.string().nullable(),
    merged: z.boolean().optional(),
  }),
});

async function markMerged({
  action,
  repository,
  pull_request: pull,
}: z.infer<typeof delivery>) {
  if (action !== 'closed' || !pull.merged) {
    return;
  }
  const id = linkedSession(pull.body);
  if (!id) {
    return;
  }
  await prisma.$transaction(async tx => {
    // A new turn cannot take over the sidebar between checking its PR and saving the change.
    const [open] = await tx.$queryRaw<{ id: string }[]>`
      SELECT id FROM "Project" WHERE id = ${id} AND status = 'PR_OPEN' FOR UPDATE
    `;
    if (!open) {
      return;
    }
    const run = await tx.chatRun.findFirst({
      where: { thread: { projectId: id, kind: 'MAIN' } },
      orderBy: latestRunOrder,
      select: { id: true, responseMessage: { select: { parts: true } } },
    });
    if (!run?.responseMessage) {
      return;
    }
    const published = lastPublishedPull(
      run.responseMessage.parts as ChatPart[],
      run.id,
    );
    if (
      published?.number !== pull.number ||
      `${published.owner}/${published.repo}`.toLowerCase() !==
        repository.full_name.toLowerCase()
    ) {
      return;
    }
    await tx.project.update({ where: { id }, data: { status: 'PR_MERGED' } });
  });
}

// GitHub authenticates this callback with the exact request bytes, independently of browser cookies.
export const POST = route(async request => {
  const secret = process.env.GITHUB_WEBHOOK_SECRET;
  if (!secret) {
    throw new HttpError(503, 'Webhook is not configured.');
  }

  const signature = request.headers.get('x-hub-signature-256');
  if (!signature || !/^sha256=[a-f0-9]{64}$/.test(signature)) {
    throw new HttpError(401, 'Invalid signature.');
  }

  const limit = 25 * 1024 * 1024;

  if (Number(request.headers.get('content-length')) > limit) {
    throw new HttpError(413, 'Delivery too large.');
  }
  const mac = createHmac('sha256', secret);
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request.body ?? []) {
    size += chunk.byteLength;
    if (size > limit) {
      throw new HttpError(413, 'Delivery too large.');
    }
    mac.update(chunk);
    chunks.push(Buffer.from(chunk));
  }

  if (!timingSafeEqual(mac.digest(), Buffer.from(signature.slice(7), 'hex'))) {
    throw new HttpError(401, 'Invalid signature.');
  }

  const event = request.headers.get('x-github-event') ?? '';
  if (event === 'pull_request') {
    const payload = await parseJson(
      new Request(request.url, { method: 'POST', body: Buffer.concat(chunks) }),
      delivery,
    );
    await markMerged(payload);
  }
  return new Response(null, { status: 204 });
});
