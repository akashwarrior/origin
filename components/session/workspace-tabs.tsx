"use client";

import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { useState } from "react";
import { GitBranchIcon, MessageCircleIcon, type LucideIcon } from "lucide-react";
import {
  FileDiffIcon,
  FolderTreeIcon,
  GlobeIcon,
  ListChecksIcon,
  Maximize2Icon,
  Minimize2Icon,
  PanelRightCloseIcon,
  PlusIcon,
  SearchIcon,
  SquareTerminalIcon,
  XIcon,
} from "@/components/common/contour";

import { PrStatusIcon } from "@/components/review/pr-badges";
import { ChangesTab, ProgressView } from "@/components/session/workspace-panel";
import { pullRequestPath } from "@/lib/github/pull-request-review";
import {
  CodeWorkspace,
  ExplorerProvider,
  FileTypeIcon,
  useExplorer,
} from "@/components/session/code-workspace";
import { Loading, Placeholder } from "@/components/common/states";
import { BrowserView } from "@/components/session/browser-view";
import { discardDrafts } from "@/components/session/file-drafts";
import { TerminalView } from "@/components/session/terminal-view";
import { ThreadChat } from "@/components/chat/thread-chat";
import { Keys, Shortcut, TooltipButton } from "@/components/common/tooltip-button";
import { Button } from "@/components/ui/button";
import { ButtonGroup } from "@/components/ui/button-group";
import { Item, ItemContent, ItemDescription, ItemMedia, ItemTitle } from "@/components/ui/item";
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
  CommandShortcut,
} from "@/components/ui/command";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { DiscardChangesDialog } from "@/components/session/discard-changes-dialog";
import { ScrollArea } from "@/components/ui/scroll-area";
import { orbSeed, SubagentDots } from "@/components/common/glyphs";

import { useHotkeys } from "@/hooks/use-hotkeys";
import { useQueryClient } from "@tanstack/react-query";
import { listTerminals, useBackgroundProcesses, useSideChats, useTerminals } from "@/hooks/use-sessions";
import type { TabKind, WorkspaceTab, WorkspaceTabs } from "@/hooks/use-workspace-tabs";
import type { SessionDetails } from "@/lib/sessions/session-types";
import { cn, errorMessage } from "@/lib/utils";
import { BRAND } from "@/lib/brand";
import { keys, sendJson } from "@/lib/queries";
import { SIDE_CHAT_TITLE } from "@/lib/project-chat/protocol";
import { shortTimeAgo } from "@/lib/sessions/time";

const TOOLS: Array<{
  kind: TabKind;
  label: string;
  icon: LucideIcon;
  hotkey?: string;
  description: string;
}> = [
  {
    kind: "progress",
    label: "Progress",
    icon: ListChecksIcon,
    description: "What the agent is doing, its plan and changes",
  },
  {
    kind: "files",
    label: "Files",
    icon: FolderTreeIcon,
    hotkey: "mod+p",
    description: "Browse /workspace",
  },
  {
    kind: "changes",
    label: "Changes",
    icon: FileDiffIcon,
    description: "Diff of every repository",
  },
  {
    kind: "terminal",
    label: "Terminal",
    icon: SquareTerminalIcon,
    hotkey: "ctrl+j",
    description: "A shell on the machine",
  },
  {
    kind: "browser",
    label: "Browser",
    icon: GlobeIcon,
    description: "Live headless Chromium on the machine",
  },
  {
    kind: "side-chat",
    label: SIDE_CHAT_TITLE,
    icon: MessageCircleIcon,
    description: "Ask without interrupting",
  },
];

function TabIcon({ tab }: { tab: WorkspaceTab }) {
  const className = "size-3.5 shrink-0";
  if (tab.kind === "file") {
    return <FileTypeIcon path={tab.path ?? ""} className={className} />;
  }
  if (tab.kind === "launcher") {
    return <SearchIcon className={className} />;
  }
  if (tab.kind === "subagent") {
    return <SubagentDots seed={orbSeed(tab.threadId)} className={className} />;
  }
  if (tab.kind === "process") {
    return <SquareTerminalIcon className={className} />;
  }
  const tool = TOOLS.find((entry) => entry.kind === tab.kind)!;
  return <tool.icon className={className} />;
}

function tabLabel(tab: WorkspaceTab) {
  if (tab.kind === "launcher") {
    return "New tab";
  }
  if (tab.kind === "terminal") {
    return "/bin/bash";
  }
  if (tab.kind === "process") {
    return tab.process ?? "Process";
  }
  if (tab.kind === "browser") {
    return tab.title || "Browser";
  }
  if (tab.kind === "side-chat") {
    return tab.title ?? SIDE_CHAT_TITLE;
  }
  if (tab.kind === "subagent") {
    return tab.title ?? "Subagent";
  }
  if (tab.kind === "file") {
    return tab.path?.split("/").pop() ?? "File";
  }
  return TOOLS.find((tool) => tool.kind === tab.kind)!.label;
}

/** Closes the thing a launcher row opens, without selecting the row. */
function CloseItemButton({ label, onClose }: { label: string; onClose: () => void }) {
  const stop = (event: React.SyntheticEvent) => {
    event.preventDefault();
    event.stopPropagation();
  };
  return (
    <Button
      size="icon-xs"
      variant="ghost"
      aria-label={label}
      className="-my-1 text-muted-foreground"
      onPointerDown={stop}
      onClick={(event) => {
        stop(event);
        onClose();
      }}
    >
      <XIcon />
    </Button>
  );
}

async function deleteTarget(url: string, fallback: string) {
  try {
    await sendJson(url, "DELETE", undefined, fallback);
  } catch (error) {
    if (!(error instanceof Error && "status" in error && error.status === 404)) {
      throw error;
    }
  }
}

/** Closing a process tab ends just its log viewer. Only the launcher stops the process itself. */
function useCloseTerminal(projectId: string, workspace: WorkspaceTabs) {
  const client = useQueryClient();
  const base = `/api/projects/${projectId}`;
  const close = async (
    target: { terminalId: string } | { process: string } | WorkspaceTab,
    stopped = false,
  ) => {
    const tab = "kind" in target ? target : undefined;
    const process = "process" in target ? target.process : undefined;
    const terminalId = "terminalId" in target ? target.terminalId : undefined;
    const matches = tab
      ? [tab]
      : workspace.tabs.filter((item) =>
          process ? item.process === process : item.terminalId === terminalId,
        );
    const remove = (id: string) =>
      deleteTarget(`${base}/terminals/${encodeURIComponent(id)}`, "Could not close terminal");
    try {
      if (process) {
        if (!tab && !stopped) {
          await deleteTarget(
            `${base}/processes?name=${encodeURIComponent(process)}`,
            "Could not stop process",
          );
          stopped = true;
        }
        await Promise.allSettled(matches.map((item) => item.opening));
        const { terminals } = await listTerminals(projectId);
        await Promise.all(
          terminals.filter((entry) => entry.follow === process).map((entry) => remove(entry.id)),
        );
      } else {
        const id = (await tab?.opening?.catch(() => undefined)) ?? terminalId;
        if (id) {
          await remove(id);
        }
      }
      for (const match of matches) {
        workspace.close(match.id);
      }
    } catch (error) {
      toast.error(errorMessage(error, "Could not close terminal"), {
        action: { label: "Retry", onClick: () => void close(target, stopped) },
      });
    } finally {
      void client.invalidateQueries({ queryKey: keys.session(projectId, "terminals") });
      if (process && !tab) {
        void client.invalidateQueries({ queryKey: keys.session(projectId, "processes") });
      }
    }
  };
  return close;
}

/**
 * A new tab, keyboard first: the tools, and everything the session already has open elsewhere, so
 * it can be reopened (subagents, side chats, terminals, the agent's processes, pull requests).
 */
function Launcher({
  session,
  onOpen,
  workspace,
  active,
}: {
  session: SessionDetails;
  onOpen: (kind: TabKind) => void;
  workspace: WorkspaceTabs;
  active: boolean;
}) {
  const onOpenTab = workspace.open;
  const closeTerminal = useCloseTerminal(session.id, workspace);
  const router = useRouter();
  const [query, setQuery] = useState("");
  const sideChats = useSideChats(session.id, active).data ?? [];
  const shells = (useTerminals(session.id, active).data ?? [])
    .filter((terminal) => !terminal.follow)
    .sort((a, b) => a.createdAt - b.createdAt);
  const processes =
    useBackgroundProcesses(session.id, active && session.machineState === "RUNNING").data ?? [];
  return (
    <ScrollArea className="h-full">
      <div className="mx-auto flex w-full max-w-md flex-col gap-5 px-4 py-12">
        <Command className="rounded-xl border bg-background p-1" loop>
          <CommandInput
            autoFocus={active}
            placeholder="Search tools, chats, terminals and pull requests"
            value={query}
            onValueChange={setQuery}
          />
          <CommandList className="max-h-none">
            <CommandEmpty>Nothing matches “{query}”.</CommandEmpty>
            <CommandGroup heading="Tools">
              {TOOLS.map(({ kind, label, icon: Icon, hotkey, description }) => (
                <CommandItem
                  key={kind}
                  value={kind}
                  keywords={[label, description]}
                  onSelect={() => onOpen(kind)}
                >
                  <Icon />
                  <span>{label}</span>
                  <span className="truncate text-xs text-muted-foreground max-sm:hidden">{description}</span>
                  {hotkey && (
                    <CommandShortcut>
                      <Keys hotkey={hotkey} />
                    </CommandShortcut>
                  )}
                </CommandItem>
              ))}
            </CommandGroup>
            {session.subagents.length > 0 && (
              <CommandGroup heading="Subagents">
                {session.subagents.map((agent) => (
                  <CommandItem
                    key={agent.threadId}
                    value={`subagent-${agent.threadId}`}
                    keywords={[agent.name, agent.title, agent.kind]}
                    onSelect={() => onOpenTab("subagent", { threadId: agent.threadId, title: agent.name })}
                  >
                    <SubagentDots seed={orbSeed(agent.threadId)} />
                    <span className="truncate">{agent.title}</span>
                    <CommandShortcut className="tracking-normal">{agent.name}</CommandShortcut>
                  </CommandItem>
                ))}
              </CommandGroup>
            )}
            {sideChats.length > 0 && (
              <CommandGroup heading="Side chats">
                {sideChats.map((chat) => (
                  <CommandItem
                    key={chat.id}
                    value={`side-chat-${chat.id}`}
                    keywords={[chat.title]}
                    onSelect={() => onOpenTab("side-chat", { sideChatId: chat.id, title: chat.title })}
                  >
                    <MessageCircleIcon />
                    <span className="truncate">{chat.title}</span>
                    <CommandShortcut className="tracking-normal">
                      {shortTimeAgo(chat.createdAt)}
                    </CommandShortcut>
                  </CommandItem>
                ))}
              </CommandGroup>
            )}
            {(shells.length > 0 || processes.length > 0) && (
              <CommandGroup heading="Terminals">
                {shells.map((terminal, index) => (
                  <CommandItem
                    key={terminal.id}
                    value={`terminal-${terminal.id}`}
                    keywords={["terminal", "shell", "bash"]}
                    onSelect={() => onOpenTab("terminal", { terminalId: terminal.id })}
                  >
                    <SquareTerminalIcon />
                    <span className="truncate">Terminal {index + 1}</span>
                    <CommandShortcut className="tracking-normal">
                      {shortTimeAgo(new Date(terminal.createdAt).toISOString())}
                    </CommandShortcut>
                    <CloseItemButton
                      label={`Close Terminal ${index + 1}`}
                      onClose={() => closeTerminal({ terminalId: terminal.id })}
                    />
                  </CommandItem>
                ))}
                {processes.map((process) => (
                  <CommandItem
                    key={process.name}
                    value={`process-${process.name}`}
                    keywords={["process", "server", "log", process.name]}
                    onSelect={() => onOpenTab("process", { process: process.name })}
                  >
                    <SquareTerminalIcon />
                    <span className="truncate font-mono text-xs">{process.name}</span>
                    <CommandShortcut className="tracking-normal">
                      {process.running ? `${BRAND.name} · running` : `${BRAND.name} · exited`}
                    </CommandShortcut>
                    {process.running && (
                      <CloseItemButton
                        label={`Stop ${process.name}`}
                        onClose={() => closeTerminal({ process: process.name })}
                      />
                    )}
                  </CommandItem>
                ))}
              </CommandGroup>
            )}
            {session.pullRequests.length > 0 && (
              <CommandGroup heading="Pull requests">
                {session.pullRequests.map((pr) => (
                  <CommandItem
                    key={pr.id}
                    value={`pr-${pr.id}`}
                    keywords={[pr.title, pr.repoFullName, String(pr.number)]}
                    onSelect={() => {
                      const [owner, repo] = pr.repoFullName.split("/");
                      router.push(pullRequestPath({ owner, repo, number: pr.number }));
                    }}
                  >
                    <PrStatusIcon state={pr.state} />
                    <span className="truncate">{pr.title}</span>
                    <CommandShortcut className="tracking-normal">
                      {pr.repoFullName}#{pr.number}
                    </CommandShortcut>
                  </CommandItem>
                ))}
              </CommandGroup>
            )}
          </CommandList>
        </Command>
      </div>
    </ScrollArea>
  );
}

function TabBody({
  tab,
  session,
  active,
  workspace,
  onOpenTool,
  onSendChat,
}: {
  tab: WorkspaceTab;
  session: SessionDetails;
  active: boolean;
  workspace: WorkspaceTabs;
  onOpenTool: (kind: TabKind) => void;
  onSendChat: (text: string) => Promise<void>;
}) {
  switch (tab.kind) {
    case "launcher":
      return <Launcher session={session} onOpen={onOpenTool} workspace={workspace} active={active} />;
    case "progress":
      return <ProgressView session={session} active={active} onOpenTab={workspace.open} />;
    case "files":
    case "file":
      return (
        <CodeWorkspace
          session={session}
          active={active}
          path={tab.path}
          reveal={tab.reveal}
          onOpenFile={workspace.openFile}
          onOpenChanges={() => onOpenTool("changes")}
          onDirtyChange={(dirty) => tab.dirty !== dirty && workspace.update(tab.id, { dirty })}
        />
      );
    case "changes":
      return <ChangesTab session={session} active={active} />;
    case "terminal":
    case "process":
      if (tab.kind === "process" && !tab.process) {
        return null;
      }
      return (
        <TerminalView
          projectId={session.id}
          terminalId={tab.terminalId}
          follow={tab.kind === "process" ? tab.process : undefined}
          active={active}
          onOpening={(opening) => workspace.update(tab.id, { opening })}
          onTerminalId={(terminalId) => workspace.update(tab.id, { terminalId, opening: undefined })}
        />
      );
    case "browser":
      return (
        <BrowserView
          projectId={session.id}
          active={active}
          preview={tab.preview}
          onTitleChange={(title) => tab.title !== title && workspace.update(tab.id, { title })}
          onSendChat={onSendChat}
        />
      );
    case "subagent":
      return tab.threadId ? (
        <ThreadChat
          projectId={session.id}
          threadId={tab.threadId}
          readOnly
          onThread={(thread) => tab.title !== thread.name && workspace.update(tab.id, { title: thread.name })}
        />
      ) : null;
    case "side-chat":
      return tab.sideChatId ? (
        <ThreadChat
          projectId={session.id}
          threadId={tab.sideChatId}
          placeholder={() => "Ask about this session…"}
          // Named by its first question once asked.
          onThread={(thread) =>
            thread.title && tab.title !== thread.title && workspace.update(tab.id, { title: thread.title })
          }
          header={(thread) => thread?.branchedFrom && <BranchedFrom label={thread.branchedFrom.label} />}
          empty={<SideChatEmpty />}
          takePendingMessage={() => {
            const question = tab.pendingQuestion;
            if (!question) {
              return undefined;
            }
            workspace.update(tab.id, { pendingQuestion: undefined });
            return { text: question };
          }}
        />
      ) : (
        <Loading description="Starting a side chat…" />
      );
  }
}

export function WorkspacePane(props: React.ComponentProps<typeof Pane>) {
  return (
    <ExplorerProvider>
      <Pane {...props} />
    </ExplorerProvider>
  );
}

function Pane({
  session,
  workspace,
  visible,
  expanded,
  onToggleExpand,
  onClose,
  onOpenTool,
  onSendChat,
}: {
  session: SessionDetails;
  workspace: WorkspaceTabs;
  visible: boolean;
  expanded: boolean;
  onToggleExpand: () => void;
  onClose: () => void;
  onOpenTool: (kind: TabKind) => void;
  onSendChat: (text: string) => Promise<void>;
}) {
  const explorer = useExplorer();
  const client = useQueryClient();
  const closeTerminal = useCloseTerminal(session.id, workspace);
  useHotkeys(
    { "mod+shift+\\": () => explorer.setVisible(!explorer.visible) },
    { enabled: visible, capture: true },
  );
  return (
    <Tabs
      className="h-full min-h-0 gap-0 bg-background"
      value={workspace.activeId}
      onValueChange={(id) => {
        if (typeof id === "string") {
          workspace.activate(id);
        }
      }}
    >
      <div className="flex h-12 shrink-0 items-center gap-1 border-b px-2">
        <ScrollArea orientation="horizontal" className="min-w-0 flex-1">
          <TabsList
            activateOnFocus
            aria-label="Workspace"
            className="gap-1 bg-transparent p-0 group-data-horizontal/tabs:h-10"
          >
            {workspace.tabs.map((tab) => {
              const selected = tab.id === workspace.activeId;
              const closeButton = (
                <Button
                  size="icon-sm"
                  variant={selected ? "secondary" : "ghost"}
                  aria-label={`Close ${tabLabel(tab)}`}
                  onClick={
                    tab.dirty
                      ? undefined
                      : () => {
                          if (tab.kind === "terminal" || tab.kind === "process") {
                            void closeTerminal(tab);
                          } else {
                            workspace.close(tab.id);
                          }
                        }
                  }
                  className={cn(
                    "opacity-0 group-hover/tab:opacity-100 focus-visible:opacity-100",
                    selected && "opacity-100",
                  )}
                >
                  <XIcon />
                </Button>
              );
              return (
                <ButtonGroup key={tab.id} className="group/tab max-w-52 shrink-0">
                  <TabsTrigger
                    value={tab.id}
                    className="h-8 min-w-0 flex-initial gap-1 px-2.5 font-normal text-muted-foreground hover:bg-muted data-active:bg-secondary group-data-[variant=default]/tabs-list:data-active:shadow-none dark:data-active:border-transparent dark:data-active:bg-secondary"
                  >
                    <TabIcon tab={tab} />
                    <span
                      className={cn(
                        "truncate",
                        tab.kind === "terminal" && "font-mono text-xs",
                        tab.kind === "launcher" && "italic",
                      )}
                    >
                      {tabLabel(tab)}
                    </span>
                    {tab.dirty && (
                      <span
                        aria-label="Unsaved changes"
                        className="size-1.5 shrink-0 rounded-full bg-foreground"
                      />
                    )}
                  </TabsTrigger>
                  {tab.dirty ? (
                    <DiscardChangesDialog
                      path={tab.path ?? tabLabel(tab)}
                      onDiscard={() => {
                        if (tab.path) {
                          discardDrafts(client, session.id, tab.path);
                        }
                        workspace.close(tab.id);
                      }}
                    >
                      {closeButton}
                    </DiscardChangesDialog>
                  ) : (
                    closeButton
                  )}
                </ButtonGroup>
              );
            })}
            <TooltipButton
              label="New tab"
              tooltip={<Shortcut label="New tab" hotkey="alt+t" />}
              onClick={() => workspace.open("launcher")}
            >
              <PlusIcon />
            </TooltipButton>
          </TabsList>
        </ScrollArea>
        <TooltipButton
          label={expanded ? "Show the chat" : "Expand"}
          className="@max-[780px]/split:hidden"
          onClick={onToggleExpand}
        >
          {expanded ? <Minimize2Icon /> : <Maximize2Icon />}
        </TooltipButton>
        <TooltipButton label="Close panel" onClick={onClose}>
          <PanelRightCloseIcon />
        </TooltipButton>
      </div>
      <div className="relative min-h-0 flex-1">
        {workspace.tabs.map((tab) => {
          const active = visible && tab.id === workspace.activeId;
          return (
            <TabsContent key={tab.id} value={tab.id} keepMounted className="absolute inset-0">
              <TabBody
                tab={tab}
                session={session}
                active={active}
                workspace={workspace}
                onOpenTool={onOpenTool}
                onSendChat={onSendChat}
              />
            </TabsContent>
          );
        })}
      </div>
    </Tabs>
  );
}

/** What a side chat adds to a thread chat: where it was opened from, and what it is for. */

function BranchedFrom({ label }: { label: string }) {
  return (
    <Item variant="muted" size="sm" className="mx-4 mt-4 w-auto max-w-3xl self-stretch">
      <ItemMedia variant="icon">
        <GitBranchIcon />
      </ItemMedia>
      <ItemContent>
        <ItemDescription>Branched from</ItemDescription>
        <ItemTitle className="line-clamp-2 font-normal">{label}</ItemTitle>
      </ItemContent>
    </Item>
  );
}

function SideChatEmpty() {
  return (
    <Placeholder
      icon={MessageCircleIcon}
      title="Ask on the side"
      description="Questions here don't interrupt the session. Answers come from the conversation and the machine's files."
    />
  );
}
