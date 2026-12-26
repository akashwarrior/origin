import { z } from "zod";

import { VIEWED_PATH_LIMIT } from "@/lib/github/pull-request-review";
import { parsePullRefParams, setFilesViewed } from "@/lib/github/pull-request-review.server";
import { parseJson, requireUserId, route } from "@/lib/http.server";

const viewedSchema = z.strictObject({
  paths: z.array(z.string().min(1).max(4_096)).min(1).max(VIEWED_PATH_LIMIT),
  viewed: z.boolean(),
});

export const PATCH = route(
  async (request, { params }: RouteContext<"/api/github/pulls/[owner]/[repo]/[number]/viewed">) => {
    const userId = await requireUserId(request);
    const ref = parsePullRefParams(await params);
    const { paths, viewed } = await parseJson(request, viewedSchema, "Invalid viewed update");
    await setFilesViewed(userId, ref, paths, viewed);
    return new Response(null, { status: 204 });
  },
);
