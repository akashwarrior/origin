import 'server-only';

import { z } from 'zod';

import { HttpError } from '@/lib/http.server';
import prisma from '@/lib/prisma';
import { MEMORY_NOTE_MAX, type MemoryNoteView } from './session-types';

/** Memory notes: saved by the agent when the user asks it to remember something, or added in Settings. */

const REPOSITORY = /^[\w.-]+\/[\w.-]+$/;

const select = {
  id: true,
  repository: true,
  content: true,
  updatedAt: true,
} as const;

function clean(content: string, repository: string | null) {
  const text = content.trim();
  if (!text) {
    throw new HttpError(400, 'A note needs some text');
  }
  if (text.length > MEMORY_NOTE_MAX) {
    throw new HttpError(400, `Keep a note under ${MEMORY_NOTE_MAX} characters`);
  }
  if (repository !== null && !REPOSITORY.test(repository)) {
    throw new HttpError(400, 'Use owner/name for the repository');
  }
  return text;
}

/** Notes about the user, and about any of these repositories, newest first (what the agent reads). */
export function notesFor(userId: string, repositories: string[]) {
  return prisma.memoryNote.findMany({
    where: {
      userId,
      OR: [{ repository: null }, { repository: { in: repositories } }],
    },
    select,
    orderBy: { updatedAt: 'desc' },
    take: 200,
  });
}

/** Every note, with the session it came from, for Settings. */
export async function listMemoryNotes(
  userId: string,
): Promise<MemoryNoteView[]> {
  const notes = await prisma.memoryNote.findMany({
    where: { userId },
    select: { ...select, sourceProject: { select: { id: true, title: true } } },
    orderBy: { updatedAt: 'desc' },
  });
  return notes.map(note => ({
    id: note.id,
    repository: note.repository,
    content: note.content,
    updatedAt: note.updatedAt.toISOString(),
    source: note.sourceProject,
  }));
}

export async function saveMemoryNote(
  userId: string,
  note: {
    id?: string;
    repository: string | null;
    content: string;
    sourceProjectId?: string;
  },
) {
  const content = clean(note.content, note.repository);
  if (!note.id) {
    return prisma.memoryNote.create({
      data: {
        userId,
        repository: note.repository,
        content,
        sourceProjectId: note.sourceProjectId,
      },
      select,
    });
  }
  const [updated] = await prisma.memoryNote.updateManyAndReturn({
    select,
    where: { id: note.id, userId },
    data: {
      repository: note.repository,
      content,
      ...(note.sourceProjectId && { sourceProjectId: note.sourceProjectId }),
    },
  });
  if (!updated) {
    throw new HttpError(404, `No note ${note.id}`);
  }
  return updated;
}

export async function deleteMemoryNote(userId: string, id: string) {
  const { count } = await prisma.memoryNote.deleteMany({
    where: { id, userId },
  });
  return count > 0;
}

/** A note as the memory routes take it. */
export const noteSchema = z.strictObject({
  repository: z.string().trim().max(200).nullable(),
  content: z.string().max(2_000),
});
