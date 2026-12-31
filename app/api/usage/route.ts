import { privateJson, requireUserId, route } from '@/lib/http.server';
import { monthlyUsage } from '@/lib/sessions/usage.server';

export const GET = route(async request => {
  const userId = await requireUserId(request);
  return privateJson({ usage: await monthlyUsage(userId) });
});
