import { auth } from '@/lib/auth';
import { installUrl, listInstallations } from '@/lib/github/app.server';

/**
 * Where connecting GitHub ends: better-auth returns here after linking the GitHub account, and GitHub
 * after the app is installed or changed (the app's Setup URL). Reads the installations again; with
 * none yet, goes on to install the app, else back to the app. A browser lands here, so every outcome
 * is a redirect.
 */
export async function GET(request: Request) {
  const to = (path: string) =>
    Response.redirect(new URL(path, request.url), 303);
  const session = await auth.api.getSession({ headers: request.headers });
  // Installed from GitHub without being signed in here: the next sign-in finds the installation.
  if (!session) {
    return to('/login');
  }
  const installations = await listInstallations(session.user.id).catch(
    () => null,
  );
  if (!installations) {
    return to('/settings/github');
  }
  // GitHub sends `setup_action` on its way back from installing: don't send people round again
  // (an organization's owner may still have to approve it).
  if (
    !installations.length &&
    !new URL(request.url).searchParams.has('setup_action')
  ) {
    const url = await installUrl().catch(() => null);
    return to(url ?? '/settings/github');
  }
  return to('/');
}
