import { z } from "zod";

import { usesDaytona } from "./machine-runtime.ts";

export type MachineConfig = { system: string; cpus: number; memoryGb: number };
export type MachineSize = Pick<MachineConfig, "cpus" | "memoryGb">;

const dockerDefault = { system: "ubuntu-24.04", cpus: 2, memoryGb: 2 };
const dockerPresets = [
  { ...dockerDefault, cpus: 1 },
  dockerDefault,
  { ...dockerDefault, memoryGb: 4 },
  { ...dockerDefault, cpus: 4, memoryGb: 4 },
];

// Ordered smallest first so a restore can use the smallest snapshot that fits.
const snapshots = {
  "daytona-small": { system: "debian-13", cpus: 1, memoryGb: 1 },
  "daytona-medium": { system: "debian-13", cpus: 2, memoryGb: 4 },
  "daytona-large": { system: "debian-13", cpus: 4, memoryGb: 8 },
};

export const DEFAULT_MACHINE = usesDaytona ? snapshots["daytona-medium"] : dockerDefault;
export const MACHINE_PRESETS: readonly MachineConfig[] = usesDaytona
  ? Object.values(snapshots)
  : dockerPresets;

export function daytonaSnapshot(size: MachineSize) {
  for (const [name, preset] of Object.entries(snapshots)) {
    if (size.cpus <= preset.cpus && size.memoryGb <= preset.memoryGb) {
      return name;
    }
  }
  throw new Error("Requested machine size exceeds the available Daytona snapshots.");
}

export function machinePreset(machine: MachineConfig) {
  return MACHINE_PRESETS.find(
    (preset) =>
      preset.system === machine?.system &&
      preset.cpus === machine.cpus &&
      preset.memoryGb === machine.memoryGb,
  );
}

export const machineConfigSchema = z
  .strictObject({
    system: z.string(),
    cpus: z.number(),
    memoryGb: z.number(),
  })
  .refine(machinePreset, "Choose an available machine size.");

const maxCpus = Math.max(...MACHINE_PRESETS.map((preset) => preset.cpus));
const maxMemoryGb = Math.max(...MACHINE_PRESETS.map((preset) => preset.memoryGb));

export function capMachineSize({ cpus, memoryGb }: MachineSize): MachineSize {
  return { cpus: Math.min(cpus, maxCpus), memoryGb: Math.min(memoryGb, maxMemoryGb) };
}

export function systemLabel(system: string) {
  if (system === "ubuntu-24.04") {
    return "Ubuntu 24.04";
  }
  if (system === "debian-13") {
    return "Debian 13";
  }
  return system;
}

export const describeMachine = (machine: MachineConfig) =>
  `${systemLabel(machine.system)} · ${machine.cpus} vCPU · ${machine.memoryGb} GB`;
