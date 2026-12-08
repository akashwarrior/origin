import { monthlyUsage } from "@/lib/sessions/usage.server";
import { requireUserId, route } from "@/lib/http.server";

export const GET = route(async (request) => {
  const userId = await requireUserId(request);
  return Response.json({ usage: await monthlyUsage(userId) });
});
