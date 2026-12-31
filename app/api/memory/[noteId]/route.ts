import {
  HttpError,
  parseJson,
  privateJson,
  requireUserId,
  route,
} from '@/lib/http.server';
import {
  deleteMemoryNote,
  saveMemoryNote,
  noteSchema,
} from '@/lib/sessions/memory.server';

export const PATCH = route(
  async (request, { params }: RouteContext<'/api/memory/[noteId]'>) => {
    const userId = await requireUserId(request);
    const { noteId } = await params;
    const note = await parseJson(request, noteSchema, 'Invalid note');
    return privateJson({
      note: await saveMemoryNote(userId, { id: noteId, ...note }),
    });
  },
);

export const DELETE = route(
  async (request, { params }: RouteContext<'/api/memory/[noteId]'>) => {
    const userId = await requireUserId(request);
    const { noteId } = await params;
    if (!(await deleteMemoryNote(userId, noteId))) {
      throw new HttpError(404, 'Note not found');
    }
    return new Response(null, { status: 204 });
  },
);
