import { HttpError, route } from '@/lib/http.server';
import { retryWorkspaceCleanup } from '@/lib/project-chat/workspace-owner.server';
import { expireProjectUploads } from '@/lib/projects/uploads.server';

export const maxDuration = 300;
export const GET = route(async request => {
  const secret = process.env.CRON_SECRET;
  if (!secret || request.headers.get('authorization') !== `Bearer ${secret}`) {
    throw new HttpError(401, 'Unauthorized');
  }
  await Promise.all([expireProjectUploads(), retryWorkspaceCleanup()]);
  return new Response(null, {
    status: 204,
    headers: { 'cache-control': 'no-store' },
  });
});
