import 'server-only';

import { z } from 'zod';

import { isRepositoryName } from '@/lib/github/repository-name';
import { HttpError } from '@/lib/http.server';
import prisma from '@/lib/prisma';
import { MEMORY_NOTE_MAX, type MemoryNoteView } from './session-types';

const select = {
  id: true,
  repository: true,
  content: true,
  updatedAt: true,
} as const;

export const noteSchema = z.strictObject({
  repository: z
    .string()
    .trim()
    .max(200)
    .refine(isRepositoryName, 'Use owner/name for the repository')
    .nullable(),
  content: z
    .string()
    .trim()
    .min(1, 'A note needs some text')
    .max(MEMORY_NOTE_MAX, `Keep a note under ${MEMORY_NOTE_MAX} characters`),
});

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
  {
    id,
    sourceProjectId,
    ...note
  }: z.infer<typeof noteSchema> & { id?: string; sourceProjectId?: string },
) {
  const parsed = noteSchema.safeParse(note);
  if (!parsed.success) {
    throw new HttpError(400, parsed.error.issues[0].message);
  }
  const data = { ...parsed.data, sourceProjectId };
  if (!id) {
    return prisma.memoryNote.create({
      data: { userId, ...data },
      select,
    });
  }
  const [updated] = await prisma.memoryNote.updateManyAndReturn({
    select,
    where: { id, userId },
    data,
  });
  if (!updated) {
    throw new HttpError(404, `No note ${id}`);
  }
  return updated;
}

export async function deleteMemoryNote(userId: string, id: string) {
  const { count } = await prisma.memoryNote.deleteMany({
    where: { id, userId },
  });
  return count > 0;
}
