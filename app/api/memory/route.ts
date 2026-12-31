import {
  parseJson,
  privateJson,
  requireUserId,
  route,
} from '@/lib/http.server';
import {
  listMemoryNotes,
  saveMemoryNote,
  noteSchema,
} from '@/lib/sessions/memory.server';

export const GET = route(async request => {
  const userId = await requireUserId(request);
  return privateJson({ notes: await listMemoryNotes(userId) });
});

export const POST = route(async request => {
  const userId = await requireUserId(request);
  const note = await parseJson(request, noteSchema, 'Invalid note');
  return privateJson({ note: await saveMemoryNote(userId, note) }, 201);
});
