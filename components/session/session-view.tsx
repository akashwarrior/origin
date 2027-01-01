'use client';

import { useRouter } from 'next/navigation';
import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { toast } from 'sonner';

import type { PublishedPullRequest } from '@/ai/message/data-part';
import { ChatWorkspaceProvider } from '@/components/chat/chat-messages';
import ChatSessionErrorBoundary from '@/components/chat/error-boundary';
import {
  SubagentsProvider,
  useSubagentsValue,
} from '@/components/chat/subagents';
import {
  SessionChat,
  type ThreadChatHandle,
} from '@/components/chat/thread-chat';
import {
  ChevronDownIcon,
  FolderOpenIcon,
  ListChecksIcon,
  PanelRightIcon,
  PencilIcon,
  Trash2Icon,
} from '@/components/common/contour';
import { TooltipButton } from '@/components/common/tooltip-button';
import { PageHeader } from '@/components/shell/page-header';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Skeleton } from '@/components/ui/skeleton';
import { useHotkeys } from '@/hooks/use-hotkeys';
import { useAgentSession, useReadReceipt } from '@/hooks/use-sessions';
import {
  type ToolTab,
  tabParam,
  useWorkspaceTabs,
} from '@/hooks/use-workspace-tabs';
import {
  type ProjectChatSnapshot,
  SIDE_CHAT_TITLE,
} from '@/lib/project-chat/protocol';
import { sendJson } from '@/lib/queries';
import type { SessionDetails } from '@/lib/sessions/session-types';
import { cn, errorMessage } from '@/lib/utils';
import { type PaneState, savePaneState } from '@/lib/workspace-pane';

import { RightPane } from './right-pane';
import {
  DeleteSessionDialog,
  SessionTitleInput,
  useSessionPower,
} from './session-actions';
import { UnsavedChangesWarning } from './unsaved-changes';
import type { SideChatOptions } from './workspace-tools';

function SessionTitle({
  session,
  onOpenTool,
}: {
  session: SessionDetails;
  onOpenTool: (kind: ToolTab) => void;
}) {
  const router = useRouter();
  const [renaming, setRenaming] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const power = useSessionPower(session);

  if (renaming) {
    return (
      <SessionTitleInput session={session} onDone={() => setRenaming(false)} />
    );
  }

  return (
    <>
      <DropdownMenu>
        <h1 className="flex min-w-0">
          <DropdownMenuTrigger
            render={
              <Button
                variant="ghost"
                className="h-auto min-w-0 justify-start gap-3 py-1.5 text-left"
              />
            }
          >
            <span className="truncate font-semibold">{session.title}</span>
            <ChevronDownIcon className="text-muted-foreground" />
          </DropdownMenuTrigger>
        </h1>
        <DropdownMenuContent align="start" className="w-52">
          <DropdownMenuItem onClick={() => setRenaming(true)}>
            <PencilIcon />
            Rename
          </DropdownMenuItem>
          {session.repository && (
            <DropdownMenuItem onClick={() => onOpenTool('files')}>
              <FolderOpenIcon />
              Browse files
            </DropdownMenuItem>
          )}
          <DropdownMenuSeparator />
          {power && (
            <DropdownMenuItem onClick={power.run}>
              <power.Icon />
              {power.label}
            </DropdownMenuItem>
          )}
          <DropdownMenuItem
            variant="destructive"
            onClick={() => setConfirmDelete(true)}
          >
            <Trash2Icon />
            Delete session
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>

      <DeleteSessionDialog
        sessionId={session.id}
        open={confirmDelete}
        onOpenChange={setConfirmDelete}
        onDeleted={() => router.replace('/')}
      />
    </>
  );
}

function SessionHeader({
  session,
  panelOpen,
  onOpenPanel,
  onOpenTool,
}: {
  session: SessionDetails;
  panelOpen: boolean;
  onOpenPanel: () => void;
  onOpenTool: (kind: ToolTab) => void;
}) {
  return (
    <PageHeader>
      <SessionTitle session={session} onOpenTool={onOpenTool} />
      <div className="ml-auto flex shrink-0 items-center gap-1">
        <TooltipButton
          label="Progress"
          className="text-muted-foreground"
          onClick={() => onOpenTool('progress')}
        >
          <ListChecksIcon />
        </TooltipButton>
        {!panelOpen && (
          <TooltipButton
            label="Open workspace"
            className="text-muted-foreground"
            onClick={onOpenPanel}
          >
            <PanelRightIcon />
          </TooltipButton>
        )}
      </div>
    </PageHeader>
  );
}

const WorkspacePane = lazy(async () => ({
  default: (await import('./workspace-tabs')).WorkspacePane,
}));

type Panel = 'open' | 'expanded' | 'closed';

export function SessionView({
  sessionId,
  initialSnapshot,
  pane,
  paneWidth,
}: {
  sessionId: string;
  initialSnapshot: Promise<ProjectChatSnapshot>;
  pane: PaneState;
  paneWidth: number | null;
}) {
  const { data: session } = useAgentSession(sessionId);
  const [pullRequests, setPullRequests] = useState<PublishedPullRequest[]>([]);
  useReadReceipt(session);
  const workspace = useWorkspaceTabs(pane.tabs, pane.active);
  const {
    tabs,
    activeId,
    activate,
    open: openTab,
    update: updateTab,
    close: closeTab,
  } = workspace;

  // Defer restored tabs until the first open, then keep their drafts and scrollback.
  const [panel, setPanel] = useState<Panel | null>(pane.open ? 'open' : null);
  const panelOpen =
    tabs.length > 0 && (panel === 'open' || panel === 'expanded');
  const expanded = panelOpen && panel === 'expanded';

  useEffect(() => {
    const saved: string[] = [];
    let active = 0;
    for (const tab of tabs) {
      const value = tabParam(tab);
      if (value === null) {
        continue;
      }
      if (tab.id === activeId) {
        active = saved.length;
      }
      saved.push(value);
    }
    savePaneState(sessionId, { open: panelOpen, tabs: saved, active });
  }, [sessionId, panelOpen, tabs, activeId]);

  const showPanel = useCallback(() => {
    setPanel(expanded ? 'expanded' : 'open');
  }, [expanded]);

  const sideChat =
    tabs.find(tab => tab.id === activeId && tab.kind === 'side-chat') ??
    tabs.findLast(tab => tab.kind === 'side-chat');
  const openTool = useCallback(
    async (kind: ToolTab, options: SideChatOptions = {}) => {
      showPanel();
      if (kind !== 'side-chat') {
        openTab({ kind });
        return;
      }
      if (options.resume && sideChat) {
        activate(sideChat.id);
        return;
      }
      const tabId = openTab({ kind: 'side-chat', title: SIDE_CHAT_TITLE });
      try {
        const chat = await sendJson<{ id: string; title: string }>(
          `/api/projects/${sessionId}/side-chats`,
          'POST',
          {
            resume: options.resume,
            title: options.question?.slice(0, 60),
            branchLabel: options.branchLabel?.slice(0, 300),
          },
          'Could not start a side chat',
        );
        updateTab(tabId, {
          kind: 'side-chat',
          threadId: chat.id,
          title: chat.title,
          pendingQuestion: options.question,
        });
      } catch (error) {
        closeTab(tabId);
        toast.error(errorMessage(error, 'Could not start a side chat'));
      }
    },
    [activate, closeTab, openTab, sessionId, showPanel, sideChat, updateTab],
  );

  const openSubagent = useCallback(
    ({ threadId, name }: { threadId: string; name: string }) => {
      showPanel();
      openTab({ kind: 'subagent', threadId, title: name });
    },
    [openTab, showPanel],
  );
  const subagents = useSubagentsValue(
    sessionId,
    session.subagents,
    openSubagent,
  );

  const lastShell = useRef<string | undefined>(undefined);
  useEffect(() => {
    const active = tabs.find(tab => tab.id === activeId);
    if (active?.kind === 'terminal' && active.terminalId) {
      lastShell.current = active.terminalId;
    }
  }, [tabs, activeId]);

  useHotkeys(
    {
      'mod+p': () => void openTool('files'),
      'ctrl+j': () => {
        const terminal = tabs.find(tab => tab.kind === 'terminal');
        showPanel();
        if (terminal) {
          activate(terminal.id);
        } else {
          openTab({ kind: 'terminal', terminalId: lastShell.current });
        }
      },
      'alt+t': () => void openTool('launcher'),
    },
    { capture: true },
  );

  const chatRef = useRef<ThreadChatHandle | null>(null);
  const sendChatMessage = useCallback(async (text: string) => {
    if (!chatRef.current) {
      throw new Error('Chat is unavailable. Try again once it loads.');
    }
    await chatRef.current.send(text);
  }, []);

  const openPreview = useCallback(
    (url: string, title?: string) => {
      showPanel();
      openTab({ kind: 'browser', preview: { url }, title });
    },
    [openTab, showPanel],
  );
  const chatWorkspace = useMemo(
    () => ({ openPreview, openTool }),
    [openPreview, openTool],
  );

  return (
    <SubagentsProvider value={subagents}>
      <ChatWorkspaceProvider value={chatWorkspace}>
        {tabs.some(tab => tab.kind === 'file' && tab.dirty) && (
          <UnsavedChangesWarning />
        )}
        <div className="@container/split relative flex h-full min-h-0">
          <div
            className={cn(
              'flex min-w-0 flex-1 flex-col',
              panelOpen && (expanded ? 'hidden' : '@max-[780px]/split:hidden'),
            )}
          >
            <SessionHeader
              session={session}
              panelOpen={panelOpen}
              onOpenPanel={() => {
                if (!tabs.length) {
                  openTab({ kind: 'launcher' });
                }
                showPanel();
              }}
              onOpenTool={openTool}
            />

            <div className="relative flex min-h-0 min-w-0 flex-1 flex-col items-center">
              <ChatSessionErrorBoundary>
                <SessionChat
                  projectId={sessionId}
                  initialSnapshot={initialSnapshot}
                  onPulls={setPullRequests}
                  chatRef={chatRef}
                />
              </ChatSessionErrorBoundary>
            </div>
          </div>

          <RightPane
            open={panelOpen}
            expanded={expanded}
            initialWidth={paneWidth}
          >
            {panel && tabs.length > 0 && (
              <Suspense fallback={<PaneSkeleton />}>
                <WorkspacePane
                  session={{ ...session, pullRequests }}
                  workspace={workspace}
                  visible={panelOpen}
                  expanded={expanded}
                  onToggleExpand={() =>
                    setPanel(expanded ? 'open' : 'expanded')
                  }
                  onClose={() => setPanel('closed')}
                  onOpenTool={openTool}
                  onSendChat={sendChatMessage}
                />
              </Suspense>
            )}
          </RightPane>
        </div>
      </ChatWorkspaceProvider>
    </SubagentsProvider>
  );
}

function PaneSkeleton() {
  return (
    <div className="flex h-full flex-col gap-3 p-3">
      <div className="flex gap-2">
        <Skeleton className="h-7 w-28" />
        <Skeleton className="h-7 w-24" />
      </div>
      <Skeleton className="flex-1" />
    </div>
  );
}
