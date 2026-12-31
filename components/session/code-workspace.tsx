'use client';

import dynamic from 'next/dynamic';
import { createContext, useContext, useEffect, useMemo, useState } from 'react';
import {
  ChevronRightIcon,
  FileDiffIcon,
  FileIcon,
  FilesIcon,
  FolderIcon,
  FolderOpenIcon,
  PanelLeftCloseIcon,
  PanelLeftOpenIcon,
  RefreshCwIcon,
  SearchIcon,
} from '@/components/common/contour';

import { FileTypeIcon } from '@/components/common/file-type-icon';
import {
  Keys,
  Shortcut,
  TooltipButton,
} from '@/components/common/tooltip-button';
import { LoadingLines, Placeholder } from '@/components/common/states';
import { MachineUnavailable } from '@/components/session/workspace-panel';
import { Badge } from '@/components/ui/badge';
import {
  Breadcrumb,
  BreadcrumbItem,
  BreadcrumbList,
  BreadcrumbPage,
  BreadcrumbSeparator,
} from '@/components/ui/breadcrumb';
import { DiscardChangesDialog } from '@/components/session/discard-changes-dialog';
import { Button } from '@/components/ui/button';
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from '@/components/ui/collapsible';
import {
  InputGroup,
  InputGroupAddon,
  InputGroupInput,
} from '@/components/ui/input-group';
import {
  Item,
  ItemActions,
  ItemContent,
  ItemGroup,
  ItemMedia,
  ItemTitle,
} from '@/components/ui/item';
import { ScrollArea } from '@/components/ui/scroll-area';
import { Spinner } from '@/components/ui/spinner';
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group';
import {
  type SessionFile,
  useFileSearch,
  useSaveFile,
  useSessionDiff,
  useSessionFile,
  useSessionFiles,
} from '@/hooks/use-sessions';
import { imageMediaType } from '@/lib/assets';
import type { SessionDetails } from '@/lib/sessions/session-types';
import { cn } from '@/lib/utils';

/* Explorer state shared by every Files tab in a session, like one editor window with many tabs. */

type ExplorerState = {
  visible: boolean;
  setVisible: (visible: boolean) => void;
  mode: 'files' | 'search';
  setMode: (mode: 'files' | 'search') => void;
  expanded: Set<string>;
  toggleFolder: (path: string, open: boolean) => void;
  query: string;
  setQuery: (query: string) => void;
};

const ExplorerContext = createContext<ExplorerState | null>(null);

export function ExplorerProvider({ children }: { children: React.ReactNode }) {
  const [visible, setVisible] = useState(true);
  const [mode, setMode] = useState<'files' | 'search'>('files');
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [query, setQuery] = useState('');
  const value = useMemo<ExplorerState>(
    () => ({
      visible,
      setVisible,
      mode,
      setMode,
      expanded,
      query,
      setQuery,
      toggleFolder: (path, open) =>
        setExpanded(current => {
          const next = new Set(current);
          if (open) {
            next.add(path);
          } else {
            next.delete(path);
          }
          return next;
        }),
    }),
    [visible, mode, expanded, query],
  );
  return <ExplorerContext value={value}>{children}</ExplorerContext>;
}

export function useExplorer() {
  const context = useContext(ExplorerContext);
  if (!context) {
    throw new Error('useExplorer must be used inside ExplorerProvider');
  }
  return context;
}

function PathName({ path }: { path: string }) {
  const slash = path.lastIndexOf('/');
  return (
    <>
      <span className="shrink-0">{path.slice(slash + 1)}</span>
      <span className="truncate text-xs text-muted-foreground">
        {path.slice(0, Math.max(0, slash))}
      </span>
    </>
  );
}

const STATUS_STYLE: Record<string, string> = {
  M: 'text-chart-3',
  A: 'text-chart-2',
  U: 'text-chart-2',
  D: 'text-destructive line-through',
};

type TreeNode = {
  name: string;
  path: string;
  children?: Map<string, TreeNode>;
};

function buildTree(paths: string[]) {
  const root: TreeNode = { name: '', path: '', children: new Map() };
  for (const path of paths) {
    let node = root;
    const parts = path.split('/');
    parts.forEach((part, index) => {
      let child = node.children!.get(part);
      if (!child) {
        child = {
          name: part,
          path: parts.slice(0, index + 1).join('/'),
          ...(index === parts.length - 1 ? {} : { children: new Map() }),
        };
        node.children!.set(part, child);
      }
      node = child;
    });
  }
  return root;
}

function sortedChildren(node: TreeNode) {
  return [...node.children!.values()].sort((a, b) =>
    a.children && !b.children
      ? -1
      : !a.children && b.children
        ? 1
        : a.name.localeCompare(b.name),
  );
}

function TreeRow({
  node,
  depth,
  selected,
  status,
  changedFolders,
  onOpen,
}: {
  node: TreeNode;
  depth: number;
  selected?: string;
  status: Record<string, string>;
  changedFolders: Set<string>;
  onOpen: (path: string) => void;
}) {
  const { expanded, toggleFolder } = useExplorer();
  const indent = { paddingLeft: `${depth * 12 + 8}px` };
  const row =
    'h-7 w-full justify-start gap-1.5 rounded-none pr-3 text-sm font-normal';
  if (!node.children) {
    const code = Object.hasOwn(status, node.path)
      ? status[node.path]
      : undefined;
    return (
      <Button
        variant="ghost"
        size="sm"
        style={indent}
        onClick={() => onOpen(node.path)}
        className={cn(
          row,
          'text-muted-foreground',
          selected === node.path && 'bg-accent text-accent-foreground',
          code && STATUS_STYLE[code],
        )}
      >
        <span className="size-3.5 shrink-0" />
        <FileTypeIcon path={node.path} className="opacity-80" />
        <span className="min-w-0 flex-1 truncate text-left">{node.name}</span>
        {code && (
          <span className="font-mono text-xs font-semibold">{code}</span>
        )}
      </Button>
    );
  }
  const open = expanded.has(node.path);
  return (
    <Collapsible
      open={open}
      onOpenChange={next => toggleFolder(node.path, next)}
      className="group/folder"
    >
      <CollapsibleTrigger
        render={
          <Button variant="ghost" size="sm" style={indent} className={row} />
        }
      >
        <ChevronRightIcon className="text-muted-foreground transition-transform group-data-open/folder:rotate-90" />
        {open ? (
          <FolderOpenIcon className="text-muted-foreground" />
        ) : (
          <FolderIcon className="text-muted-foreground" />
        )}
        <span className="min-w-0 flex-1 truncate text-left">{node.name}</span>
        {changedFolders.has(node.path) && (
          <span
            aria-label="Has changes"
            className="size-1.5 shrink-0 rounded-full bg-chart-3"
          />
        )}
      </CollapsibleTrigger>
      <CollapsibleContent>
        {sortedChildren(node).map(child => (
          <TreeRow
            key={child.path}
            node={child}
            depth={depth + 1}
            selected={selected}
            status={status}
            changedFolders={changedFolders}
            onOpen={onOpen}
          />
        ))}
      </CollapsibleContent>
    </Collapsible>
  );
}

function QueryFailure({
  error,
  refetch,
  isFetching,
}: {
  error: Error;
  refetch: () => void;
  isFetching: boolean;
}) {
  return (
    <Placeholder className="h-auto" description={error.message}>
      <Button
        size="sm"
        variant="outline"
        disabled={isFetching}
        onClick={() => refetch()}
      >
        {isFetching && <Spinner />}
        Try again
      </Button>
    </Placeholder>
  );
}

function FileTree({
  session,
  active,
  selected,
  onOpen,
}: {
  session: SessionDetails;
  active: boolean;
  selected?: string;
  onOpen: (path: string) => void;
}) {
  const files = useSessionFiles(session.id, active);
  const tree = useMemo(() => buildTree(files.data?.files ?? []), [files.data]);
  const status = useMemo(() => files.data?.status ?? {}, [files.data]);
  const changedFolders = useMemo(() => {
    const folders = new Set<string>();
    for (const path of Object.keys(status)) {
      const parts = path.split('/');
      for (let index = 1; index < parts.length; index++) {
        folders.add(parts.slice(0, index).join('/'));
      }
    }
    return folders;
  }, [status]);

  if (files.isLoading) {
    return <LoadingLines className="p-3" />;
  }
  if (files.isError) {
    return <QueryFailure {...files} />;
  }
  if (!files.data?.files.length) {
    return (
      <Placeholder
        icon={FolderIcon}
        description="/workspace is empty. Repositories the agent clones show up here."
        className="h-auto flex-1"
      />
    );
  }
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex h-8 shrink-0 items-center justify-between pr-1 pl-3 text-xs font-medium text-muted-foreground">
        workspace
        <TooltipButton
          label="Refresh"
          size="icon-xs"
          onClick={() => void files.refetch()}
        >
          {files.isFetching ? <Spinner /> : <RefreshCwIcon />}
        </TooltipButton>
      </div>
      <ScrollArea className="min-h-0 flex-1">
        <div className="pb-3">
          {sortedChildren(tree).map(node => (
            <TreeRow
              key={node.path}
              node={node}
              depth={0}
              selected={selected}
              status={status}
              changedFolders={changedFolders}
              onOpen={onOpen}
            />
          ))}
        </div>
      </ScrollArea>
    </div>
  );
}

function SearchPanel({
  session,
  active,
  onOpen,
}: {
  session: SessionDetails;
  active: boolean;
  onOpen: (path: string, line?: number) => void;
}) {
  const { query, setQuery } = useExplorer();
  const results = useFileSearch(session.id, query, active);
  const grouped = useMemo(() => {
    const groups = new Map<string, Array<{ line: number; text: string }>>();
    for (const match of results.data?.matches ?? []) {
      const group = groups.get(match.path);
      if (group) {
        group.push(match);
      } else {
        groups.set(match.path, [match]);
      }
    }
    return [...groups];
  }, [results.data]);

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-2">
      <div className="px-2 pt-1">
        <InputGroup className="h-8">
          <InputGroupInput
            autoFocus={active}
            maxLength={200}
            placeholder="Search in files"
            value={query}
            onChange={event => setQuery(event.target.value)}
          />
          <InputGroupAddon>
            {results.isFetching ? <Spinner /> : <SearchIcon />}
          </InputGroupAddon>
        </InputGroup>
      </div>
      <ScrollArea className="min-h-0 flex-1">
        <div className="flex flex-col pb-3 text-sm">
          {active && results.isError && <QueryFailure {...results} />}
          {query.trim().length >= 2 && results.isSuccess && !grouped.length && (
            <Placeholder
              description={`No results for “${query.trim()}”.`}
              className="h-auto py-8"
            />
          )}
          {grouped.map(([path, lines]) => (
            <Collapsible key={path} defaultOpen className="group/result">
              <CollapsibleTrigger
                render={
                  <Button
                    variant="ghost"
                    size="sm"
                    className="h-7 w-full justify-start gap-1.5 rounded-none px-3 text-sm font-normal"
                  />
                }
              >
                <ChevronRightIcon className="text-muted-foreground transition-transform group-data-open/result:rotate-90" />
                <FileTypeIcon path={path} className="text-muted-foreground" />
                <PathName path={path} />
                <Badge variant="secondary" className="ml-auto">
                  {lines.length}
                </Badge>
              </CollapsibleTrigger>
              <CollapsibleContent>
                {lines.map(match => (
                  <Button
                    key={match.line}
                    variant="ghost"
                    size="sm"
                    onClick={() => onOpen(path, match.line)}
                    className="h-6 w-full justify-start gap-2 rounded-none pr-3 pl-8 font-mono text-xs font-normal text-muted-foreground"
                  >
                    <span className="w-8 shrink-0 text-right opacity-60">
                      {match.line}
                    </span>
                    <span className="truncate">{match.text.trim()}</span>
                  </Button>
                ))}
              </CollapsibleContent>
            </Collapsible>
          ))}
          {results.data?.truncated && (
            <p className="px-3 pt-2 text-xs text-muted-foreground">
              Showing the first 500 matches.
            </p>
          )}
        </div>
      </ScrollArea>
    </div>
  );
}

function ExplorerSidebar({
  session,
  active,
  selected,
  onOpen,
  onOpenChanges,
}: {
  session: SessionDetails;
  active: boolean;
  selected?: string;
  onOpen: (path: string, line?: number) => void;
  onOpenChanges: () => void;
}) {
  const { mode, setMode, setVisible } = useExplorer();
  return (
    <div className="flex w-64 shrink-0 flex-col border-r bg-muted/20">
      <div className="flex h-10 shrink-0 items-center gap-1 border-b px-2">
        <ToggleGroup
          size="sm"
          value={[mode]}
          onValueChange={(value: string[]) =>
            value[0] && setMode(value[0] as 'files' | 'search')
          }
        >
          <ToggleGroupItem value="files" aria-label="Explorer">
            <FilesIcon />
          </ToggleGroupItem>
          <ToggleGroupItem value="search" aria-label="Search">
            <SearchIcon />
          </ToggleGroupItem>
        </ToggleGroup>
        <TooltipButton label="Changes" onClick={onOpenChanges}>
          <FileDiffIcon />
        </TooltipButton>
        <TooltipButton
          label="Hide explorer"
          tooltip={<Shortcut label="Hide explorer" hotkey={'mod+shift+\\'} />}
          className="ml-auto"
          onClick={() => setVisible(false)}
        >
          <PanelLeftCloseIcon />
        </TooltipButton>
      </div>
      {mode === 'files' ? (
        <FileTree
          session={session}
          active={active}
          selected={selected}
          onOpen={onOpen}
        />
      ) : (
        <SearchPanel session={session} active={active} onOpen={onOpen} />
      )}
    </div>
  );
}

/* Right side: welcome page with recent changes, or the open file */

function Welcome({
  session,
  active,
  onOpen,
}: {
  session: SessionDetails;
  active: boolean;
  onOpen: (path: string) => void;
}) {
  const diff = useSessionDiff(session.id, active);
  const recent = useMemo(
    () =>
      (diff.data?.repos ?? []).flatMap(repo =>
        repo.files.map(file => ({
          ...file,
          path: repo.repo === '.' ? file.path : `${repo.repo}/${file.path}`,
        })),
      ),
    [diff.data],
  );
  const shortcuts = [
    { label: 'Files', hotkey: 'mod+p' },
    { label: 'Open terminal', hotkey: 'ctrl+j' },
    { label: 'Toggle explorer', hotkey: 'mod+shift+\\' },
    { label: 'Save', hotkey: 'mod+s' },
  ];
  return (
    <ScrollArea className="h-full">
      <div className="mx-auto flex max-w-lg flex-col gap-8 px-6 py-12">
        <section className="flex flex-col gap-2">
          <h3 className="px-3 text-sm font-medium text-muted-foreground">
            Recent changes
          </h3>
          {diff.isError ? (
            <QueryFailure {...diff} />
          ) : recent.length ? (
            <ItemGroup className="gap-0.5">
              {recent.slice(0, 12).map(file => (
                <Item
                  key={file.path}
                  size="xs"
                  render={
                    <button type="button" onClick={() => onOpen(file.path)} />
                  }
                  className="w-full cursor-pointer text-left hover:bg-accent"
                >
                  <ItemMedia variant="icon">
                    <FileTypeIcon path={file.path} />
                  </ItemMedia>
                  <ItemContent className="min-w-0">
                    <ItemTitle className="w-full font-normal">
                      <PathName path={file.path} />
                    </ItemTitle>
                  </ItemContent>
                  <ItemActions className="font-mono text-xs">
                    {file.added > 0 && (
                      <span className="text-chart-2">+{file.added}</span>
                    )}
                    {file.removed > 0 && (
                      <span className="text-destructive">−{file.removed}</span>
                    )}
                  </ItemActions>
                </Item>
              ))}
            </ItemGroup>
          ) : diff.isLoading ? (
            <LoadingLines count={3} className="px-3 py-0" />
          ) : (
            <p className="px-3 text-sm text-muted-foreground">
              No changes yet.
            </p>
          )}
        </section>
        <ItemGroup className="gap-0.5">
          {shortcuts.map(({ label, hotkey }) => (
            <Item key={label} size="xs">
              <ItemContent>
                <ItemTitle className="font-normal text-muted-foreground">
                  {label}
                </ItemTitle>
              </ItemContent>
              <ItemActions>
                <Keys hotkey={hotkey} />
              </ItemActions>
            </Item>
          ))}
        </ItemGroup>
      </div>
    </ScrollArea>
  );
}

const CodeEditor = dynamic(
  () => import('./code-editor').then(module => module.CodeEditor),
  {
    ssr: false,
    loading: () => <LoadingLines count={5} />,
  },
);

function OpenFile({
  session,
  active,
  path,
  reveal,
  onDirtyChange,
}: {
  session: SessionDetails;
  path: string;
  active: boolean;
  reveal?: { line: number };
  onDirtyChange: (dirty: boolean) => void;
}) {
  const isImage = !!imageMediaType(path);
  const running = session.machineState === 'RUNNING';
  const file = useSessionFile(session.id, path, active && running && !isImage);
  const [draft, setDraft] = useState<{
    base: SessionFile;
    content: string;
  } | null>(null);
  const base = draft?.base ?? file.data;
  const save = useSaveFile(session.id);
  const crumbs = path.split('/');
  const dirty = Boolean(draft) || save.isPending;

  useEffect(() => onDirtyChange(dirty), [dirty, onDirtyChange]);

  if (!running && !draft) {
    return <MachineUnavailable session={session} icon={FilesIcon} />;
  }
  const conflict =
    draft && file.data && file.data.revision !== draft.base.revision;

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex h-9 shrink-0 items-center gap-2 border-b px-3">
        <Breadcrumb className="min-w-0">
          <BreadcrumbList className="flex-nowrap text-xs">
            {crumbs.map((crumb, index) => (
              <span key={index} className="contents">
                {index > 0 && <BreadcrumbSeparator />}
                <BreadcrumbItem className="min-w-0">
                  {index === crumbs.length - 1 ? (
                    <BreadcrumbPage className="truncate">
                      {crumb}
                    </BreadcrumbPage>
                  ) : (
                    <span className="truncate">{crumb}</span>
                  )}
                </BreadcrumbItem>
              </span>
            ))}
          </BreadcrumbList>
        </Breadcrumb>
        {conflict && !save.isPending && (
          <DiscardChangesDialog
            path={path}
            reload
            onDiscard={() => setDraft(null)}
          >
            <Button variant="outline" size="sm" className="ml-auto">
              File changed · Reload
            </Button>
          </DiscardChangesDialog>
        )}
        {save.isPending && (
          <Spinner className="ml-auto size-3.5 text-muted-foreground" />
        )}
      </div>
      <div className="min-h-0 flex-1">
        {isImage ? (
          <div className="grid h-full place-items-center overflow-auto bg-[repeating-conic-gradient(var(--muted)_0_25%,transparent_0_50%)] bg-size-[16px_16px] p-6">
            {/* eslint-disable-next-line @next/next/no-img-element -- bytes come from the session machine, not a static asset */}
            <img
              src={`/api/projects/${session.id}/files?raw=1&path=${encodeURIComponent(path)}`}
              alt={path}
              className="max-h-full max-w-full rounded-md shadow-sm"
            />
          </div>
        ) : !base && file.isLoading ? (
          <LoadingLines count={5} />
        ) : !base ? (
          <Placeholder
            icon={FileIcon}
            title="Can’t open this file"
            description={file.error?.message ?? 'Try opening the file again.'}
          />
        ) : (
          <CodeEditor
            path={path}
            reveal={reveal}
            value={draft?.content ?? base.content}
            lineBreak={base.content.match(/\r\n?|\n/)?.[0] ?? '\n'}
            onChange={content => {
              setDraft(
                !save.isPending && content === base.content
                  ? null
                  : { base, content },
              );
            }}
            onSave={content => {
              if (!draft || save.isPending || content === base.content) {
                return;
              }
              save.mutate(
                { ...base, content },
                {
                  onSuccess: saved => {
                    // Keep edits typed while the save was in flight.
                    setDraft(current =>
                      current && current.content !== saved.content
                        ? { ...current, base: saved }
                        : null,
                    );
                  },
                },
              );
            }}
          />
        )}
      </div>
    </div>
  );
}

export function CodeWorkspace({
  session,
  active,
  path,
  reveal,
  onOpenFile,
  onOpenChanges,
  onDirtyChange,
}: {
  session: SessionDetails;
  active: boolean;
  path?: string;
  reveal?: { line: number };
  onOpenFile: (path: string, line?: number) => void;
  onOpenChanges: () => void;
  onDirtyChange: (dirty: boolean) => void;
}) {
  const { visible, setVisible } = useExplorer();

  const running = session.machineState === 'RUNNING';
  if (!running && !path) {
    return <MachineUnavailable session={session} icon={FilesIcon} />;
  }

  return (
    <div className="flex h-full min-h-0">
      {visible ? (
        <ExplorerSidebar
          session={session}
          active={active && running}
          selected={path}
          onOpen={onOpenFile}
          onOpenChanges={onOpenChanges}
        />
      ) : (
        <div className="flex shrink-0 flex-col border-r p-1">
          <TooltipButton
            label="Show explorer"
            side="right"
            onClick={() => setVisible(true)}
          >
            <PanelLeftOpenIcon />
          </TooltipButton>
        </div>
      )}
      <div className="min-w-0 flex-1">
        {path ? (
          <OpenFile
            key={path}
            active={active}
            session={session}
            path={path}
            reveal={reveal}
            onDirtyChange={onDirtyChange}
          />
        ) : (
          <Welcome session={session} active={active} onOpen={onOpenFile} />
        )}
      </div>
    </div>
  );
}
