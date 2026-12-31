import 'server-only';

import { generate } from '@/ai/loop';
import prisma from '@/lib/prisma';

export const UNTITLED_SESSION = 'New session';

/** The title alone: the last line of the reply, without quotes, markdown or trailing punctuation. */
function clean(reply: string) {
  const title = reply.trim().split('\n').at(-1) ?? '';
  return title
    .replace(/^["'`#*\s]+|["'`.*\s]+$/g, '')
    .replace(/\s+/g, ' ')
    .slice(0, 80);
}

/**
 * Names a session from its first message, the way a person would label the task ("Fix checkout
 * flake", "Greeting"). Runs once, in the background, and only while the session is still untitled.
 */
export async function titleSessionFromMessage(
  projectId: string,
  message: string,
) {
  const text = message.trim().slice(0, 2_000);
  if (!text) {
    return;
  }
  try {
    const { text: raw } = await generate({
      purpose: 'title',
      instructions:
        'Name this task for a list of work sessions. Reply with only the title: 1 to 5 words, sentence case, no quotes or trailing punctuation. A greeting or small talk is titled "Greeting".',
      prompt: text,
      maxOutputTokens: 400,
      signal: AbortSignal.timeout(20_000),
    });
    const title = clean(raw);
    if (!title) {
      return;
    }
    await prisma.project.updateMany({
      where: { id: projectId, title: UNTITLED_SESSION },
      data: { title, updatedAt: new Date() },
    });
  } catch (error) {
    console.warn(
      '[session-title] Could not title session',
      projectId,
      error instanceof Error ? error.message : error,
    );
  }
}
