// Keep Prisma, Docker and the preview listener out of the Edge runtime.
export async function register() {
  if (process.env.NEXT_RUNTIME === "nodejs" && process.env.DATABASE_URL && process.env.VERCEL !== "1") {
    const { startServerTasks } = await import("./lib/startup.server");
    startServerTasks();
  }
}
