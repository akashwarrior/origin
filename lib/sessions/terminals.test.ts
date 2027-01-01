import { NextRequest } from 'next/server';
import { afterEach, expect, it, vi } from 'vitest';
import { GET as reconnect } from '@/app/api/projects/[id]/terminals/[terminalId]/route';
import { POST } from '@/app/api/projects/[id]/terminals/route';
import { ensureMachine } from './machine.server';
import { localSandbox } from './docker-machine.server';

vi.mock('server-only', () => ({}));
vi.mock('@/lib/auth', () => ({
  auth: {
    api: {
      getSession: async () => ({
        user: { id: 'owner' },
        session: { id: 'session' },
      }),
    },
  },
}));
const findProject = vi.hoisted(() =>
  vi.fn(async (): Promise<{ id: string; machineState: string } | null> => ({
    id: 'test',
    machineState: 'RUNNING',
  })),
);
vi.mock('@/lib/prisma', () => ({
  default: { project: { findFirst: findProject } },
}));
vi.mock('./machine.server', () => ({
  touchMachine: vi.fn(),
  ensureMachine: vi.fn(async () => ({ name: 'agent-session-test' })),
}));
const lookup = vi.hoisted(() => vi.fn());
vi.mock('./docker-machine.server', () => ({
  localSandbox: vi.fn(async () => ({ process: lookup })),
}));

const open = (body: unknown) =>
  POST(
    new NextRequest('https://origin.test/api/projects/test/terminals', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
    { params: Promise.resolve({ id: 'test' }) },
  );

afterEach(() => {
  vi.clearAllMocks();
});

it('rejects unauthorized requests and extra shell options before starting a machine', async () => {
  const size = { cols: 80, rows: 24 };
  findProject.mockResolvedValueOnce(null);
  expect((await open(size)).status).toBe(404);
  expect((await open({ ...size, command: 'echo example' })).status).toBe(400);
  expect(ensureMachine).not.toHaveBeenCalled();
  expect(localSandbox).not.toHaveBeenCalled();
});

const terminalId = 'proc_123';
const url = `https://origin.test/api/projects/test/terminals/${terminalId}?after=3`;
const params = Promise.resolve({ id: 'test', terminalId });

it('rejects malformed and oversized cursors before contacting Docker', async () => {
  for (const after of ['invalid', '18446744073709551616']) {
    const request = new NextRequest(url, {
      headers: { 'Last-Event-ID': after },
    });
    expect((await reconnect(request, { params })).status).toBe(400);
  }
  expect(localSandbox).not.toHaveBeenCalled();
});

it('rejects agent processes even when the caller owns the project', async () => {
  lookup.mockResolvedValueOnce({ status: 'running', tag: 'origin-job' });
  const response = await reconnect(new NextRequest(url), { params });
  expect(response.status).toBe(404);
});

it('resumes at the latest SDK sequence and detaches without killing the shell', async () => {
  const request = new NextRequest(url, { headers: { 'Last-Event-ID': '17' } });
  const close = vi.fn();
  const attach = vi.fn(async () => ({
    close,
    async *[Symbol.asyncIterator]() {
      yield { type: 'output', streamSequence: '18', data: Buffer.from('a\n') };
      yield { type: 'output', streamSequence: '19', data: Buffer.from('next') };
    },
  }));
  const signal = vi.fn();
  lookup.mockResolvedValueOnce({
    status: 'running',
    tag: 'origin-shell',
    attach,
    signal,
  });
  const response = await reconnect(request, { params });
  expect(attach).toHaveBeenCalledWith({
    resumeFrom: '17',
    signal: request.signal,
  });
  const reader = response
    .body!.pipeThrough(new TextDecoderStream())
    .getReader();
  await reader.read();
  expect((await reader.read()).value).toBe('id: 18\ndata: YQo=\n\n');
  await reader.cancel();
  await vi.waitFor(() => expect(close).toHaveBeenCalled());
  expect(signal).not.toHaveBeenCalled();
});
