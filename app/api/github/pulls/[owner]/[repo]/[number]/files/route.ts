import { z } from "zod";

import { MAX_GITHUB_FILE_PAGES } from "@/lib/github/pull-request-review";
import {
  getPullRequestFileContent,
  getPullRequestFiles,
  parsePullRefParams,
} from "@/lib/github/pull-request-review.server";
import { parseSearchParams, requireUserId, route } from "@/lib/http.server";

const sha = z.string().regex(/^[0-9a-f]{40}$/i);
const querySchema = z.union([
  z.strictObject({ path: z.string().min(1).max(4_096), sha }),
  z.strictObject({
    base: sha,
    head: sha,
    page: z.coerce.number().int().min(1).max(MAX_GITHUB_FILE_PAGES),
  }),
]);

export const GET = route(
  async (request, { params }: RouteContext<"/api/github/pulls/[owner]/[repo]/[number]/files">) => {
    const userId = await requireUserId(request);
    const ref = parsePullRefParams(await params);
    const query = parseSearchParams(request, querySchema, "Invalid file query");
    if ("path" in query) {
      const content = await getPullRequestFileContent(userId, ref, query.path, query.sha);
      return Response.json({ content }, { headers: { "Cache-Control": "private, max-age=3600, immutable" } });
    }
    return Response.json(await getPullRequestFiles(userId, ref, query, query.page), {
      headers: { "Cache-Control": "private, no-store" },
    });
  },
);
