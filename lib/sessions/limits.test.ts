import { afterEach, expect, it, vi } from 'vitest';
import { checkFrequency, reserveMachine } from './limits.server';

const mocks = vi.hoisted(() => ({
  evaluate: vi.fn(),
  lock: vi.fn().mockResolvedValue([{ id: 'owner' }]),
  findMany: vi.fn(),
  update: vi.fn(),
  updateMany: vi.fn(),
}));
vi.mock('server-only', () => ({}));
vi.mock('@/lib/auth', () => ({ auth: {} }));
vi.mock('@/lib/project-chat/streams.server', () => ({
  chatStreams: async () => ({ redis: { eval: mocks.evaluate } }),
}));
vi.mock('@/lib/prisma', () => ({
  default: {
    project: { updateMany: mocks.updateMany },
    $transaction: (fn: (tx: unknown) => unknown) =>
      fn({
        $queryRaw: mocks.lock,
        project: {
          findMany: mocks.findMany,
          update: mocks.update,
        },
      }),
  },
}));
afterEach(() => {
  vi.clearAllMocks();
  vi.unstubAllEnvs();
});

it('isolates request counters by user and operation and rejects excess requests', async () => {
  mocks.evaluate.mockResolvedValue(11);
  await expect(checkFrequency('a', 'sessions')).rejects.toMatchObject({
    status: 429,
  });
  await checkFrequency('b', 'reviews');
  expect(mocks.evaluate.mock.calls.map(call => call[1].keys)).toEqual([
    ['origin:rate:sessions:a'],
    ['origin:rate:reviews:b'],
  ]);
});

const running = {
  id: 'running',
  machineState: 'RUNNING',
  bootStartedAt: new Date(),
};

it('reserves under the account lock without inspecting providers below quota', async () => {
  vi.stubEnv('MAX_ACTIVE_MACHINES', '2');
  const inspect = vi.fn();
  mocks.findMany.mockResolvedValueOnce([running]);
  await reserveMachine('project', inspect);
  expect(mocks.lock).toHaveBeenCalledBefore(mocks.findMany);
  expect(mocks.findMany).toHaveBeenCalledWith(
    expect.objectContaining({
      where: {
        userId: 'owner',
        id: { not: 'project' },
        machineState: { in: ['RUNNING', 'BOOTING', 'STOPPING'] },
      },
    }),
  );
  expect(inspect).not.toHaveBeenCalled();
  expect(mocks.update).toHaveBeenCalledWith({
    where: { id: 'project' },
    data: {
      machineState: 'BOOTING',
      machineError: null,
      bootStartedAt: expect.any(Date),
    },
  });
});

it('reclaims stopped machines and abandoned boots, matching each original reservation', async () => {
  vi.stubEnv('MAX_ACTIVE_MACHINES', '2');
  const crashed = {
    id: 'crashed',
    machineState: 'BOOTING',
    bootStartedAt: new Date(0),
  };
  const inspect = vi
    .fn()
    .mockResolvedValueOnce('SLEEPING')
    .mockResolvedValueOnce('MISSING');
  mocks.findMany
    .mockResolvedValueOnce([running, crashed])
    .mockResolvedValueOnce([]);
  await reserveMachine('project', inspect);
  expect(mocks.updateMany).toHaveBeenCalledWith({
    where: running,
    data: { machineState: 'SLEEPING', machineError: null, bootStartedAt: null },
  });
  expect(mocks.updateMany).toHaveBeenCalledWith({
    where: crashed,
    data: {
      machineState: 'FAILED',
      machineError: expect.any(String),
      bootStartedAt: null,
    },
  });
  expect(mocks.lock).toHaveBeenCalledTimes(2);
  expect(mocks.update).toHaveBeenCalledOnce();
});

it('keeps long builds, running machines and uncertain provider states against quota', async () => {
  vi.stubEnv('MAX_ACTIVE_MACHINES', '4');
  const building = {
    id: 'building',
    machineState: 'BOOTING',
    bootStartedAt: new Date(Date.now() - 29 * 60_000),
  };
  const active = [
    building,
    running,
    { ...running, id: 'changing' },
    { ...running, id: 'unreachable' },
  ];
  mocks.findMany.mockResolvedValue(active);
  const inspect = vi
    .fn()
    .mockResolvedValueOnce('RUNNING')
    .mockResolvedValueOnce(null)
    .mockRejectedValueOnce(new Error('timeout'));
  await expect(reserveMachine('project', inspect)).rejects.toMatchObject({
    status: 429,
  });
  expect(inspect).not.toHaveBeenCalledWith('building');
  expect(mocks.updateMany).not.toHaveBeenCalled();
  expect(mocks.update).not.toHaveBeenCalled();
});

it('rechecks quota under lock if a different boot claims the slot during inspection', async () => {
  vi.stubEnv('MAX_ACTIVE_MACHINES', '1');
  const abandoned = { id: 'old', machineState: 'BOOTING', bootStartedAt: null };
  mocks.findMany
    .mockResolvedValueOnce([abandoned])
    .mockResolvedValueOnce([running]);
  await expect(
    reserveMachine('project', vi.fn().mockResolvedValue('MISSING')),
  ).rejects.toMatchObject({
    status: 429,
  });
  expect(mocks.updateMany).toHaveBeenCalledOnce();
  expect(mocks.lock).toHaveBeenCalledTimes(2);
  expect(mocks.update).not.toHaveBeenCalled();
});
