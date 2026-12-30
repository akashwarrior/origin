import { Webhook } from "svix";
import { z } from "zod";
import { HttpError, parseJson, route } from "@/lib/http.server";
import prisma from "@/lib/prisma";
import { syncFields, syncSandbox } from "@/lib/sessions/sandbox-sync.server";
import { usesDaytona } from "@/lib/sessions/machine-runtime";

const delivery = z.object({
  event: z.enum(["sandbox.created", "sandbox.state.updated"]),
  id: z.string().min(1),
  organizationId: z.string().min(1),
});

export const POST = route(async (request) => {
  const secret = process.env.DAYTONA_WEBHOOK_SECRET;
  if (!usesDaytona || !secret) {
    throw new HttpError(503, "Daytona webhook is not configured.");
  }
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request.body ?? []) {
    size += chunk.byteLength;
    if (size > 64 * 1024) {
      throw new HttpError(413, "Delivery too large.");
    }
    chunks.push(Buffer.from(chunk));
  }
  const payload = Buffer.concat(chunks);
  try {
    new Webhook(secret).verify(payload, Object.fromEntries(request.headers));
  } catch {
    throw new HttpError(401, "Invalid Daytona signature.");
  }
  const { id, organizationId } = await parseJson(
    new Request(request.url, { method: "POST", body: payload }),
    delivery,
    "Invalid Daytona delivery.",
  );
  const owner = await prisma.daytonaSandbox.findUnique({
    where: { id, organizationId },
    select: { userId: true },
  });
  if (owner) {
    const project = await prisma.project.findUnique({
      where: { sandboxId: id, userId: owner.userId },
      select: syncFields,
    });
    if (project) {
      await syncSandbox(project);
    }
  }
  return new Response(null, { status: 204 });
});
