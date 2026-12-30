import { createHmac, timingSafeEqual } from "node:crypto";
import { z } from "zod";
import { schedulePulls } from "@/lib/github/session-pulls.server";
import { HttpError, parseJson, route } from "@/lib/http.server";

const sha = z.string().regex(/^[a-f0-9]{40}$/i);
const number = z.number().int().positive();
const delivery = z.object({
  repository: z.object({ full_name: z.string().regex(/^[\w.-]+\/[\w.-]+$/) }),
  pull_request: z.object({ number }).optional(),
  check_run: z.object({ head_sha: sha }).optional(),
  check_suite: z.object({ head_sha: sha }).optional(),
  sha: sha.optional(),
  ref: z.string().optional(),
});
const events = new Set(["pull_request", "pull_request_review", "check_run", "check_suite", "status", "push"]);

// GitHub authenticates this callback with the exact request bytes, independently of browser cookies.
export const POST = route(async (request) => {
  const secret = process.env.GITHUB_WEBHOOK_SECRET;
  if (!secret) {
    throw new HttpError(503, "Webhook is not configured.");
  }

  const signature = request.headers.get("x-hub-signature-256");
  if (!signature || !/^sha256=[a-f0-9]{64}$/.test(signature)) {
    throw new HttpError(401, "Invalid signature.");
  }

  const limit = 25 * 1024 * 1024;

  if (Number(request.headers.get("content-length")) > limit) {
    throw new HttpError(413, "Delivery too large.");
  }
  const mac = createHmac("sha256", secret);
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request.body ?? []) {
    size += chunk.byteLength;
    if (size > limit) {
      throw new HttpError(413, "Delivery too large.");
    }
    mac.update(chunk);
    chunks.push(Buffer.from(chunk));
  }

  if (!timingSafeEqual(mac.digest(), Buffer.from(signature.slice(7), "hex"))) {
    throw new HttpError(401, "Invalid signature.");
  }

  const event = request.headers.get("x-github-event") ?? "";
  if (events.has(event)) {
    const payload = await parseJson(
      new Request(request.url, { method: "POST", body: Buffer.concat(chunks) }),
      delivery,
    );
    const repo = payload.repository.full_name;
    // Event order is not guaranteed. Only queue a fresh read, never write payload state directly.
    const headSha = payload.check_run?.head_sha ?? payload.check_suite?.head_sha ?? payload.sha;
    if (payload.pull_request) {
      await schedulePulls(repo, { number: payload.pull_request.number });
    } else if (headSha) {
      await schedulePulls(repo, { headSha });
    } else if (event === "push" && payload.ref?.startsWith("refs/heads/")) {
      const base = payload.ref.slice("refs/heads/".length);
      await schedulePulls(repo, { state: { in: ["OPEN", "DRAFT"] }, base });
    }
  }
  return new Response(null, { status: 204 });
});
