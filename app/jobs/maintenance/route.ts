import { route, HttpError } from "@/lib/http.server";
import { maintain } from "@/lib/startup.server";

export const maxDuration = 300;
export const GET = route(async (request) => {
  const secret = process.env.CRON_SECRET;
  if (!secret || request.headers.get("authorization") !== `Bearer ${secret}`) {
    throw new HttpError(401, "Unauthorized");
  }
  await maintain();
  return new Response(null, { status: 204, headers: { "cache-control": "no-store" } });
});
