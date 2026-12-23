import { z } from "zod";

/** The systems a session machine can run. One for now: the image built in machine-image.ts. */
export const MACHINE_SYSTEMS = [{ id: "ubuntu-24.04", label: "Ubuntu 24.04" }] as const;
export type MachineSystem = (typeof MACHINE_SYSTEMS)[number]["id"];

/** What a session may ask for. A server smaller than the request gives what it has (see machine.server.ts). */
export const MACHINE_LIMITS = {
  cpus: { min: 1, max: 4 },
  memoryGb: { min: 2, max: 4 },
} as const;

export const machineConfigSchema = z.strictObject({
  system: z.enum(MACHINE_SYSTEMS.map((system) => system.id) as [MachineSystem, ...MachineSystem[]]),
  cpus: z.number().int().min(MACHINE_LIMITS.cpus.min).max(MACHINE_LIMITS.cpus.max),
  memoryGb: z.number().int().min(MACHINE_LIMITS.memoryGb.min).max(MACHINE_LIMITS.memoryGb.max),
});

/** A session's machine: its system, vCPUs and memory. Shared by the composer and the server. */
export type MachineConfig = z.infer<typeof machineConfigSchema>;
export type MachineSize = Pick<MachineConfig, "cpus" | "memoryGb">;

/** Apply the same resource ceiling to stored sizes and provider requests. */
export function capMachineSize({ cpus, memoryGb }: MachineSize): MachineSize {
  return {
    cpus: Math.min(cpus, MACHINE_LIMITS.cpus.max),
    memoryGb: Math.min(memoryGb, MACHINE_LIMITS.memoryGb.max),
  };
}

export const DEFAULT_MACHINE: MachineConfig = { system: "ubuntu-24.04", cpus: 2, memoryGb: 2 };

export const MACHINE_PRESETS: readonly MachineConfig[] = [
  { ...DEFAULT_MACHINE, cpus: MACHINE_LIMITS.cpus.min, memoryGb: MACHINE_LIMITS.memoryGb.min },
  DEFAULT_MACHINE,
  { ...DEFAULT_MACHINE, memoryGb: MACHINE_LIMITS.memoryGb.max },
  { ...DEFAULT_MACHINE, cpus: MACHINE_LIMITS.cpus.max, memoryGb: MACHINE_LIMITS.memoryGb.max },
];

export const systemLabel = (system: string) =>
  MACHINE_SYSTEMS.find((entry) => entry.id === system)?.label ?? system;

/** "Ubuntu 24.04 · 2 vCPU · 2 GB" */
export const describeMachine = (machine: { system: string; cpus: number; memoryGb: number }) =>
  `${systemLabel(machine.system)} · ${machine.cpus} vCPU · ${machine.memoryGb} GB`;
