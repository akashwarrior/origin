import { createClient } from 'redis';
import type { PreviewStore } from './access.ts';

let connecting: Promise<PreviewStore> | undefined;

export function previewStore(): Promise<PreviewStore> {
  if (connecting) {
    return connecting;
  }
  const url = process.env.REDIS_URL;
  if (!url) {
    throw new Error('Set REDIS_URL to enable authenticated previews.');
  }
  const client = createClient({
    url,
    disableOfflineQueue: true,
    socket: { connectTimeout: 5000, reconnectStrategy: false },
  });
  const reset = () => {
    if (connecting === pending) {
      connecting = undefined;
    }
  };
  client.on('error', reset).on('end', reset);
  const pending = client.connect().then(() => client);
  connecting = pending;
  void pending.catch(reset);
  return pending;
}
