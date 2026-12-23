import { afterEach, expect, it, vi } from "vitest";
import { checkFrequency, reserveMachine } from "./limits.server";

const mocks = vi.hoisted(() => ({
  evaluate: vi.fn(),
  lock: vi.fn(),
  count: vi.fn(),
  update: vi.fn(),
}));
vi.mock("server-only", () => ({}));
vi.mock("@/lib/auth", () => ({ auth: {} }));
vi.mock("@/lib/project-chat/streams.server", () => ({
  chatStreams: async () => ({ redis: { eval: mocks.evaluate } }),
}));
vi.mock("@/lib/prisma", () => ({
  default: {
    $transaction: (fn: (tx: unknown) => unknown) =>
      fn({
        $queryRaw: mocks.lock,
        project: {
          findUniqueOrThrow: async () => ({ userId: "owner" }),
          count: mocks.count,
          update: mocks.update,
        },
      }),
  },
}));
afterEach(() => {
  vi.clearAllMocks();
  vi.unstubAllEnvs();
});

it("isolates request counters by user and operation and rejects excess requests", async () => {
  mocks.evaluate.mockResolvedValue(11);
  await expect(checkFrequency("a", "sessions")).rejects.toMatchObject({ status: 429 });
  await checkFrequency("b", "reviews");
  expect(mocks.evaluate.mock.calls.map((call) => call[1].keys)).toEqual([
    ["origin:rate:sessions:a"],
    ["origin:rate:reviews:b"],
  ]);
});

it("locks the account and counts both starting and running machines before reserving", async () => {
  vi.stubEnv("MAX_ACTIVE_MACHINES", "2");
  mocks.count.mockResolvedValueOnce(2).mockResolvedValueOnce(1);
  await expect(reserveMachine("project")).rejects.toMatchObject({ status: 429 });
  expect(mocks.update).not.toHaveBeenCalled();
  await reserveMachine("project");
  expect(mocks.lock).toHaveBeenCalledTimes(2);
  expect(mocks.count).toHaveBeenCalledWith({
    where: { userId: "owner", id: { not: "project" }, machineState: { in: ["RUNNING", "BOOTING"] } },
  });
  expect(mocks.update).toHaveBeenCalledOnce();
});
