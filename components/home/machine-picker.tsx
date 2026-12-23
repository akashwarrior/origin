"use client";

import { useAtom } from "jotai";
import { atomWithStorage } from "jotai/utils";

import { BoxIcon, CloudIcon } from "@/components/common/contour";
import { buttonVariants } from "@/components/ui/button";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectTrigger,
} from "@/components/ui/select";
import { DEFAULT_MACHINE, MACHINE_PRESETS, systemLabel, type MachineConfig } from "@/lib/sessions/machines";

const machineAtom = atomWithStorage("machine", DEFAULT_MACHINE);

function machineKey(machine: MachineConfig) {
  return `${machine.system}-${machine.cpus}-${machine.memoryGb}`;
}

function sizeLabel(machine: MachineConfig) {
  return `${machine.cpus} vCPU / ${machine.memoryGb} GB`;
}

/** Only use saved sizes that are offered in the picker. */
export function useMachineChoice() {
  const [stored, setMachine] = useAtom(machineAtom);
  const machine = MACHINE_PRESETS.find(
    (preset) =>
      preset.system === stored?.system && preset.cpus === stored.cpus && preset.memoryGb === stored.memoryGb,
  );
  return [machine ?? DEFAULT_MACHINE, setMachine] as const;
}

export function CloudMachinePicker({
  machine,
  onMachineChange,
  showSize = false,
  align = "end",
}: {
  machine: MachineConfig;
  onMachineChange: (value: MachineConfig) => void;
  showSize?: boolean;
  align?: "start" | "end";
}) {
  return (
    <Select
      value={machine}
      onValueChange={(next) => next && onMachineChange(next)}
      itemToStringValue={machineKey}
      itemToStringLabel={sizeLabel}
    >
      <SelectTrigger
        size="sm"
        aria-label={`Cloud machine, ${sizeLabel(machine)}`}
        className={
          showSize
            ? "tabular-nums"
            : buttonVariants({
                variant: "ghost",
                size: "sm",
                className: "pr-1.5 text-muted-foreground shadow-none dark:bg-transparent",
              })
        }
      >
        <CloudIcon />
        {showSize ? sizeLabel(machine) : "Cloud"}
      </SelectTrigger>
      <SelectContent align={align} alignItemWithTrigger={false} className="w-64 max-w-(--available-width)">
        <SelectGroup>
          <SelectLabel className="flex justify-between">
            Machine size
            <span className="font-normal">{systemLabel(machine.system)}</span>
          </SelectLabel>
          {MACHINE_PRESETS.map((preset) => (
            <SelectItem key={machineKey(preset)} value={preset} className="py-2 tabular-nums">
              <BoxIcon className="text-muted-foreground" />
              {sizeLabel(preset)}
              {preset === DEFAULT_MACHINE && (
                <span className="ml-auto text-xs text-muted-foreground">Default</span>
              )}
            </SelectItem>
          ))}
        </SelectGroup>
      </SelectContent>
    </Select>
  );
}
