export const usesDaytona = process.env.NODE_ENV === "production";
export const machineName = (projectId: string) => `agent-session-${projectId}`;
export const IDLE_SLEEP_MS = Number(process.env.MACHINE_IDLE_SLEEP_MS || 10 * 60_000);

// Coalesce concurrent requests for a workspace link. Refresh before Daytona's
// five-minute expiry, even if a serverless instance was frozen between requests.
export function workspaceLinks<T>() {
  const links = new Map<string, { expires: number; pending: Promise<T> }>();
  return {
    forget: (key: string) => {
      links.delete(key);
    },
    get(key: string, open: () => Promise<T>) {
      const cached = links.get(key);
      if (cached && cached.expires > Date.now()) return cached.pending;
      const pending = open();
      links.set(key, { expires: Date.now() + 240_000, pending });
      const clear = () => {
        if (links.get(key)?.pending === pending) links.delete(key);
      };
      void pending.catch(clear);
      setTimeout(clear, 240_000).unref();
      return pending;
    },
  };
}
