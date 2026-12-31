import { auth } from '@/lib/auth';
import { installUrl, listInstallations } from '@/lib/github/app.server';
import { route } from '@/lib/http.server';

export const GET = route(async request => {
  const redirect = (path: string) =>
    Response.redirect(new URL(path, request.url), 303);
  const session = await auth.api.getSession({ headers: request.headers });
  if (!session) {
    return redirect('/login');
  }
  // GitHub returns here after installation, even when approval is pending.
  if (request.nextUrl.searchParams.has('setup_action')) {
    return redirect('/');
  }
  try {
    const installations = await listInstallations(session.user.id);
    return redirect(installations.length ? '/' : await installUrl());
  } catch {
    return redirect('/settings/github');
  }
});
