import { getSessionCookie } from "better-auth/cookies";
import { NextResponse, type NextRequest } from "next/server";

export function proxy(request: NextRequest) {
  const host = request.headers.get("host")?.toLowerCase();
  const domain = process.env.PREVIEW_ORIGIN && new URL(process.env.PREVIEW_ORIGIN).host;
  if (domain && host?.endsWith("." + domain)) {
    const headers = new Headers(request.headers);
    headers.set("x-origin-path", request.nextUrl.pathname + request.nextUrl.search);
    return NextResponse.next({ request: { headers } });
  }
  if (request.headers.has("x-origin-path")) {
    return new NextResponse(null, { status: 404 });
  }
  if (!/^\/api\/(?!auth(?:\/|$)|github\/installed(?:\/|$))/.test(request.nextUrl.pathname)) {
    return NextResponse.next();
  }
  // This is only a fast rejection. Handlers still validate the session and ownership.
  if (!getSessionCookie(request)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  return NextResponse.next();
}

export const config = {
  matcher: "/:path*",
};
