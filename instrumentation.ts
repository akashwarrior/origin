/** Reclaim abandoned work on the long-lived Node server, even when nobody opens the session. */
export async function register() {
  if (process.env.NEXT_RUNTIME === "nodejs") {
    if (!process.env.DATABASE_URL) return;
    // Local development runs the same isolated listener as the standalone production proxy.
    if (process.env.NODE_ENV === "development" && (await import("./lib/preview/target")).localPreview()) {
      const dev = globalThis as typeof globalThis & { previewProxy?: import("node:http").Server };
      if (!dev.previewProxy) {
        const { startPreviewService } = await import("./lib/preview/service");
        dev.previewProxy = startPreviewService();
        dev.previewProxy.on("error", (error) => console.error("Preview proxy unavailable", error));
      }
    }
    const [
      { default: prisma },
      { expireProjectUploads },
      { retryWorkspaceCleanup },
      { recoverInterruptedRuns, liveRun },
      { recoverSubagents },
      { syncDuePulls },
    ] = await Promise.all([
      import("./lib/prisma"),
      import("./lib/projects/uploads.server"),
      import("./lib/project-chat/workspace-owner.server"),
      import("./lib/project-chat/runs.server"),
      import("./lib/project-chat/subagents.server"),
      import("./lib/github/session-pulls.server"),
    ]);

    // Keep both callbacks block-scoped so Turbopack drops their Node imports from the Edge bundle.
    const recoverSessions = async () => {
      const stale = new Date(Date.now() - 90_000);
      const projects = await prisma.project.findMany({
        where: {
          threads: {
            some: {
              OR: [
                { status: "QUEUED" },
                { status: "RUNNING", updatedAt: { lt: stale }, runs: { none: liveRun() } },
                { runs: { some: { status: "RUNNING", leaseExpiresAt: { lte: new Date() } } } },
                { report: { not: null }, reportDeliveredAt: null, updatedAt: { lt: stale } },
              ],
            },
          },
        },
        select: { id: true },
      });
      for (const { id } of projects) {
        await recoverInterruptedRuns(id);
        await recoverSubagents(id);
      }
    };

    const recoverOnce = async () => {
      const tasks = [expireProjectUploads(), recoverSessions()];
      if (process.env.REDIS_URL) tasks.push(retryWorkspaceCleanup());
      for (const result of await Promise.allSettled(tasks)) {
        if (result.status === "rejected") console.error("Session startup recovery failed", result.reason);
      }
    };
    const sync = async () => {
      try {
        await syncDuePulls();
      } catch (error) {
        console.error("Could not sync session PRs", error);
      } finally {
        setTimeout(sync, 5_000).unref();
      }
    };
    setTimeout(sync, 5_000).unref();
    setTimeout(recoverOnce, 5_000).unref();
  }
}
