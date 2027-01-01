'use client';

import { useCallback, useState } from 'react';

import { randomUuid } from '@/lib/utils';

type Tab =
  | { kind: 'launcher' | 'progress' | 'files' | 'changes' | 'desktop' }
  | { kind: 'file'; path: string; reveal?: { line: number }; dirty?: boolean }
  | { kind: 'terminal'; terminalId?: string }
  | { kind: 'browser'; preview?: { url: string }; title?: string }
  | { kind: 'subagent'; threadId: string; title?: string }
  | {
      kind: 'side-chat';
      threadId?: string;
      title?: string;
      pendingQuestion?: string;
    };

export type WorkspaceTab = Tab & { id: string };
export type ToolTab = Exclude<Tab['kind'], 'file' | 'subagent'>;

interface State {
  tabs: WorkspaceTab[];
  activeId: string | null;
}

export function tabParam(tab: WorkspaceTab) {
  switch (tab.kind) {
    case 'launcher':
      return 'new';
    case 'terminal':
      return tab.terminalId ? `terminal:${tab.terminalId}` : 'terminal';
    case 'side-chat':
    case 'subagent':
      return tab.threadId ? `${tab.kind}:${tab.threadId}` : null;
    case 'file':
      return `file:${tab.path}`;
    default:
      return tab.kind;
  }
}

function tabFromParam(param: string, id: string): WorkspaceTab | null {
  const [kind, ...parts] = param.split(':');
  const ref = parts.join(':');
  switch (kind) {
    case 'new':
      return { id, kind: 'launcher' };
    case 'progress':
    case 'files':
    case 'changes':
    case 'browser':
    case 'desktop':
      return { id, kind };
    case 'terminal':
      return { id, kind: 'terminal', terminalId: ref || undefined };
    case 'side-chat':
    case 'subagent':
      return ref ? { id, kind, threadId: ref } : null;
    case 'file':
      return ref ? { id, kind, path: ref } : null;
    default:
      return null;
  }
}

function openTab(state: State, next: WorkspaceTab): State {
  const { tabs, activeId } = state;
  // A launcher or a shell without a terminal ID always opens a new tab.
  const key = tabParam(next);
  if (key && key !== 'new' && key !== 'terminal') {
    const index = tabs.findIndex(tab => tabParam(tab) === key);
    if (index >= 0) {
      const tab = tabs[index];
      if (
        (next.kind === 'file' && next.reveal) ||
        (next.kind === 'browser' && next.preview)
      ) {
        return {
          tabs: tabs.with(index, { ...tab, ...next, id: tab.id }),
          activeId: tab.id,
        };
      }
      return tab.id === activeId ? state : { tabs, activeId: tab.id };
    }
  }

  const index = tabs.findIndex(tab => tab.id === activeId);
  const active = tabs[index];
  const replaceLauncher =
    active?.kind === 'launcher' && next.kind !== 'launcher';
  const replaceFile =
    next.kind === 'file' &&
    (active?.kind === 'files' || (active?.kind === 'file' && !active.dirty));
  return {
    tabs:
      replaceLauncher || replaceFile ? tabs.with(index, next) : [...tabs, next],
    activeId: next.id,
  };
}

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
  const open = useCallback((options: Tab) => {
    const tab = { id: randomUuid(), ...options };
    setState(current => openTab(current, tab));
    return tab.id;
  }, []);

  const openFile = useCallback(
    (path: string, line?: number) => {
      open({ kind: 'file', path, reveal: line ? { line } : undefined });
    },
    [open],
  );

  const close = useCallback((id: string) => {
    setState(current => {
      const index = current.tabs.findIndex(tab => tab.id === id);
      if (index < 0) {
        return current;
      }
      const tabs = current.tabs.toSpliced(index, 1);
      return {
        tabs,
        activeId:
          current.activeId === id
            ? (tabs[index]?.id ?? tabs[index - 1]?.id ?? null)
            : current.activeId,
      };
    });
  }, []);

  const update = useCallback((id: string, patch: Tab) => {
    setState(current => ({
      ...current,
      tabs: current.tabs.map(tab =>
        tab.id === id && tab.kind === patch.kind ? { ...tab, ...patch } : tab,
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
