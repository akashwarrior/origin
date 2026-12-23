"use client";

import { useState } from "react";
import { PencilIcon } from "@/components/common/contour";

import { DEFAULT_COMPACT_AT, MODEL_CONTEXT_WINDOW } from "@/ai/context/budget";
import { DEFAULT_SUBAGENT_DEPTH, MAX_SUBAGENT_DEPTH } from "@/ai/subagent-limits";
import { CompactAtDialog } from "@/components/chat/compact-at-dialog";
import { CloudMachinePicker, useMachineChoice } from "@/components/home/machine-picker";
import { SettingsGroup, SettingsPage, SettingsRow } from "@/components/settings/settings-section";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { useAgentSettings, useUpdateAgentSettings } from "@/hooks/use-sessions";

function depthDescription(depth: number) {
  if (depth === 0) return "The agent works without subagents.";
  if (depth === 1) return "Only the main agent can start subagents.";
  return `Subagents can delegate up to ${depth} levels deep.`;
}

/** Defaults for new sessions; a session can override them from its context meter. */
export function AgentSettings() {
  const settings = useAgentSettings();
  const update = useUpdateAgentSettings();
  const [machine, setMachine] = useMachineChoice();
  const [editing, setEditing] = useState(false);
  const compactAt = settings.data?.compactAt ?? DEFAULT_COMPACT_AT;
  const depth = settings.data?.subagentDepth ?? DEFAULT_SUBAGENT_DEPTH;

  return (
    <SettingsPage title="Agent">
      <SettingsGroup title="Session defaults">
        <SettingsRow title="Cloud machine" description="Start new sessions with this much CPU and memory.">
          <CloudMachinePicker machine={machine} onMachineChange={setMachine} showSize />
        </SettingsRow>
        <SettingsRow title="Subagent depth" description={depthDescription(depth)}>
          {settings.isPending ? (
            <Skeleton className="h-8 w-40" />
          ) : (
            <ToggleGroup
              variant="outline"
              size="sm"
              aria-label="Subagent depth"
              value={[String(depth)]}
              disabled={update.isPending}
              onValueChange={(next: string[]) => {
                if (next[0] !== undefined) update.mutate({ subagentDepth: Number(next[0]) });
              }}
            >
              {Array.from({ length: MAX_SUBAGENT_DEPTH + 1 }, (_, level) => (
                <ToggleGroupItem
                  key={level}
                  value={String(level)}
                  aria-label={level === 0 ? "Off" : `${level} levels`}
                  className="tabular-nums"
                >
                  {level === 0 ? "Off" : level}
                </ToggleGroupItem>
              ))}
            </ToggleGroup>
          )}
        </SettingsRow>
      </SettingsGroup>

      <SettingsGroup title="Context">
        <SettingsRow
          title="Compact context at"
          description={`Summarize earlier work after this many tokens. The model holds up to ${MODEL_CONTEXT_WINDOW.toLocaleString("en-US")}.`}
        >
          {settings.isPending ? (
            <Skeleton className="h-8 w-32" />
          ) : (
            <Button
              variant="outline"
              size="sm"
              className="tabular-nums"
              disabled={update.isPending}
              onClick={() => setEditing(true)}
            >
              {compactAt.toLocaleString("en-US")} tokens
              <PencilIcon data-icon="inline-end" />
            </Button>
          )}
        </SettingsRow>
      </SettingsGroup>

      <CompactAtDialog
        open={editing}
        onOpenChange={setEditing}
        value={compactAt}
        defaultValue={DEFAULT_COMPACT_AT}
        scope={{ kind: "default" }}
        onSave={(value) => update.mutate({ compactAt: value })}
      />
    </SettingsPage>
  );
}
