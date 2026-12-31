import {
  listMemoryNotes,
  saveMemoryNote,
  noteSchema,
} from '@/lib/sessions/memory.server';
import { parseJson, requireUserId, route } from '@/lib/http.server';

export const GET = route(async request => {
  const userId = await requireUserId(request);
  return Response.json({ notes: await listMemoryNotes(userId) });
});

export const POST = route(async request => {
  const userId = await requireUserId(request);
  const note = await parseJson(request, noteSchema, 'Invalid note');
  return Response.json(
    { note: await saveMemoryNote(userId, note) },
    { status: 201 },
  );
});
