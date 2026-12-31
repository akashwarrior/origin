'use client';

import { sendJson } from '@/lib/queries';
import dynamic from 'next/dynamic';
import { useRouter } from 'next/navigation';
import {
  Suspense,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import {
  ChevronDownIcon,
  FolderOpenIcon,
  ListChecksIcon,
  PanelRightIcon,
  PencilIcon,
  Trash2Icon,
} from '@/components/common/contour';
import { toast } from 'sonner';

import { ChatWorkspaceProvider } from '@/components/chat/chat-messages';
import ChatSessionErrorBoundary from '@/components/chat/error-boundary';
import { PageHeader } from '@/components/shell/page-header';
import { RightPane } from '@/components/session/right-pane';
import { UnsavedChangesWarning } from '@/components/session/unsaved-changes';
import {
  SubagentsProvider,
  useSubagentsValue,
} from '@/components/chat/subagents';
import { TooltipButton } from '@/components/common/tooltip-button';
import {
  SessionChat,
  SessionChatFallback,
  type ThreadChatHandle,
} from '@/components/chat/thread-chat';
import {
  DeleteSessionDialog,
  SessionTitleInput,
  useSessionPower,
} from '@/components/session/session-actions';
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
  tabParam,
  useWorkspaceTabs,
  type TabKind,
} from '@/hooks/use-workspace-tabs';
import {
  SIDE_CHAT_TITLE,
  type ProjectChatMessage,
} from '@/lib/project-chat/protocol';
import type { PublishedPullRequest } from '@/ai/message/data-part';
import type {
  SessionDetails,
  SubagentSummary,
} from '@/lib/sessions/session-types';
import { cn, errorMessage } from '@/lib/utils';
import { savePaneState, type PaneState } from '@/lib/workspace-pane';

function SessionTitle({
  session,
  onOpenTool,
}: {
  session: SessionDetails;
  onOpenTool: (kind: TabKind) => void;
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
  onOpenTool: (kind: TabKind) => void;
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
        {/* While the pane is open, its own header has the close button. */}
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

const WorkspacePane = dynamic(
  () =>
    import('@/components/session/workspace-tabs').then(m => m.WorkspacePane),
  {
    loading: PaneSkeleton,
  },
);

const NO_SUBAGENTS: SubagentSummary[] = [];

export function SessionView({
  sessionId,
  initialMessages,
  pane,
  paneWidth,
}: {
  sessionId: string;
  initialMessages: Promise<ProjectChatMessage[]>;
  /** The pane as it was left (cookies, read by the page). */
  pane: PaneState;
  paneWidth: number | null;
}) {
  const session = useAgentSession(sessionId);
  const [pullRequests, setPullRequests] = useState<PublishedPullRequest[]>([]);
  useReadReceipt(session.data);
  const workspace = useWorkspaceTabs(pane.tabs, pane.active);
  const { tabs, open: openTab, update: updateTab, close: closeTab } = workspace;
  const [panelOpen, setPanelOpen] = useState(pane.open);

  const { activeId } = workspace;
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

  const [expanded, setExpanded] = useState(false);

  const showPanel = useCallback(() => setPanelOpen(true), []);
  const closePanel = useCallback(() => {
    setPanelOpen(false);
    setExpanded(false);
  }, []);

  /** Opens a tool in the pane, creating the side chat first when that is what was asked for. */
  const openTool = useCallback(
    async (
      kind: TabKind,
      options: { question?: string; branchLabel?: string } = {},
    ) => {
      showPanel();
      if (kind !== 'side-chat') {
        openTab(kind);
        return;
      }
      const tabId = openTab('side-chat', { title: SIDE_CHAT_TITLE });
      try {
        const created = await sendJson<{ id: string; title: string }>(
          `/api/projects/${sessionId}/side-chats`,
          'POST',
          {
            ...(options.question && { title: options.question.slice(0, 60) }),
            branchLabel: options.branchLabel?.slice(0, 300),
          },
          'Could not start a side chat',
        );
        updateTab(tabId, {
          sideChatId: created.id,
          title: created.title,
          pendingQuestion: options.question,
        });
      } catch (error) {
        // The tab would wait for a chat that never comes.
        closeTab(tabId);
        toast.error(errorMessage(error, 'Could not start a side chat'));
      }
    },
    [closeTab, openTab, sessionId, showPanel, updateTab],
  );

  // A subagent's link opens its conversation in a tab (an open one is focused).
  const openSubagent = useCallback(
    ({ threadId, name }: { threadId: string; name: string }) => {
      showPanel();
      openTab('subagent', { threadId, title: name });
    },
    [openTab, showPanel],
  );
  const subagents = useSubagentsValue(
    sessionId,
    session.data?.subagents ?? NO_SUBAGENTS,
    openSubagent,
  );

  // The pane is never empty while open: closing its last tab closes it, and opening it with no tabs
  // shows a new tab page.
  const hadTabs = useRef(tabs.length > 0);
  useEffect(() => {
    if (tabs.length === 0 && hadTabs.current) {
      closePanel();
    } else if (panelOpen && tabs.length === 0) {
      openTab('launcher');
    }
    hadTabs.current = tabs.length > 0;
  }, [panelOpen, tabs.length, openTab, closePanel]);

  const lastShell = useRef<string | undefined>(undefined);
  useEffect(() => {
    const active = tabs.find(tab => tab.id === activeId);
    if (active?.kind === 'terminal' && active.terminalId) {
      lastShell.current = active.terminalId;
    }
  }, [tabs, activeId]);

  // Captured, so they work while the terminal or the editor has focus.
  useHotkeys(
    {
      'mod+p': () => void openTool('files'),
      'ctrl+j': () => {
        const terminal = tabs.find(tab => tab.kind === 'terminal');
        showPanel();
        if (terminal) {
          workspace.activate(terminal.id);
        } else {
          openTab('terminal', { terminalId: lastShell.current });
        }
      },
      'alt+t': () => {
        showPanel();
        openTab('launcher');
      },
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
      openTab('browser', { preview: { url }, ...(title && { title }) });
    },
    [openTab, showPanel],
  );
  const chatWorkspace = useMemo(
    () => ({ openPreview, openProgress: () => void openTool('progress') }),
    [openPreview, openTool],
  );

  return (
    <SubagentsProvider value={subagents}>
      <ChatWorkspaceProvider value={chatWorkspace}>
        {tabs.some(tab => tab.dirty) && <UnsavedChangesWarning />}
        <div className="@container/split relative flex h-full min-h-0">
          <div
            className={cn(
              'flex min-w-0 flex-1 flex-col',
              panelOpen && (expanded ? 'hidden' : '@max-[780px]/split:hidden'),
            )}
          >
            {session.data ? (
              <SessionHeader
                session={session.data}
                panelOpen={panelOpen}
                onOpenPanel={showPanel}
                onOpenTool={kind => void openTool(kind)}
              />
            ) : (
              <PageHeader />
            )}

            <div className="relative flex min-h-0 min-w-0 flex-1 flex-col items-center">
              <ChatSessionErrorBoundary>
                <Suspense fallback={<SessionChatFallback />}>
                  <SessionChat
                    projectId={sessionId}
                    initialMessages={initialMessages}
                    onPulls={setPullRequests}
                    chatRef={chatRef}
                    onSideQuestion={(question, branchLabel) =>
                      void openTool('side-chat', { question, branchLabel })
                    }
                  />
                </Suspense>
              </ChatSessionErrorBoundary>
            </div>
          </div>

          <RightPane
            open={panelOpen}
            expanded={expanded}
            initialWidth={paneWidth}
          >
            {!panelOpen && !tabs.length ? null : session.data ? (
              <WorkspacePane
                session={{ ...session.data, pullRequests }}
                workspace={workspace}
                visible={panelOpen}
                expanded={expanded}
                onToggleExpand={() => setExpanded(value => !value)}
                onClose={closePanel}
                onOpenTool={kind => void openTool(kind)}
                onSendChat={sendChatMessage}
              />
            ) : (
              <PaneSkeleton />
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
