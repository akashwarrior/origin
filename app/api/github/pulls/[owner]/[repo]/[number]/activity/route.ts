import { getPullRequestActivity, parsePullRefParams } from "@/lib/github/pull-request-review.server";
import { requireUserId, route } from "@/lib/http.server";

export const GET = route(
  async (request, { params }: RouteContext<"/api/github/pulls/[owner]/[repo]/[number]/activity">) => {
    const userId = await requireUserId(request);
    const ref = parsePullRefParams(await params);
    return Response.json(await getPullRequestActivity(userId, ref), {
      headers: { "Cache-Control": "private, no-store" },
    });
  },
);
