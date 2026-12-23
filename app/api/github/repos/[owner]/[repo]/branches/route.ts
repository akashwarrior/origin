import { HttpError, requireUserId, route } from "@/lib/http.server";
import { listBranches } from "@/lib/github/repositories.server";

const SEGMENT = /^[A-Za-z0-9._-]+$/;

/** A repository's branches, its default branch first, for choosing where a session starts. */
export const GET = route(
  async (request, { params }: RouteContext<"/api/github/repos/[owner]/[repo]/branches">) => {
    const userId = await requireUserId(request);
    const { owner, repo } = await params;
    if (!SEGMENT.test(owner) || !SEGMENT.test(repo)) throw new HttpError(400, "Invalid repository");
    return Response.json(
      { branches: await listBranches(userId, `${owner}/${repo}`) },
      { headers: { "Cache-Control": "private, no-store" } },
    );
  },
);
