import { NextRequest } from 'next/server';
import { afterEach, expect, it, vi } from 'vitest';
import { POST } from '@/app/api/projects/[id]/terminals/route';
import { requireProject } from '@/lib/projects/access.server';
import { ensureMachine } from './machine.server';
import { HttpError } from '@/lib/http.server';
import { workspaceJson } from './controller';

vi.mock('server-only', () => ({}));
vi.mock('@/lib/auth', () => ({ auth: {} }));
vi.mock('@/lib/projects/access.server', () => ({
  requireProject: vi.fn(async () => ({ id: 'test' })),
}));
vi.mock('./machine.server', () => ({
  ensureMachine: vi.fn(async () => ({ name: 'agent-session-test' })),
}));
vi.mock('./controller', () => ({ workspaceJson: vi.fn() }));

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
  vi.mocked(requireProject).mockRejectedValueOnce(
    new HttpError(404, 'Project not found'),
  );
  expect((await open(size)).status).toBe(404);
  expect((await open({ ...size, command: 'echo example' })).status).toBe(400);
  expect(ensureMachine).not.toHaveBeenCalled();
  expect(workspaceJson).not.toHaveBeenCalled();
});
