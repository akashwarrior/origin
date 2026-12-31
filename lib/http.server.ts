import 'server-only';

import type { NextRequest } from 'next/server';
import { z } from 'zod';

import { auth } from '@/lib/auth';

export class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly details?: Record<string, unknown>,
  ) {
    super(message);
  }
}

export function privateJson(data: unknown, status = 200) {
  return Response.json(data, {
    status,
    headers: { 'Cache-Control': 'private, no-store' },
  });
}

export function errorResponse(
  status: number,
  message: string,
  details?: Record<string, unknown>,
) {
  return privateJson({ error: message, ...details }, status);
}

export async function requireUserId(request: Request) {
  return (await requireSession(request)).user.id;
}

export async function requireSession(request: Request) {
  const session = await auth.api.getSession({ headers: request.headers });
  if (!session) {
    throw new HttpError(401, 'Unauthorized');
  }
  return session;
}

function parseInput<Schema extends z.ZodType>(
  schema: Schema,
  input: unknown,
  message: string,
): z.output<Schema> {
  const parsed = schema.safeParse(input);
  if (!parsed.success) {
    throw new HttpError(400, message);
  }
  return parsed.data;
}

export async function parseJson<Schema extends z.ZodType>(
  source: Request | Buffer,
  schema: Schema,
  message = 'Invalid request',
) {
  let body: unknown;
  try {
    body = Buffer.isBuffer(source)
      ? JSON.parse(source.toString('utf8'))
      : await source.json();
  } catch {
    throw new HttpError(400, message);
  }
  return parseInput(schema, body, message);
}

export const decimalParam = z.string().regex(/^\d+$/).transform(Number);

export function parseSearchParams<Schema extends z.ZodType>(
  request: NextRequest,
  schema: Schema,
  message = 'Invalid request',
) {
  const params = request.nextUrl.searchParams;
  const input = Object.fromEntries(params);
  if (Object.keys(input).length !== params.size) {
    throw new HttpError(400, message);
  }
  return parseInput(schema, input, message);
}

export function route<Context>(
  handler: (request: NextRequest, context: Context) => Promise<Response>,
) {
  return async (request: NextRequest, context: Context) => {
    try {
      return await handler(request, context);
    } catch (error) {
      if (error instanceof HttpError) {
        return errorResponse(error.status, error.message, error.details);
      }
      console.error(
        `${request.method} ${request.nextUrl.pathname} failed`,
        error,
      );
      return errorResponse(500, 'Something went wrong. Try again.');
    }
  };
}

/** Never pass cookies or headers supplied by a workspace back to the app origin. */
export function workspaceStream(response: Response) {
  if (
    !response.ok ||
    !response.headers.get('content-type')?.startsWith('text/event-stream')
  ) {
    throw new HttpError(
      response.status === 404 ? 404 : 502,
      'Workspace stream unavailable',
    );
  }
  return new Response(response.body, {
    headers: {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'private, no-store, no-transform',
      'X-Accel-Buffering': 'no',
    },
  });
}
