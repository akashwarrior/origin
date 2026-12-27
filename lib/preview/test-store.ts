import type { PreviewStore } from "./access";

export function memoryStore(): PreviewStore {
  const db = new Map<string, { value: string; expires: number }>();
  return {
    async get(key) {
      const item = db.get(key);
      return item && Date.now() < item.expires ? item.value : null;
    },
    async getDel(key) {
      const value = this.get(key);
      db.delete(key);
      return value;
    },
    async set(key, value, options) {
      db.set(key, { value, expires: Date.now() + options.EX * 1000 });
    },
  };
}
