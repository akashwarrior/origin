import { z } from "zod";
import { parseJson, route } from "@/lib/http.server";
import prisma from "@/lib/prisma";
import { requireProject } from "@/lib/projects/access.server";

const receipt = z.strictObject({
  runId: z.string().max(128).nullable(),
  pulls: z.array(z.strictObject({ id: z.string().max(128), version: z.iso.datetime() })).max(100),
});

/** A background tab acknowledging an older snapshot cannot clear a newer result. */
export const POST = route(async (request, { params }: RouteContext<"/api/projects/[id]/read">) => {
  const { id: projectId } = await requireProject(request, (await params).id);
  const { runId, pulls } = await parseJson(request, receipt);
  if (runId) {
    await prisma.chatRun.updateMany({
      where: {
        id: runId,
        thread: { projectId, kind: "MAIN" },
        seen: false,
        status: { in: ["COMMITTED", "FAILED"] },
      },
      data: { seen: true },
    });
  }
  if (pulls.length) {
    await prisma.sessionPullRequest.updateMany({
      where: {
        projectId,
        unread: true,
        OR: pulls.map(({ id, version }) => ({ id, updatedAt: new Date(version) })),
      },
      data: { unread: false },
    });
  }
  return new Response(null, { status: 204 });
});
