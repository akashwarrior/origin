import { after } from 'next/server';

import { previewStore } from './redis';
import type { Target } from './target';

// Keep only the last document navigation per port. No URLs, cookies or per-asset writes.
export function previewTiming(
  request: Request,
  target: Target,
  stage: 'access' | 'page',
  durations: Record<string, number>,
) {
  const values = Object.entries(durations).map(
    ([key, value]) => [key, Math.round(value)] as const,
  );
  if (
    process.env.VERCEL === '1' &&
    request.headers.get('sec-fetch-dest') === 'document'
  ) {
    after(async () => {
      try {
        const store = await previewStore();
        await store.set(
          `origin:preview:timing:${target.projectId}:${target.port}:${stage}`,
          JSON.stringify({ at: Date.now(), ...Object.fromEntries(values) }),
          { EX: 3600 },
        );
      } catch {
        console.warn('Could not record preview timing');
      }
    });
  }
  return values.map(([key, value]) => `${key};dur=${value}`).join(', ');
}
