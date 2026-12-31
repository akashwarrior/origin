export const usesDaytona = process.env.NODE_ENV === 'production';
export const machineName = (projectId: string) => `agent-session-${projectId}`;
export const readyKey = (name: string) => 'origin:machine:ready:' + name;
export const IDLE_SLEEP_MS = Number(
  process.env.MACHINE_IDLE_SLEEP_MS || 10 * 60_000,
);

// Check expiry on read too, since a serverless instance can freeze between requests.
export function workspaceCache<T>(ttlMs: number) {
  const entries = new Map<string, { expires: number; pending: Promise<T> }>();
  return {
    forget: (key: string) => {
      entries.delete(key);
    },
    get(key: string, open: () => Promise<T>) {
      const cached = entries.get(key);
      if (cached && cached.expires > Date.now()) {
        return cached.pending;
      }
      const pending = open();
      entries.set(key, { expires: Date.now() + ttlMs, pending });
      const clear = () => {
        if (entries.get(key)?.pending === pending) {
          entries.delete(key);
        }
      };
      void pending.catch(clear);
      setTimeout(clear, ttlMs).unref();
      return pending;
    },
  };
}

export function waitWithSignal<T>(
  promise: Promise<T>,
  signal?: AbortSignal,
): Promise<T> {
  if (!signal) {
    return promise;
  }
  if (signal.aborted) {
    return Promise.reject(signal.reason ?? new Error('Cancelled'));
  }
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(signal.reason ?? new Error('Cancelled'));
    signal.addEventListener('abort', onAbort, { once: true });
    promise.then(
      value => {
        signal.removeEventListener('abort', onAbort);
        resolve(value);
      },
      error => {
        signal.removeEventListener('abort', onAbort);
        reject(error);
      },
    );
  });
}
