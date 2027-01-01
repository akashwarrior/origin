import { getSessionCookie } from 'better-auth/cookies';
import { NextResponse, type NextRequest } from 'next/server';
import { BRAND } from '@/lib/brand';

const previewOrigin = process.env.PREVIEW_ORIGIN;
const previewDomain = previewOrigin ? new URL(previewOrigin).host : null;
const publicApiRoutes = new Set([
  '/api/auth',
  '/api/github/installed',
  '/api/webhooks/github',
  '/api/webhooks/daytona',
]);

function isProtectedApiRoute(pathname: string) {
  return (
    pathname.startsWith('/api/') &&
    !pathname.startsWith('/api/auth/') &&
    !publicApiRoutes.has(pathname)
  );
}

export function proxy(request: NextRequest) {
  const { pathname, search } = request.nextUrl;
  const host = request.headers.get('host')?.toLowerCase();

  // Preview apps can have their own /api routes. The preview handler checks access.
  if (previewDomain && host?.endsWith(`.${previewDomain}`)) {
    const headers = new Headers(request.headers);
    headers.set('x-origin-path', pathname + search);
    return NextResponse.next({ request: { headers } });
  }

  if (request.headers.has('x-origin-path')) {
    return new NextResponse(null, { status: 404 });
  }

  if (
    isProtectedApiRoute(pathname) &&
    !getSessionCookie(request, { cookiePrefix: BRAND.slug })
  ) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  return NextResponse.next();
}

export const config = {
  matcher: '/:path*',
};
