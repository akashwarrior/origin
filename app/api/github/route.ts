import { getGitHubAccount } from '@/lib/github/app.server';
import { privateJson, requireUserId, route } from '@/lib/http.server';

/** The signed-in person's GitHub account and the app's installations they can use. */
export const GET = route(async request => {
  const userId = await requireUserId(request);
  return privateJson({ account: await getGitHubAccount(userId) });
});
