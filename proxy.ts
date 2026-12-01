import { getSessionCookie } from "better-auth/cookies";
import { NextResponse, type NextRequest } from "next/server";

export function proxy(request: NextRequest) {
  // This is only a fast rejection. Handlers still validate the session and ownership.
  if (!getSessionCookie(request)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  return NextResponse.next();
}

export const config = {
  matcher: ["/api/((?!auth(?:/|$)|github/installed(?:/|$)).*)"],
};
