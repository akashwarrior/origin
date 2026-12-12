import { getPullRequestActivity, parsePullRefParams } from "@/lib/github/pull-request-review.server";
import { requireUserId, route } from "@/lib/http.server";

type Params = { params: Promise<{ owner: string; repo: string; number: string }> };

export const GET = route(async (request, { params }: Params) => {
  const userId = await requireUserId(request);
  const ref = parsePullRefParams(await params);
  return Response.json(await getPullRequestActivity(userId, ref), {
    headers: { "Cache-Control": "private, no-store" },
  });
});
