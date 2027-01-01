import { NextRequest } from 'next/server';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { GET } from '@/app/preview/[id]/route';

import { beginPreview } from './access';
import { previewConfig } from './target';
import { memoryStore } from './test-store';

const mocks = vi.hoisted(() => ({
  getSession: vi.fn(),
  project: vi.fn(),
  store: vi.fn(),
}));
vi.mock('server-only', () => ({}));
vi.mock('@/lib/auth', () => ({
  auth: { api: { getSession: mocks.getSession } },
}));
vi.mock('@/lib/prisma', () => ({
  default: { project: { findFirst: mocks.project } },
}));
vi.mock('@/lib/preview/redis', () => ({ previewStore: mocks.store }));

const target = { projectId: 'project1', port: 3000 };
const user = { session: { id: 'current' }, user: { id: 'owner' } };
let id: string;

beforeEach(async () => {
  vi.stubEnv('BETTER_AUTH_URL', 'http://localhost:3000');
  vi.stubEnv('PREVIEW_ORIGIN', 'http://localhost:3101');
  const store = memoryStore();
  mocks.store.mockResolvedValue(store);
  mocks.getSession.mockResolvedValue(user);
  mocks.project.mockResolvedValue({
    id: target.projectId,
    machineState: 'RUNNING',
  });
  const challenge = await beginPreview(store, previewConfig(), target, '/home');
  id = challenge.location.split('/').pop()!;
});

afterEach(() => {
  vi.resetAllMocks();
  vi.unstubAllEnvs();
});

function authorize() {
  return GET(new NextRequest('http://localhost:3000/preview/' + id), {
    params: Promise.resolve({ id }),
  });
}

it('round-trips a signed-out owner through login, verifies ownership and consumes the request once', async () => {
  mocks.getSession.mockResolvedValueOnce(null);
  const signIn = await authorize();
  expect(signIn.headers.get('location')).toBe(
    'http://localhost:3000/login?preview=' + id,
  );
  expect(mocks.project).not.toHaveBeenCalled();
  const response = await authorize();
  expect(response.status).toBe(303);
  expect(response.headers.get('location')).toMatch(
    /^http:\/\/project1-3000\.localhost:3101\/\.origin\/authorize\?code=[a-f0-9]{64}$/,
  );
  expect(response.headers.get('cache-control')).toContain('no-store');
  expect(mocks.project).toHaveBeenCalledWith(
    expect.objectContaining({
      where: { id: target.projectId, userId: 'owner' },
    }),
  );
  expect((await authorize()).status).toBe(404);
});

it('denies another account access to the preview', async () => {
  mocks.getSession.mockResolvedValue({
    session: { id: 'other-login' },
    user: { id: 'other' },
  });
  mocks.project.mockResolvedValue(null);
  expect((await authorize()).status).toBe(404);
  expect(mocks.project).toHaveBeenCalledWith(
    expect.objectContaining({
      where: { id: target.projectId, userId: 'other' },
    }),
  );
});

it("only authorizes the preview once the owner's machine is running", async () => {
  mocks.project.mockResolvedValueOnce({
    id: target.projectId,
    machineState: 'SLEEPING',
  });
  expect((await authorize()).status).toBe(404);
  const response = await authorize();
  expect(response.status).toBe(303);
  expect(response.headers.get('location')).toContain(
    '/.origin/authorize?code=',
  );
});
