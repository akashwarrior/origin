'use client';

import dynamic from 'next/dynamic';
import { Fragment, useEffect, useEffectEvent, useMemo, useState } from 'react';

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
import { LoadingLines, Placeholder } from '@/components/common/states';
import {
  Keys,
  Shortcut,
  TooltipButton,
} from '@/components/common/tooltip-button';
import { Badge } from '@/components/ui/badge';
import {
  Breadcrumb,
  BreadcrumbItem,
  BreadcrumbList,
  BreadcrumbPage,
  BreadcrumbSeparator,
} from '@/components/ui/breadcrumb';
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
import { useHotkeys } from '@/hooks/use-hotkeys';
import {
  type SessionFile,
  useFileSearch,
  useSaveFile,
  useSessionDiff,
  useSessionFile,
  useSessionFiles,
} from '@/hooks/use-sessions';
import { imageMediaType } from '@/lib/assets';
import type { RepoDiff, SessionDetails } from '@/lib/sessions/session-types';
import { cn } from '@/lib/utils';

import { DiscardChangesDialog } from './discard-changes-dialog';
import { MachineUnavailable } from './workspace-panel';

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

interface TreeNode {
  name: string;
  path: string;
  children?: Map<string, TreeNode>;
}

function buildTree(paths: string[]) {
  const root = new Map<string, TreeNode>();
  for (const path of paths) {
    let children = root;
    let prefix = '';
    for (const name of path.split('/')) {
      prefix = prefix ? `${prefix}/${name}` : name;
      let node = children.get(name);
      if (!node) {
        node = { name, path: prefix };
        children.set(name, node);
      }
      if (prefix !== path) {
        node.children ??= new Map();
        children = node.children;
      }
    }
  }
  return root;
}

interface Folders {
  expanded: Set<string>;
  toggleFolder: (path: string, open: boolean) => void;
}

interface TreeProps extends Folders {
  depth: number;
  selected?: string;
  status: Record<string, string>;
  changedFolders: Set<string>;
  onOpen: (path: string) => void;
}

function TreeRows({
  nodes,
  ...props
}: TreeProps & { nodes: Map<string, TreeNode> }) {
  const sorted = useMemo(
    () =>
      [...nodes.values()].sort(
        (a, b) =>
          Number(Boolean(b.children)) - Number(Boolean(a.children)) ||
          a.name.localeCompare(b.name),
      ),
    [nodes],
  );
  return sorted.map(node => <TreeRow key={node.path} node={node} {...props} />);
}

function TreeRow({ node, depth, ...props }: TreeProps & { node: TreeNode }) {
  const { status, selected, changedFolders, onOpen, expanded, toggleFolder } =
    props;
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
        <TreeRows nodes={node.children} depth={depth + 1} {...props} />
      </CollapsibleContent>
    </Collapsible>
  );
}

function QueryFailure({
  query,
}: {
  query: { error: Error; refetch: () => void; isFetching: boolean };
}) {
  const { error, refetch, isFetching } = query;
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
  ...folders
}: Folders & {
  session: SessionDetails;
  active: boolean;
  selected?: string;
  onOpen: (path: string) => void;
}) {
  const files = useSessionFiles(session.id, active);
  const paths = files.data?.files;
  const tree = useMemo(() => buildTree(paths ?? []), [paths]);
  const status = files.data?.status;
  const changedFolders = useMemo(() => {
    const folders = new Set<string>();
    for (const path of Object.keys(status ?? {})) {
      let slash = path.lastIndexOf('/');
      while (slash > 0) {
        folders.add(path.slice(0, slash));
        slash = path.lastIndexOf('/', slash - 1);
      }
    }
    return folders;
  }, [status]);

  if (files.isLoading) {
    return <LoadingLines className="p-3" />;
  }
  if (files.isError) {
    return <QueryFailure query={files} />;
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
          <TreeRows
            {...folders}
            nodes={tree}
            depth={0}
            selected={selected}
            status={files.data.status}
            changedFolders={changedFolders}
            onOpen={onOpen}
          />
        </div>
      </ScrollArea>
    </div>
  );
}

function SearchPanel({
  session,
  active,
  query,
  setQuery,
  onOpen,
}: {
  session: SessionDetails;
  active: boolean;
  onOpen: (path: string, line?: number) => void;
  query: string;
  setQuery: (query: string) => void;
}) {
  const results = useFileSearch(session.id, query, active);
  const grouped = useMemo(
    () => [...Map.groupBy(results.data?.matches ?? [], match => match.path)],
    [results.data],
  );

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
          {active && results.isError && <QueryFailure query={results} />}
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

export function ExplorerSidebar({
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
  const [visible, setVisible] = useState(true);
  const [mode, setMode] = useState<'files' | 'search'>('files');
  const [expanded, setExpanded] = useState(() => new Set<string>());
  const [query, setQuery] = useState('');
  useHotkeys(
    { 'mod+shift+\\': () => setVisible(current => !current) },
    { enabled: active, capture: true },
  );

  function toggleFolder(path: string, open: boolean) {
    setExpanded(current => {
      const next = new Set(current);
      if (open) {
        next.add(path);
      } else {
        next.delete(path);
      }
      return next;
    });
  }

  const running = session.machineState === 'RUNNING';
  if (!active || (!running && !selected)) {
    return null;
  }
  if (!visible) {
    return (
      <div className="flex shrink-0 flex-col border-r p-1">
        <TooltipButton
          label="Show explorer"
          side="right"
          onClick={() => setVisible(true)}
        >
          <PanelLeftOpenIcon />
        </TooltipButton>
      </div>
    );
  }

  return (
    <div className="flex w-64 shrink-0 flex-col border-r bg-muted/20">
      <div className="flex h-10 shrink-0 items-center gap-1 border-b px-2">
        <ToggleGroup
          size="sm"
          value={[mode]}
          onValueChange={([next]) => {
            if (next === 'files' || next === 'search') {
              setMode(next);
            }
          }}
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
          active={running}
          expanded={expanded}
          toggleFolder={toggleFolder}
          selected={selected}
          onOpen={onOpen}
        />
      ) : (
        <SearchPanel
          session={session}
          active={running}
          query={query}
          setQuery={setQuery}
          onOpen={onOpen}
        />
      )}
    </div>
  );
}

const RECENT_FILE_LIMIT = 12;
const SHORTCUTS = [
  { label: 'Files', hotkey: 'mod+p' },
  { label: 'Open terminal', hotkey: 'ctrl+j' },
  { label: 'Toggle explorer', hotkey: 'mod+shift+\\' },
  { label: 'Save', hotkey: 'mod+s' },
];

export function FilesTab({
  session,
  active,
  onOpen,
}: {
  session: SessionDetails;
  active: boolean;
  onOpen: (path: string) => void;
}) {
  const running = session.machineState === 'RUNNING';
  const diff = useSessionDiff(session.id, active && running);
  if (!running) {
    return <MachineUnavailable session={session} icon={FilesIcon} />;
  }
  const recent: RepoDiff['files'] = [];
  for (const { repo, files } of diff.data?.repos ?? []) {
    for (const file of files.slice(0, RECENT_FILE_LIMIT - recent.length)) {
      const path = repo === '.' ? file.path : `${repo}/${file.path}`;
      recent.push({ ...file, path });
    }
    if (recent.length === RECENT_FILE_LIMIT) {
      break;
    }
  }
  return (
    <ScrollArea className="h-full">
      <div className="mx-auto flex max-w-lg flex-col gap-8 px-6 py-12">
        <section className="flex flex-col gap-2">
          <h3 className="px-3 text-sm font-medium text-muted-foreground">
            Recent changes
          </h3>
          {diff.isError ? (
            <QueryFailure query={diff} />
          ) : recent.length ? (
            <ItemGroup className="gap-0.5">
              {recent.map(file => (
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
          {SHORTCUTS.map(({ label, hotkey }) => (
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

export function FileTab({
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

  const reportDirty = useEffectEvent(onDirtyChange);
  useEffect(() => {
    reportDirty(dirty);
  }, [dirty]);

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
              <Fragment key={index}>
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
              </Fragment>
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
