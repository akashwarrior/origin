import { z } from 'zod';

export interface MachineConfig {
  system: string;
  cpus: number;
  memoryGb: number;
}
export type MachineSize = Pick<MachineConfig, 'cpus' | 'memoryGb'>;

export const MACHINE_PRESETS = {
  Small: { system: 'debian-13', cpus: 2, memoryGb: 2 },
  Medium: { system: 'debian-13', cpus: 2, memoryGb: 4 },
  Large: { system: 'debian-13', cpus: 4, memoryGb: 4 },
  XL: { system: 'debian-13', cpus: 4, memoryGb: 8 },
};
export const DEFAULT_MACHINE = MACHINE_PRESETS.Medium;

export function machinePreset(machine: MachineConfig) {
  return Object.values(MACHINE_PRESETS).find(
    preset =>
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
  .refine(machinePreset, 'Choose an available machine size.');

export function capMachineSize({ cpus, memoryGb }: MachineSize): MachineSize {
  const max = MACHINE_PRESETS.XL;
  return {
    cpus: Math.min(cpus, max.cpus),
    memoryGb: Math.min(memoryGb, max.memoryGb),
  };
}

function systemLabel(system: string) {
  return system.charAt(0).toUpperCase() + system.slice(1).replace('-', ' ');
}

export const describeMachine = (machine: MachineConfig) =>
  `${systemLabel(machine.system)} · ${machine.cpus} CPU · ${machine.memoryGb} GB`;
