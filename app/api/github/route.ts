import { requireUserId, route } from "@/lib/http.server";
import { getGitHubAccount } from "@/lib/github/app.server";

/** The signed-in person's GitHub account and the app's installations they can use. */
export const GET = route(async (request) => {
  const userId = await requireUserId(request);
  return Response.json(
    { account: await getGitHubAccount(userId) },
    { headers: { "Cache-Control": "private, no-store" } },
  );
});
