import { MessageCircleIcon, type LucideIcon } from 'lucide-react';

import {
  FileDiffIcon,
  FolderTreeIcon,
  GlobeIcon,
  ListChecksIcon,
  MonitorIcon,
  SquareTerminalIcon,
} from '@/components/common/contour';
import type { ToolTab } from '@/hooks/use-workspace-tabs';
import { SIDE_CHAT_TITLE } from '@/lib/project-chat/protocol';

export type ToolKind = Exclude<ToolTab, 'launcher'>;

export interface SideChatOptions {
  resume?: boolean;
  question?: string;
  branchLabel?: string;
}

interface Tool {
  label: string;
  description: string;
  icon: LucideIcon;
  hotkey?: string;
  keywords: string[];
}

export const TOOLS: Record<ToolKind, Tool> = {
  desktop: {
    description: 'Watch the live desktop',
    label: 'Desktop',
    icon: MonitorIcon,
    keywords: ['computer', 'watch', 'screen', 'view only'],
  },
  progress: {
    description: 'View the agent’s progress',
    label: 'Progress',
    icon: ListChecksIcon,
    keywords: ['plan', 'tasks', 'agent'],
  },
  files: {
    description: 'Browse workspace files',
    label: 'Files',
    icon: FolderTreeIcon,
    hotkey: 'mod+p',
    keywords: ['workspace', 'explorer', 'code'],
  },
  browser: {
    description: 'Open the browser',
    label: 'Browser',
    icon: GlobeIcon,
    keywords: ['preview', 'inspect', 'app'],
  },
  changes: {
    description: 'Review file changes',
    label: 'Changes',
    icon: FileDiffIcon,
    keywords: ['git', 'diff', 'repository'],
  },
  terminal: {
    description: 'Start a new terminal',
    label: 'New terminal',
    icon: SquareTerminalIcon,
    hotkey: 'ctrl+j',
    keywords: ['shell', 'bash', 'command'],
  },
  'side-chat': {
    description: 'Open side chat',
    label: SIDE_CHAT_TITLE,
    icon: MessageCircleIcon,
    keywords: ['ask', 'question'],
  },
};

export const TOOL_KINDS = Object.keys(TOOLS) as ToolKind[];
