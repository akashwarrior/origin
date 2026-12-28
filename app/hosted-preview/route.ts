import { route } from "@/lib/http.server";
import { hostedPreview } from "@/lib/preview/hosted";
import { previewDependencies } from "@/lib/preview/service";
import { daytonaPreview } from "@/lib/sessions/daytona";
import { machineName } from "@/lib/sessions/machine-runtime";

export const maxDuration = 300;
let serve: ReturnType<typeof hostedPreview>;

// The wildcard host uses its own session-bound grant. Never serve sandbox HTML on the app host.
export const GET = route(async (request) => {
  if (!process.env.PREVIEW_ORIGIN || !request.headers.has("x-origin-path"))
    return new Response(null, { status: 404 });
  serve ??= hostedPreview({
    ...previewDependencies(),
    endpoint: ({ projectId, port }, sandboxId) => daytonaPreview(machineName(projectId), port, sandboxId),
  });
  return serve(request);
});

export const POST = GET;
export const PUT = GET;
export const PATCH = GET;
export const DELETE = GET;
export const HEAD = GET;
export const OPTIONS = GET;
