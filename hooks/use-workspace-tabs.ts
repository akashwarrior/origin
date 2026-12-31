'use client';

import { useCallback, useState } from 'react';

import { randomUuid } from '@/lib/utils';

export type TabKind =
  | 'launcher'
  | 'progress'
  | 'files'
  | 'file'
  | 'changes'
  | 'terminal'
  | 'browser'
  | 'side-chat'
  | 'subagent';

export type WorkspaceTab = {
  id: string;
  kind: TabKind;
  terminalId?: string;
  sideChatId?: string;
  /** For subagent tabs: the subagent's thread. */
  threadId?: string;
  title?: string;
  /** A question to ask as soon as a new side chat opens (from /btw). */
  pendingQuestion?: string;
  /** For file tabs: the /workspace-relative path, a line to reveal, and unsaved edits. */
  path?: string;
  reveal?: { line: number };
  preview?: { url: string };
  dirty?: boolean;
};

type State = { tabs: WorkspaceTab[]; activeId: string | null };

/** Kinds that only ever have one tab; opening one again focuses it. */
const SINGLETONS = new Set<TabKind>([
  'progress',
  'files',
  'changes',
  'browser',
]);

/** A tab as it is saved: `kind` or `kind:ref`. */
export function tabParam(tab: WorkspaceTab) {
  if (tab.kind === 'terminal') {
    return tab.terminalId ? `terminal:${tab.terminalId}` : 'terminal';
  }
  if (tab.kind === 'side-chat') {
    return tab.sideChatId ? `side-chat:${tab.sideChatId}` : null;
  }
  if (tab.kind === 'subagent') {
    return tab.threadId ? `subagent:${tab.threadId}` : null;
  }
  if (tab.kind === 'file') {
    return tab.path ? `file:${tab.path}` : 'files';
  }
  return tab.kind === 'launcher' ? 'new' : tab.kind;
}

function tabFromParam(param: string, id: string): WorkspaceTab | null {
  if (!param) {
    return null;
  }
  const separator = param.indexOf(':');
  const kind = separator < 0 ? param : param.slice(0, separator);
  const ref = separator < 0 ? '' : param.slice(separator + 1);
  switch (kind) {
    case 'new':
      return { id, kind: 'launcher' };
    case 'progress':
    case 'files':
    case 'changes':
    case 'browser':
      return { id, kind };
    case 'terminal':
      return { id, kind: 'terminal', terminalId: ref || undefined };
    case 'side-chat':
      return ref ? { id, kind: 'side-chat', sideChatId: ref } : null;
    case 'subagent':
      return ref ? { id, kind: 'subagent', threadId: ref } : null;
    case 'file':
      return ref ? { id, kind: 'file', path: ref } : { id, kind: 'files' };
    default:
      return null;
  }
}

/** Puts `next` in place of the tab at `index` when there is one, otherwise after the others, and focuses it. */
function place({ tabs }: State, index: number, next: WorkspaceTab): State {
  return {
    tabs:
      index >= 0
        ? tabs.map((tab, at) => (at === index ? next : tab))
        : [...tabs, next],
    activeId: next.id,
  };
}

/**
 * Browser-style tabs for the session's side pane, starting from the ones saved for the session
 * (`lib/workspace-pane.ts`).
 */
export function useWorkspaceTabs(saved: string[], savedActive: number) {
  const [state, setState] = useState<State>(() => {
    // Fixed ids, so the server's render and the browser's agree.
    const tabs = saved.flatMap(
      (param, index) => tabFromParam(param, `saved-${index}`) ?? [],
    );
    return {
      tabs,
      activeId:
        tabs.find(tab => tab.id === `saved-${savedActive}`)?.id ??
        tabs[0]?.id ??
        null,
    };
  });
  const { tabs, activeId } = state;
  const open = useCallback(
    (kind: TabKind, extra: Partial<WorkspaceTab> = {}) => {
      const next: WorkspaceTab = { id: randomUuid(), kind, ...extra };
      setState(current => {
        const existing = current.tabs.find(
          tab =>
            (SINGLETONS.has(kind) && tab.kind === kind) ||
            (extra.sideChatId && tab.sideChatId === extra.sideChatId) ||
            (extra.terminalId && tab.terminalId === extra.terminalId) ||
            (extra.threadId && tab.threadId === extra.threadId),
        );
        if (existing) {
          return {
            tabs: extra.preview
              ? current.tabs.map(tab =>
                  tab.id === existing.id ? { ...tab, ...extra } : tab,
                )
              : current.tabs,
            activeId: existing.id,
          };
        }
        const launcher =
          kind === 'launcher'
            ? -1
            : current.tabs.findIndex(
                tab => tab.id === current.activeId && tab.kind === 'launcher',
              );
        return place(current, launcher, next);
      });
      return next.id;
    },
    [],
  );

  /**
   * Opens a file like an editor does: focus its tab if open, otherwise show it in the current Files
   * tab, unless that tab holds unsaved edits, in which case it gets a new tab.
   */
  const openFile = useCallback((path: string, line?: number) => {
    const reveal = line ? { line } : undefined;
    setState(current => {
      const existing = current.tabs.find(
        tab => tab.kind === 'file' && tab.path === path,
      );
      if (existing) {
        return {
          tabs: reveal
            ? current.tabs.map(tab =>
                tab.id === existing.id ? { ...tab, reveal } : tab,
              )
            : current.tabs,
          activeId: existing.id,
        };
      }
      const reusable = current.tabs.findIndex(
        tab =>
          tab.id === current.activeId &&
          (tab.kind === 'files' ||
            tab.kind === 'launcher' ||
            (tab.kind === 'file' && !tab.dirty)),
      );
      return place(current, reusable, {
        id: randomUuid(),
        kind: 'file',
        path,
        reveal,
      });
    });
  }, []);

  const close = useCallback((id: string) => {
    setState(current => {
      const index = current.tabs.findIndex(tab => tab.id === id);
      const tabs = current.tabs.filter(tab => tab.id !== id);
      return {
        tabs,
        activeId:
          current.activeId === id
            ? ((tabs[index] ?? tabs[index - 1])?.id ?? null)
            : current.activeId,
      };
    });
  }, []);

  const update = useCallback((id: string, patch: Partial<WorkspaceTab>) => {
    setState(current => ({
      ...current,
      tabs: current.tabs.map(tab =>
        tab.id === id ? { ...tab, ...patch } : tab,
      ),
    }));
  }, []);

  const activate = useCallback(
    (id: string) => setState(current => ({ ...current, activeId: id })),
    [],
  );

  return { tabs, activeId, open, openFile, close, update, activate };
}

export type WorkspaceTabs = ReturnType<typeof useWorkspaceTabs>;
