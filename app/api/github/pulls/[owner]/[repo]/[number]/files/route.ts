import { z } from "zod";

import { MAX_GITHUB_FILE_PAGES } from "@/lib/github/pull-request-review";
import {
  getPullRequestFileContent,
  getPullRequestFiles,
  parsePullRefParams,
} from "@/lib/github/pull-request-review.server";
import { parseSearchParams, requireUserId, route } from "@/lib/http.server";

type Params = { params: Promise<{ owner: string; repo: string; number: string }> };

const querySchema = z.object({
  path: z.string().min(1).max(4_096).optional(),
  sha: z.string().regex(/^[0-9a-f]{7,40}$/i).optional(),
  page: z.coerce.number().int().min(1).max(MAX_GITHUB_FILE_PAGES).default(1),
});

export const GET = route(async (request, { params }: Params) => {
  const userId = await requireUserId(request);
  const ref = parsePullRefParams(await params);
  const query = parseSearchParams(request, querySchema, "Invalid file query");
  if (query.path && query.sha) {
    const content = await getPullRequestFileContent(userId, ref, query.path, query.sha);
    return Response.json(
      { content },
      { headers: { "Cache-Control": "private, max-age=3600, immutable" } },
    );
  }
  return Response.json(await getPullRequestFiles(userId, ref, query.page), {
    headers: { "Cache-Control": "private, no-store" },
  });
});
