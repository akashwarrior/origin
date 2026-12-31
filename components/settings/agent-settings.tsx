'use client';

import { useState } from 'react';

import { DEFAULT_COMPACT_AT, MODEL_CONTEXT_WINDOW } from '@/ai/context/budget';
import { MAX_SUBAGENT_DEPTH } from '@/ai/subagent-limits';
import { CompactAtDialog } from '@/components/chat/compact-at-dialog';
import { PencilIcon } from '@/components/common/contour';
import {
  CloudMachinePicker,
  useMachineChoice,
} from '@/components/home/machine-picker';
import {
  SettingsGroup,
  SettingsQueryState,
  SettingsRow,
} from '@/components/settings/settings-section';
import { Button } from '@/components/ui/button';
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group';
import { useAgentSettings, useUpdateAgentSettings } from '@/hooks/use-sessions';

function depthDescription(depth: number) {
  if (depth === 0) {
    return 'The agent works without subagents.';
  }
  if (depth === 1) {
    return 'Only the main agent can start subagents.';
  }
  return `Subagents can delegate up to ${depth} levels deep.`;
}

export function AgentSettings() {
  const settings = useAgentSettings();
  const update = useUpdateAgentSettings();
  const [machine, setMachine] = useMachineChoice();
  const [editing, setEditing] = useState(false);
  const data = settings.data;

  if (!data) {
    return (
      <SettingsQueryState
        title="Couldn’t load agent settings"
        query={settings}
      />
    );
  }

  return (
    <>
      <SettingsGroup title="Session defaults">
        <SettingsRow
          title="Cloud machine"
          description="Machine size for new sessions on this device."
        >
          <CloudMachinePicker
            machine={machine}
            onMachineChange={setMachine}
            showSize
          />
        </SettingsRow>
        <SettingsRow
          title="Subagent depth"
          description={depthDescription(data.subagentDepth)}
        >
          <ToggleGroup
            variant="outline"
            spacing={0}
            size="sm"
            aria-label="Subagent depth"
            value={[String(data.subagentDepth)]}
            disabled={update.isPending}
            onValueChange={([depth]) => {
              if (depth !== undefined) {
                update.mutate({ subagentDepth: Number(depth) });
              }
            }}
          >
            {Array.from({ length: MAX_SUBAGENT_DEPTH + 1 }, (_, level) => (
              <ToggleGroupItem
                key={level}
                value={String(level)}
                aria-label={level === 0 ? 'Off' : `Depth ${level}`}
                className="min-w-10 tabular-nums aria-pressed:bg-primary/10 aria-pressed:text-primary"
              >
                {level === 0 ? 'Off' : level}
              </ToggleGroupItem>
            ))}
          </ToggleGroup>
        </SettingsRow>
      </SettingsGroup>

      <SettingsGroup title="Context">
        <SettingsRow
          title="Context compaction"
          description={`Summarize earlier work before reaching the model’s ${MODEL_CONTEXT_WINDOW.toLocaleString('en-US')}-token limit.`}
        >
          <Button
            variant="outline"
            size="sm"
            className="tabular-nums"
            disabled={update.isPending}
            onClick={() => setEditing(true)}
          >
            {data.compactAt.toLocaleString('en-US')} tokens
            <PencilIcon data-icon="inline-end" />
          </Button>
        </SettingsRow>
      </SettingsGroup>

      <CompactAtDialog
        open={editing}
        onOpenChange={setEditing}
        value={data.compactAt}
        defaultValue={DEFAULT_COMPACT_AT}
        scope={{ kind: 'default' }}
        onSave={value => update.mutate({ compactAt: value })}
      />
    </>
  );
}
