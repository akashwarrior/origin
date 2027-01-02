export function fakeRedis() {
  const entries = new Map<string, { data: Buffer | string; expires: number }>();
  function read(key: string) {
    const entry = entries.get(key);
    return entry && entry.expires > Date.now() ? entry.data : null;
  }
  return {
    entries,
    set: async (
      key: string,
      data: Buffer | string,
      { EX, PX, NX }: { EX: number; PX: number; NX: boolean },
    ) => {
      if (NX && read(key)) {
        return null;
      }
      entries.set(key, { data, expires: Date.now() + (PX ?? EX * 1000) });
      return 'OK';
    },
    get: async (first: string, key?: string) => read(key ?? first),
    eval: async (
      _: string,
      {
        keys: [job, lock],
        arguments: [owner, receipt],
      }: { keys: string[]; arguments: string[] },
    ) => {
      if (!receipt) {
        return !read(lock) && entries.delete(job);
      }
      if (read(lock) !== owner || !read(job)) {
        return 0;
      }
      const expires = entries.get(job)!.expires;
      entries.delete(job);
      entries.set(lock, { data: 'started:' + receipt, expires });
      return 1;
    },
  };
}
