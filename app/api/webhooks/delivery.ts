import { HttpError } from '@/lib/http.server';

// Check streamed bytes too. Chunked deliveries may not have a Content-Length.
export async function readDelivery(request: Request, limit: number) {
  if (Number(request.headers.get('content-length')) > limit) {
    throw new HttpError(413, 'Delivery too large.');
  }
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of request.body ?? []) {
    size += chunk.byteLength;
    if (size > limit) {
      throw new HttpError(413, 'Delivery too large.');
    }
    chunks.push(chunk);
  }
  return Buffer.concat(chunks, size);
}
