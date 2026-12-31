'use client';

import { useAtom } from 'jotai';
import { atomWithStorage } from 'jotai/utils';

import { CloudIcon, DatabaseIcon } from '@/components/common/contour';
import { buttonVariants } from '@/components/ui/button';
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import {
  DEFAULT_MACHINE,
  MACHINE_PRESETS,
  machinePreset,
  type MachineConfig,
} from '@/lib/sessions/machines';

const sizes = Object.entries(MACHINE_PRESETS).map(([label, value]) => ({
  label,
  value,
}));
const machineAtom = atomWithStorage('machine', DEFAULT_MACHINE);

function sizeLabel(machine: MachineConfig) {
  return `${machine.cpus} CPU / ${machine.memoryGb} GB`;
}

/** Only use saved sizes that are offered in the picker. */
export function useMachineChoice() {
  const [stored, setMachine] = useAtom(machineAtom);
  return [machinePreset(stored) ?? DEFAULT_MACHINE, setMachine] as const;
}

export function CloudMachinePicker({
  machine,
  onMachineChange,
  showSize = false,
  align = 'end',
}: {
  machine: MachineConfig;
  onMachineChange: (value: MachineConfig) => void;
  showSize?: boolean;
  align?: 'start' | 'end';
}) {
  return (
    <Select
      value={sizes.find(size => size.value === machine)}
      onValueChange={next => next && onMachineChange(next.value)}
      itemToStringValue={size => size.label}
    >
      <SelectTrigger
        size="sm"
        aria-label={`Cloud machine, ${sizeLabel(machine)}`}
        className={
          showSize
            ? 'tabular-nums'
            : buttonVariants({
                variant: 'ghost',
                size: 'sm',
                className:
                  'pr-1.5 text-muted-foreground shadow-none dark:bg-transparent',
              })
        }
      >
        <CloudIcon />
        {showSize ? sizeLabel(machine) : <SelectValue />}
      </SelectTrigger>
      <SelectContent
        align={align}
        alignItemWithTrigger={false}
        className="w-54 max-w-(--available-width) rounded-xl"
      >
        <SelectGroup>
          <SelectLabel>Cloud machine</SelectLabel>
          {sizes.map(size => (
            <SelectItem
              key={size.label}
              value={size}
              showIndicator={false}
              className="group rounded-md py-1.75"
            >
              <span className="flex items-center gap-1.25 group-aria-selected:font-medium group-aria-selected:text-primary!">
                <DatabaseIcon className="size-3.5 opacity-60 group-aria-selected:opacity-100 group-aria-selected:**:text-primary!" />
                {size.label}
              </span>
              <span className="ml-auto tabular-nums opacity-65">
                {sizeLabel(size.value)}
              </span>
            </SelectItem>
          ))}
        </SelectGroup>
      </SelectContent>
    </Select>
  );
}
