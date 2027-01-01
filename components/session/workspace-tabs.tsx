'use client';

import { useQueryClient } from '@tanstack/react-query';
import { Command as CommandPrimitive, defaultFilter } from 'cmdk';
import { GitBranchIcon, MessageCircleIcon } from 'lucide-react';
import dynamic from 'next/dynamic';
import { useRouter } from 'next/navigation';
import { type SyntheticEvent, useState } from 'react';
import { toast } from 'sonner';

import { ThreadChat } from '@/components/chat/thread-chat';
import {
  ChevronDownIcon,
  ChevronUpIcon,
  GitPullRequestIcon,
  Maximize2Icon,
  Minimize2Icon,
  PanelRightCloseIcon,
  PlusIcon,
  SearchIcon,
  SquareTerminalIcon,
  Trash2Icon,
  XIcon,
} from '@/components/common/contour';
import { FileTypeIcon } from '@/components/common/file-type-icon';
import { orbSeed, SubagentDots } from '@/components/common/glyphs';
import { BrandMark } from '@/components/common/logo';
import { Loading, Placeholder } from '@/components/common/states';
import {
  Keys,
  Shortcut,
  TooltipButton,
} from '@/components/common/tooltip-button';
import { Button } from '@/components/ui/button';
import { ButtonGroup } from '@/components/ui/button-group';
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandItem,
  CommandList,
  CommandShortcut,
} from '@/components/ui/command';
import { InputGroup, InputGroupAddon } from '@/components/ui/input-group';
import {
  Item,
  ItemContent,
  ItemDescription,
  ItemMedia,
  ItemTitle,
} from '@/components/ui/item';
import { ScrollArea } from '@/components/ui/scroll-area';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { useSideChats, useTerminals } from '@/hooks/use-sessions';
import type {
  ToolTab,
  WorkspaceTab,
  WorkspaceTabs,
} from '@/hooks/use-workspace-tabs';
import { pullRequestPath } from '@/lib/github/pull-request-review';
import { keys, sendJson } from '@/lib/queries';
import type { TerminalSummary } from '@/lib/sessions/session-types';
import { shortTimeAgo } from '@/lib/sessions/time';
import { cn, errorMessage } from '@/lib/utils';

import { ExplorerSidebar, FilesTab, FileTab } from './code-workspace';
import { DesktopView } from './desktop-view';
import { DiscardChangesDialog } from './discard-changes-dialog';
import { confirmLeave } from './unsaved-changes';
import {
  ChangesTab,
  ProgressView,
  type WorkspaceSession,
} from './workspace-panel';
import { TOOL_KINDS, TOOLS } from './workspace-tools';

const BrowserView = dynamic(
  () => import('./browser-view').then(module => module.BrowserView),
  {
    ssr: false,
    loading: () => <Loading description="Opening browser…" />,
  },
);
const TerminalView = dynamic(
  () => import('./terminal-view').then(module => module.TerminalView),
  {
    ssr: false,
    loading: () => <Loading description="Opening terminal…" />,
  },
);

const VISIBLE_TOOLS = 4;

function DesktopIllustration() {
  return (
    <div
      aria-hidden
      className="relative aspect-[2/1] w-full overflow-hidden rounded-lg bg-[#ebedf2] shadow-xs ring-1 ring-black/5 dark:bg-[#262629] dark:shadow-md dark:ring-white/5"
    >
      <div className="absolute inset-0 bg-[radial-gradient(var(--color-muted-foreground)_0.8px,transparent_0.9px)] bg-size-[12px_12px] bg-center opacity-20" />
      <div className="absolute top-[10%] left-[7%] h-[76%] w-[64%] overflow-hidden rounded-md bg-background shadow-md ring-1 ring-black/10 dark:bg-[#1d1d20] dark:ring-white/5">
        <div className="flex h-[15%] items-center gap-1 border-b border-foreground/5 bg-foreground/[.025] px-[4%]">
          <span className="size-1 rounded-full bg-foreground/20 shadow-[7px_0_currentColor,14px_0_currentColor] text-foreground/20" />
          <span className="mx-auto h-[42%] w-3/5 rounded-sm bg-foreground/[.06]" />
        </div>
        <div className="flex h-[85%]">
          <div className="flex w-[22%] flex-col gap-[8%] border-r border-foreground/5 bg-foreground/[.025] p-[3.5%]">
            <BrandMark className="size-2" />
            {[90, 65, 80, 55].map(width => (
              <span
                key={width}
                className="h-1 rounded-full bg-foreground/10"
                style={{ width: width + '%' }}
              />
            ))}
          </div>
          <div className="flex flex-1 flex-col items-center justify-center gap-[8%]">
            <BrandMark className="size-4" />
            <div className="h-1 w-1/3 rounded-full bg-foreground/15" />
            <div className="h-1/4 w-3/4 rounded-md border border-foreground/10 bg-foreground/[.025] p-[4%]">
              <div className="h-0.75 w-2/5 rounded-full bg-foreground/15" />
            </div>
          </div>
        </div>
      </div>
      <div className="absolute right-[7%] bottom-[12%] h-[47%] w-[44%] overflow-hidden rounded-md border border-white/10 bg-[#202126] shadow-lg ring-1 ring-black/10 motion-safe:transition-transform motion-safe:group-hover/desktop:-translate-y-0.5 dark:bg-[#17171a]">
        <div className="flex h-[21%] items-center gap-[3px] border-b border-white/5 bg-white/[.04] px-[6%]">
          <span className="h-[18%] w-1/4 rounded-full bg-white/15" />
          <span className="ml-auto size-1 rounded-full bg-white/25" />
          <span className="size-1 rounded-full bg-white/25" />
        </div>
        <div className="flex items-center gap-1 p-[6%] font-mono text-[9px] tracking-normal text-white/65">
          <span className="text-[#9cb2ff]">~/workspace</span> ${' '}
          <span className="h-2.5 w-1 bg-white/60" />
        </div>
      </div>
    </div>
  );
}

function TabIcon({ tab }: { tab: WorkspaceTab }) {
  const className = 'size-3.5 shrink-0';
  if (tab.kind === 'file') {
    return <FileTypeIcon path={tab.path} className={className} />;
  }
  if (tab.kind === 'launcher') {
    return <SearchIcon className={className} />;
  }
  if (tab.kind === 'subagent') {
    return <SubagentDots seed={orbSeed(tab.threadId)} className={className} />;
  }
  const Icon = TOOLS[tab.kind].icon;
  return <Icon className={className} />;
}

function tabLabel(tab: WorkspaceTab) {
  if (tab.kind === 'terminal') {
    return 'Terminal';
  }
  if (tab.kind === 'launcher') {
    return 'New tab';
  }
  if (tab.kind === 'subagent') {
    return tab.title ?? 'Subagent';
  }
  if (tab.kind === 'file') {
    return tab.path.split('/').pop() ?? 'File';
  }
  return ('title' in tab && tab.title) || TOOLS[tab.kind].label;
}

function CloseItemButton({
  label,
  onClose,
}: {
  label: string;
  onClose: () => void;
}) {
  const stop = (event: SyntheticEvent) => {
    event.preventDefault();
    event.stopPropagation();
  };
  return (
    <Button
      size="icon-xs"
      variant="ghost"
      aria-label={label}
      title={label}
      className="-my-1 text-muted-foreground hover:text-destructive"
      onPointerDown={stop}
      onClick={event => {
        stop(event);
        onClose();
      }}
    >
      <Trash2Icon />
    </Button>
  );
}

function Launcher({
  session,
  onOpen,
  workspace,
  active,
}: {
  session: WorkspaceSession;
  onOpen: (kind: ToolTab) => void;
  workspace: WorkspaceTabs;
  active: boolean;
}) {
  const client = useQueryClient();
  const router = useRouter();
  const [query, setQuery] = useState('');
  const [showAll, setShowAll] = useState(false);
  const searching = !!query.trim();
  const tools =
    searching || showAll ? TOOL_KINDS : TOOL_KINDS.slice(0, VISIBLE_TOOLS);
  const sideChats = useSideChats(session.id, active).data ?? [];
  const showTerminals = active && session.machineState === 'RUNNING';
  const terminals = useTerminals(session.id, showTerminals).data ?? [];
  const hasItems =
    terminals.length ||
    session.subagents.length ||
    sideChats.length ||
    session.pullRequests.length;

  async function stopTerminal(id: string) {
    const queryKey = keys.agentSession(session.id, 'terminals');
    await client.cancelQueries({ queryKey });
    client.setQueryData<{ terminals: TerminalSummary[] }>(
      queryKey,
      data =>
        data && {
          terminals: data.terminals.filter(terminal => terminal.id !== id),
        },
    );
    try {
      await sendJson(
        `/api/projects/${session.id}/terminals/${encodeURIComponent(id)}`,
        'DELETE',
        undefined,
        'Could not stop terminal',
      );
    } catch (error) {
      if (!(
        error instanceof Error &&
        'status' in error &&
        error.status === 404
      )) {
        void client.invalidateQueries({ queryKey });
        toast.error(errorMessage(error, 'Could not stop terminal'));
        return;
      }
    }
    for (const tab of workspace.tabs) {
      if (tab.kind === 'terminal' && tab.terminalId === id) {
        workspace.close(tab.id);
      }
    }
  }

  return (
    <ScrollArea className="h-full [container-type:size]">
      <div
        className={cn(
          'mx-auto w-full max-w-[27rem] px-5 pb-10',
          hasItems ? 'pt-8' : 'pt-[clamp(1.5rem,50cqh-14rem,10rem)]',
        )}
      >
        <Command
          label="Workspace tools"
          filter={(_, search, keywords = []) => {
            const term = search.trim().toLowerCase();
            if (
              session.pullRequests.length &&
              (term === 'pr' || term === 'prs')
            ) {
              return keywords.includes('pr') ? 1 : 0;
            }
            return Math.max(
              0,
              ...keywords.map(keyword => defaultFilter(keyword, term)),
            );
          }}
          className="h-auto gap-4 rounded-none! bg-transparent p-0"
          loop
        >
          <InputGroup className="h-11 rounded-xl border-border bg-muted/60 shadow-none focus-within:border-muted-foreground/40 dark:bg-muted">
            <InputGroupAddon className="pl-3">
              <SearchIcon className="size-4" />
            </InputGroupAddon>
            <CommandPrimitive.Input
              autoFocus={active}
              aria-label="Search workspace"
              placeholder="Search tools, chats and PRs"
              value={query}
              onValueChange={setQuery}
              className="min-w-0 flex-1 bg-transparent text-sm outline-none placeholder:text-muted-foreground"
            />
            {!query && (
              <InputGroupAddon
                align="inline-end"
                className="pr-2.5 **:data-[slot=kbd]:bg-foreground/5"
              >
                <Keys hotkey="alt+t" />
              </InputGroupAddon>
            )}
          </InputGroup>
          <CommandList className="max-h-none [&_[cmdk-item]]:cursor-pointer [&_[cmdk-item]]:rounded-lg [&_[cmdk-group]+[cmdk-group]]:mt-2">
            <CommandEmpty className="text-muted-foreground">
              Nothing matches “{query}”.
            </CommandEmpty>
            <CommandGroup className="p-0">
              {tools.map(kind => {
                const { label, icon: Icon, hotkey, keywords } = TOOLS[kind];
                const featured = kind === 'desktop' && !searching;
                return (
                  <CommandItem
                    key={kind}
                    value={kind}
                    keywords={[label, ...keywords]}
                    onSelect={() => onOpen(kind)}
                    className={cn(
                      'gap-3 px-3 py-2.5',
                      featured &&
                        'group/desktop mb-2 flex-col items-stretch gap-0 rounded-2xl! bg-muted/60 p-2 pb-0 ring-1 ring-inset ring-border/70 data-selected:bg-muted [&>svg]:hidden',
                    )}
                  >
                    {featured && <DesktopIllustration />}
                    <span
                      className={cn(
                        'flex min-w-0 flex-1 items-center gap-2.5',
                        featured && 'px-1 py-3',
                      )}
                    >
                      <Icon className="size-4 text-muted-foreground" />
                      {label}
                      {featured && (
                        <span className="ml-auto text-xs text-muted-foreground">
                          View only
                        </span>
                      )}
                    </span>
                    {hotkey && (
                      <CommandShortcut className="shrink-0 tracking-normal">
                        <Keys hotkey={hotkey} />
                      </CommandShortcut>
                    )}
                  </CommandItem>
                );
              })}
              {!searching && (
                <CommandItem
                  value="toggle-tools"
                  onSelect={() => setShowAll(value => !value)}
                  className="gap-2.5 px-3 py-2 text-muted-foreground"
                >
                  {showAll ? <ChevronUpIcon /> : <ChevronDownIcon />}
                  {showAll
                    ? 'Show less'
                    : `${TOOL_KINDS.length - VISIBLE_TOOLS} more`}
                </CommandItem>
              )}
            </CommandGroup>
            {terminals.length > 0 && (
              <CommandGroup heading="Terminals">
                {terminals.map(({ id, createdAt }, index) => (
                  <CommandItem
                    key={id}
                    value={`terminal-${id}`}
                    keywords={[`Terminal ${index + 1}`, 'shell', 'bash']}
                    onSelect={() =>
                      workspace.open({ kind: 'terminal', terminalId: id })
                    }
                  >
                    <SquareTerminalIcon />
                    <span>Terminal {index + 1}</span>
                    <CommandShortcut className="shrink-0 tracking-normal">
                      {shortTimeAgo(new Date(createdAt).toISOString())}
                    </CommandShortcut>
                    <CloseItemButton
                      label={`Stop Terminal ${index + 1}`}
                      onClose={() => void stopTerminal(id)}
                    />
                  </CommandItem>
                ))}
              </CommandGroup>
            )}
            {session.subagents.length > 0 && (
              <CommandGroup heading="Subagents">
                {session.subagents.map(agent => (
                  <CommandItem
                    key={agent.threadId}
                    value={`subagent-${agent.threadId}`}
                    keywords={['subagent', agent.name, agent.title, agent.kind]}
                    onSelect={() =>
                      workspace.open({
                        kind: 'subagent',
                        threadId: agent.threadId,
                        title: agent.name,
                      })
                    }
                  >
                    <SubagentDots seed={orbSeed(agent.threadId)} />
                    <span className="truncate">{agent.title}</span>
                    <CommandShortcut className="shrink-0 tracking-normal">
                      {agent.name}
                    </CommandShortcut>
                  </CommandItem>
                ))}
              </CommandGroup>
            )}
            {sideChats.length > 0 && (
              <CommandGroup heading="Side chats">
                {sideChats.map(chat => (
                  <CommandItem
                    key={chat.id}
                    value={`side-chat-${chat.id}`}
                    keywords={['side chat', chat.title]}
                    onSelect={() =>
                      workspace.open({
                        kind: 'side-chat',
                        threadId: chat.id,
                        title: chat.title,
                      })
                    }
                  >
                    <MessageCircleIcon />
                    <span className="truncate">{chat.title}</span>
                    <CommandShortcut className="shrink-0 tracking-normal">
                      {shortTimeAgo(chat.createdAt)}
                    </CommandShortcut>
                  </CommandItem>
                ))}
              </CommandGroup>
            )}
            {session.pullRequests.length > 0 && (
              <CommandGroup heading="Pull requests">
                {session.pullRequests.map(pr => (
                  <CommandItem
                    key={pullRequestPath(pr)}
                    value={pullRequestPath(pr)}
                    keywords={[
                      'pr',
                      'pull request',
                      pr.title,
                      `${pr.owner}/${pr.repo}#${pr.number}`,
                    ]}
                    onSelect={() => {
                      confirmLeave(() => router.push(pullRequestPath(pr)));
                    }}
                  >
                    <GitPullRequestIcon className="size-4" />
                    <span className="min-w-0">
                      <span className="block truncate">{pr.title}</span>
                      <span className="block truncate text-xs text-muted-foreground">
                        {pr.owner}/{pr.repo}
                      </span>
                    </span>
                    <CommandShortcut className="shrink-0 tracking-normal">
                      #{pr.number}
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
  session: WorkspaceSession;
  active: boolean;
  workspace: WorkspaceTabs;
  onOpenTool: (kind: ToolTab) => void;
  onSendChat: (text: string) => Promise<void>;
}) {
  // Restore tabs on first use. Switching away keeps edits and scrollback.
  const [visited, setVisited] = useState(active);
  if (!active && !visited) {
    return null;
  }
  if (!visited) {
    setVisited(true);
  }
  switch (tab.kind) {
    case 'launcher':
      return (
        <Launcher
          session={session}
          onOpen={onOpenTool}
          workspace={workspace}
          active={active}
        />
      );
    case 'progress':
      return (
        <ProgressView
          session={session}
          active={active}
          onOpenTab={workspace.open}
        />
      );
    case 'file':
      return (
        <FileTab
          session={session}
          active={active}
          path={tab.path}
          reveal={tab.reveal}
          onDirtyChange={dirty => {
            if (Boolean(tab.dirty) !== dirty) {
              workspace.update(tab.id, {
                kind: tab.kind,
                path: tab.path,
                dirty,
              });
            }
          }}
        />
      );
    case 'files':
      return (
        <FilesTab
          session={session}
          active={active}
          onOpen={workspace.openFile}
        />
      );
    case 'changes':
      return <ChangesTab session={session} active={active} />;
    case 'terminal':
      return (
        <TerminalView
          projectId={session.id}
          terminalId={tab.terminalId}
          active={active}
          onTerminalId={terminalId =>
            workspace.update(tab.id, { kind: tab.kind, terminalId })
          }
        />
      );
    case 'desktop':
      return active ? <DesktopView projectId={session.id} /> : null;
    case 'browser':
      return (
        <BrowserView
          projectId={session.id}
          active={active}
          preview={tab.preview}
          onTitleChange={title => {
            if (tab.title !== title) {
              workspace.update(tab.id, { kind: tab.kind, title });
            }
          }}
          onSendChat={onSendChat}
        />
      );
    case 'subagent':
      return (
        <ThreadChat
          projectId={session.id}
          threadId={tab.threadId}
          readOnly
          onThread={thread => {
            if (tab.title !== thread.name) {
              workspace.update(tab.id, {
                kind: tab.kind,
                threadId: tab.threadId,
                title: thread.name,
              });
            }
          }}
        />
      );
    case 'side-chat':
      return tab.threadId ? (
        <ThreadChat
          projectId={session.id}
          threadId={tab.threadId}
          placeholder={() => 'Ask about this session…'}
          onThread={thread => {
            if (thread.title && tab.title !== thread.title) {
              workspace.update(tab.id, { kind: tab.kind, title: thread.title });
            }
          }}
          header={thread =>
            thread?.branchLabel && <BranchLabel label={thread.branchLabel} />
          }
          empty={<SideChatEmpty />}
          takePendingMessage={() => {
            const question = tab.pendingQuestion;
            if (!question) {
              return undefined;
            }
            workspace.update(tab.id, {
              kind: tab.kind,
              pendingQuestion: undefined,
            });
            return { text: question };
          }}
        />
      ) : (
        <Loading description="Starting a side chat…" />
      );
  }
}

export function WorkspacePane({
  session,
  workspace,
  visible,
  expanded,
  onToggleExpand,
  onClose,
  onOpenTool,
  onSendChat,
}: {
  session: WorkspaceSession;
  workspace: WorkspaceTabs;
  visible: boolean;
  expanded: boolean;
  onToggleExpand: () => void;
  onClose: () => void;
  onOpenTool: (kind: ToolTab) => void;
  onSendChat: (text: string) => Promise<void>;
}) {
  const current = workspace.tabs.find(tab => tab.id === workspace.activeId);
  return (
    <Tabs
      className="h-full min-h-0 gap-0 bg-background"
      value={workspace.activeId}
      onValueChange={id => {
        if (typeof id === 'string') {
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
            {workspace.tabs.map(tab => {
              const selected = tab.id === workspace.activeId;
              const dirty = tab.kind === 'file' && tab.dirty;
              const label = tabLabel(tab);
              const closeButton = (
                <Button
                  size="icon-sm"
                  variant={selected ? 'secondary' : 'ghost'}
                  aria-label={`Close ${label}`}
                  onClick={dirty ? undefined : () => workspace.close(tab.id)}
                  className={cn(
                    'opacity-0 group-hover/tab:opacity-100 focus-visible:opacity-100',
                    selected && 'opacity-100',
                  )}
                >
                  <XIcon />
                </Button>
              );
              return (
                <ButtonGroup
                  key={tab.id}
                  className="group/tab max-w-52 shrink-0"
                >
                  <TabsTrigger
                    value={tab.id}
                    className="h-8 min-w-0 flex-initial gap-1 px-2.5 font-normal text-muted-foreground hover:bg-muted data-active:bg-secondary group-data-[variant=default]/tabs-list:data-active:shadow-none dark:data-active:border-transparent dark:data-active:bg-secondary"
                  >
                    <TabIcon tab={tab} />
                    <span className="truncate">{label}</span>
                    {dirty && (
                      <span
                        aria-label="Unsaved changes"
                        className="size-1.5 shrink-0 rounded-full bg-foreground"
                      />
                    )}
                  </TabsTrigger>
                  {dirty ? (
                    <DiscardChangesDialog
                      path={tab.path}
                      onDiscard={() => workspace.close(tab.id)}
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
              onClick={() => workspace.open({ kind: 'launcher' })}
            >
              <PlusIcon />
            </TooltipButton>
          </TabsList>
        </ScrollArea>
        <TooltipButton
          label={expanded ? 'Show the chat' : 'Expand'}
          className="@max-[780px]/split:hidden"
          onClick={onToggleExpand}
        >
          {expanded ? <Minimize2Icon /> : <Maximize2Icon />}
        </TooltipButton>
        <TooltipButton label="Close panel" onClick={onClose}>
          <PanelRightCloseIcon />
        </TooltipButton>
      </div>
      <div className="flex min-h-0 flex-1">
        <ExplorerSidebar
          session={session}
          active={
            visible && (current?.kind === 'files' || current?.kind === 'file')
          }
          selected={current?.kind === 'file' ? current.path : undefined}
          onOpen={workspace.openFile}
          onOpenChanges={() => onOpenTool('changes')}
        />
        <div className="relative min-w-0 flex-1">
          {workspace.tabs.map(tab => {
            const active = visible && tab.id === workspace.activeId;
            return (
              <TabsContent
                key={tab.id}
                value={tab.id}
                keepMounted
                className="absolute inset-0"
              >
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
      </div>
    </Tabs>
  );
}

function BranchLabel({ label }: { label: string }) {
  return (
    <Item
      variant="muted"
      size="sm"
      className="mx-4 mt-4 w-auto max-w-3xl self-stretch"
    >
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
