export const usesDaytona = process.env.NODE_ENV === 'production';
export const machineName = (projectId: string) => `agent-session-${projectId}`;
export const readyKey = (name: string) => 'origin:machine:ready:' + name;
export const DAYTONA_BOOT_GRACE_MS = 210_000;
export const IDLE_SLEEP_MS = Number(
  process.env.MACHINE_IDLE_SLEEP_MS || 10 * 60_000,
);

// Check expiry on read too, since a serverless instance can freeze between requests.
export function workspaceCache<T>(ttlMs: number) {
  const entries = new Map<
    string,
    {
      expires: number;
      pending: Promise<T>;
      timer: ReturnType<typeof setTimeout>;
    }
  >();
  function forget(key: string) {
    clearTimeout(entries.get(key)?.timer);
    entries.delete(key);
  }
  return {
    forget,
    get(key: string, open: () => Promise<T>) {
      const cached = entries.get(key);
      if (cached && cached.expires > Date.now()) {
        return cached.pending;
      }
      clearTimeout(cached?.timer);
      const pending = open();
      const clear = () => {
        if (entries.get(key)?.pending === pending) {
          forget(key);
        }
      };
      const timer = setTimeout(clear, ttlMs);
      timer.unref();
      entries.set(key, { expires: Date.now() + ttlMs, pending, timer });
      void pending.catch(clear);
      return pending;
    },
  };
}

// A caller may cancel its wait without cancelling work shared with another caller.
export async function waitWithSignal<T>(
  promise: Promise<T>,
  signal?: AbortSignal,
) {
  if (!signal) {
    return promise;
  }
  const cancelled = Promise.withResolvers<never>();
  const abort = () => cancelled.reject(signal.reason);
  if (signal.aborted) {
    abort();
  } else {
    signal.addEventListener('abort', abort, { once: true });
  }
  try {
    return await Promise.race([cancelled.promise, promise]);
  } finally {
    signal.removeEventListener('abort', abort);
  }
}

// A failed operation must not trigger cleanup while its siblings are still writing.
export async function finishTogether<T extends readonly unknown[]>(
  tasks: readonly [...T],
) {
  try {
    return await Promise.all(tasks);
  } catch (error) {
    await Promise.allSettled(tasks);
    throw error;
  }
}
