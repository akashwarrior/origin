import { z } from "zod";

const SYSTEM = "ubuntu-24.04";
const MAX_CPUS = 4;
const MAX_MEMORY_GB = 4;

export const machineConfigSchema = z.strictObject({
  system: z.literal(SYSTEM),
  cpus: z.number().int().min(1).max(MAX_CPUS),
  memoryGb: z.number().int().min(2).max(MAX_MEMORY_GB),
});

/** A session's machine: its system, vCPUs and memory. Shared by the composer and the server. */
export type MachineConfig = z.infer<typeof machineConfigSchema>;
export type MachineSize = Pick<MachineConfig, "cpus" | "memoryGb">;

/** Apply the same resource ceiling to stored sizes and provider requests. */
export function capMachineSize({ cpus, memoryGb }: MachineSize): MachineSize {
  return {
    cpus: Math.min(cpus, MAX_CPUS),
    memoryGb: Math.min(memoryGb, MAX_MEMORY_GB),
  };
}

export const DEFAULT_MACHINE: MachineConfig = { system: SYSTEM, cpus: 2, memoryGb: 2 };

export const MACHINE_PRESETS: readonly MachineConfig[] = [
  { ...DEFAULT_MACHINE, cpus: 1, memoryGb: 2 },
  DEFAULT_MACHINE,
  { ...DEFAULT_MACHINE, memoryGb: MAX_MEMORY_GB },
  { ...DEFAULT_MACHINE, cpus: MAX_CPUS, memoryGb: MAX_MEMORY_GB },
];

export const systemLabel = (system: string) => (system === SYSTEM ? "Ubuntu 24.04" : system);

/** "Ubuntu 24.04 · 2 vCPU · 2 GB" */
export const describeMachine = (machine: { system: string; cpus: number; memoryGb: number }) =>
  `${systemLabel(machine.system)} · ${machine.cpus} vCPU · ${machine.memoryGb} GB`;
