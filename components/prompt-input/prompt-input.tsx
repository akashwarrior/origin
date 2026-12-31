'use client';

import Image from 'next/image';
import { atom, useAtom } from 'jotai';
import * as React from 'react';
import {
  ArrowUpIcon,
  FileTextIcon,
  MicIcon,
  PaperclipIcon,
  PlusIcon,
  RefreshCwIcon,
  SquareIcon,
  XIcon,
} from 'lucide-react';
import { cn } from '@/lib/utils';

import type { ReplyTo } from '@/ai/message/metadata';
import {
  CHAT_ATTACHMENT_ACCEPT,
  MAX_CHAT_ATTACHMENTS_SIZE,
} from '@/lib/assets';
import { morphHeight } from '@/lib/motion';

import {
  Attachment,
  AttachmentAction,
  AttachmentActions,
  AttachmentContent,
  AttachmentDescription,
  AttachmentGroup,
  AttachmentMedia,
  AttachmentTitle,
  AttachmentTrigger,
} from '@/components/ui/attachment';
import { Keys } from '@/components/common/tooltip-button';
import { ScrollArea } from '@/components/ui/scroll-area';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import {
  Command,
  CommandGroup,
  CommandItem,
  CommandList,
} from '@/components/ui/command';
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from '@/components/ui/tooltip';

import { haptic } from './haptics';
import { formatBytes, insertText, isComposing } from './text';
import {
  usePromptFiles,
  type PromptFile,
  type PromptFileOptions,
} from './use-prompt-files';

type PromptStatus = 'ready' | 'submitted' | 'streaming' | 'error';

type PromptMessage = {
  text: string;
  files: PromptFile[];
  replyTo?: ReplyTo;
};

type QueuedMessage = PromptMessage & { id: string; failed?: boolean };

// A side chat can be closed and reopened while its messages are waiting.
const queuesAtom = atom<Record<string, QueuedMessage[]>>({});
const emptyQueue: QueuedMessage[] = [];

/**
 * A `/` command. Typing `/` at the start of the message lists them; sending `/name args` runs `run`
 * instead of sending, or sends what `expand` makes of the arguments.
 */
type PromptCommand = {
  name: string;
  description: string;
  icon?: React.ComponentType<{ className?: string }>;
  /** What goes after the name, shown in the menu ("question"); without one, picking it runs it at once. */
  argument?: string;
  run?: (args: string) => void;
  expand?: (args: string) => string;
};

/** The command a message starts with, and the text after it. */
function matchCommand(commands: PromptCommand[] | undefined, text: string) {
  const match = commands?.length
    ? text.match(/^\/([\w-]+)(?:\s+([\s\S]*))?$/)
    : null;
  const command = match && commands!.find(entry => entry.name === match[1]);
  return command ? { command, args: match![2]?.trim() ?? '' } : null;
}

// Chat keeps the original controls. Other composers can supply their own artwork.
const chatIcons = {
  ArrowUpIcon,
  FileTextIcon,
  MicIcon,
  PaperclipIcon,
  PlusIcon,
  RefreshCwIcon,
  SquareIcon,
  XIcon,
};

/** Longer pastes become a text attachment instead of filling the field. */
const PASTE_LIMIT = 5000;

type PromptInputContextValue = {
  icons: typeof chatIcons;
  text: string;
  setText: (value: string) => void;
  textareaRef: React.RefObject<HTMLTextAreaElement | null>;
  groupRef: React.RefObject<HTMLDivElement | null>;
  busy: boolean;
  disabled: boolean;
  maxLength?: number;
  files: PromptFile[];
  addFiles: (files: File[], extra?: { pasted?: string }) => void;
  removeFile: (id: string) => void;
  retryFile: (id: string) => void;
  openFileDialog: () => void;
  queue: QueuedMessage[];
  removeQueued: (id: string) => void;
  sendQueuedNow: (id: string) => void;
  submit: () => void;
  stop?: () => void;
  dragging: boolean;
  globalDrop: boolean;
  announce: (message: string) => void;
  hintId: string;
  coarse: boolean;
  canSubmit: boolean;
  blockedReason: string | null;
  commands?: PromptCommand[];
  /** Runs a command now (picked from the menu without arguments, or sent). */
  runCommand: (command: PromptCommand, args: string) => void;
};

const PromptInputContext = React.createContext<PromptInputContextValue | null>(
  null,
);

function usePromptInput(part = 'usePromptInput') {
  const context = React.useContext(PromptInputContext);
  if (!context) {
    throw new Error(`${part} must be used within <PromptInput>.`);
  }
  return context;
}

function subscribeCoarse(callback: () => void) {
  if (typeof window.matchMedia !== 'function') {
    return () => {};
  }
  const query = window.matchMedia('(pointer: coarse)');
  query.addEventListener('change', callback);
  return () => query.removeEventListener('change', callback);
}

function readCoarse() {
  return (
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(pointer: coarse)').matches
  );
}

function useCoarsePointer() {
  return React.useSyncExternalStore(subscribeCoarse, readCoarse, () => false);
}

function hasFiles(event: DragEvent | React.DragEvent) {
  return Array.from(event.dataTransfer?.types ?? []).includes('Files');
}

function readDraft(key: string) {
  try {
    return window.localStorage.getItem(`prompt-draft:${key}`) ?? '';
  } catch {
    return '';
  }
}

function writeDraft(key: string, value: string) {
  try {
    if (value) {
      window.localStorage.setItem(`prompt-draft:${key}`, value);
    } else {
      window.localStorage.removeItem(`prompt-draft:${key}`);
    }
  } catch {}
}

function usePromptDraft(key: string) {
  const [text, update] = React.useState('');
  const pending = React.useRef<{ timer: number; value: string } | null>(null);
  const flush = React.useCallback(() => {
    if (!pending.current) {
      return;
    }
    window.clearTimeout(pending.current.timer);
    writeDraft(key, pending.current.value);
    pending.current = null;
  }, [key]);

  React.useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- localStorage is only available after hydration.
    update(readDraft(key));
    window.addEventListener('pagehide', flush);
    return () => {
      window.removeEventListener('pagehide', flush);
      flush();
    };
  }, [key, flush]);

  const setText = React.useCallback(
    (value: string) => {
      update(value);
      window.clearTimeout(pending.current?.timer);
      if (value) {
        pending.current = { value, timer: window.setTimeout(flush, 400) };
      } else {
        pending.current = null;
        writeDraft(key, '');
      }
    },
    [key, flush],
  );

  return [text, setText] as const;
}

let queued = 0;

type PromptInputProps = Omit<
  React.ComponentProps<'form'>,
  'onSubmit' | 'value'
> &
  Omit<PromptFileOptions, 'onReject'> & {
    onSubmit: (message: PromptMessage) => Promise<void>;
    icons?: typeof chatIcons;
    status?: PromptStatus;
    onStop?: () => void;
    maxLength?: number;
    draftKey: string;
    globalDrop?: boolean;
    disabled?: boolean;
    commands?: PromptCommand[];
    replyTo?: ReplyTo | null;
    setReplyTo?: (reply: ReplyTo | null) => void;
  };

function PromptInput({
  icons = chatIcons,
  onSubmit,
  status = 'ready',
  onStop,
  maxLength,
  draftKey,
  globalDrop = false,
  disabled = false,
  commands,
  replyTo,
  setReplyTo,
  maxFiles,
  maxFileSize,
  upload,
  className,
  children,
  ...props
}: PromptInputProps) {
  const [text, setText] = usePromptDraft(draftKey);
  const coarse = useCoarsePointer();
  const [queues, setQueues] = useAtom(queuesAtom);
  const queue = queues[draftKey] ?? emptyQueue;
  const setQueue = React.useCallback(
    (update: (list: QueuedMessage[]) => QueuedMessage[]) => {
      setQueues(current => {
        const next = { ...current };
        const list = update(current[draftKey] ?? emptyQueue);
        if (list.length) {
          next[draftKey] = list;
        } else {
          delete next[draftKey];
        }
        return next;
      });
    },
    [draftKey, setQueues],
  );
  const [dragging, setDragging] = React.useState(false);
  const [announcement, setAnnouncement] = React.useState('');
  const textareaRef = React.useRef<HTMLTextAreaElement | null>(null);
  const groupRef = React.useRef<HTMLDivElement | null>(null);
  const inputRef = React.useRef<HTMLInputElement>(null);
  const dragDepth = React.useRef(0);
  const hintId = React.useId();
  const busy = status === 'submitted' || status === 'streaming';

  const announce = React.useCallback((message: string) => {
    setAnnouncement(current => (current === message ? `${message} ` : message));
  }, []);

  const files = usePromptFiles({
    maxFiles,
    maxFileSize,
    upload,
    onReject: (file, reason) =>
      announce(`${file.name || 'File'} not added. ${reason}.`),
  });

  const addFiles = React.useCallback(
    (incoming: File[], extra?: { pasted?: string }) => {
      if (incoming.length === 0) {
        return;
      }
      const { accepted } = files.add(incoming, extra);
      if (accepted.length > 0) {
        announce(
          extra?.pasted !== undefined
            ? 'Long paste added as an attachment'
            : `${accepted.length} ${accepted.length === 1 ? 'file' : 'files'} attached`,
        );
      }
    },
    [files, announce],
  );

  const currentReply = React.useRef(replyTo);
  React.useLayoutEffect(() => {
    currentReply.current = replyTo;
  }, [replyTo]);

  const delivering = React.useRef(false);
  const deliver = React.useCallback(
    async (message: PromptMessage) => {
      delivering.current = true;
      announce('Sending message');
      try {
        await onSubmit(message);
        announce('Message sent');
        haptic('success');
      } catch {
        // Keep edits made while this message was in flight separate from a rejected reply.
        const field = textareaRef.current;
        if (
          field &&
          !field.value &&
          !currentReply.current &&
          files.restore(message.files)
        ) {
          setText(message.text);
          setReplyTo?.(message.replyTo ?? null);
          announce('Couldn’t send. Your message is back in the box.');
        } else if (onStop) {
          const item = { ...message, id: `queued-${++queued}`, failed: true };
          setQueue(list => [item, ...list]);
          announce('Couldn’t send. Retry the message above your draft.');
        } else {
          writeDraft(draftKey, message.text);
        }
      } finally {
        delivering.current = false;
      }
    },
    [
      announce,
      draftKey,
      files,
      onStop,
      onSubmit,
      setQueue,
      setReplyTo,
      setText,
    ],
  );

  // Once the reply finishes, the next queued message goes out.
  React.useEffect(() => {
    const first = queue[0];
    if (busy || disabled || delivering.current || !first || first.failed) {
      return;
    }
    setQueue(list => list.filter(item => item.id !== first.id));
    void deliver(first);
  }, [busy, disabled, queue, setQueue, deliver]);

  const uploading = files.files.some(file => file.state === 'uploading');
  const failed = files.files.some(
    file => file.state === 'error' && file.retryable,
  );
  const ready = files.files.filter(file => file.state === 'done');
  const over = maxLength !== undefined && text.length > maxLength;
  const empty = !text.trim() && ready.length === 0;
  const attachmentError =
    ready.reduce((sum, entry) => sum + entry.size, 0) >
    MAX_CHAT_ATTACHMENTS_SIZE
      ? `Attachments can add up to ${formatBytes(MAX_CHAT_ATTACHMENTS_SIZE)}`
      : null;
  const blockedReason = over
    ? `Your message is over ${maxLength!.toLocaleString()} characters`
    : uploading
      ? 'Waiting for files to finish uploading'
      : failed
        ? 'Retry or remove the files that didn’t upload'
        : attachmentError;
  const canSubmit = !disabled && !empty && !blockedReason;

  // A command runs whether or not the agent is busy (a side question doesn't wait).
  const runCommand = React.useCallback(
    (command: PromptCommand, args: string) => {
      setText('');
      command.run?.(args);
      textareaRef.current?.focus();
    },
    [setText],
  );

  const submit = React.useCallback(() => {
    const field = textareaRef.current;
    if (!canSubmit || (!busy && delivering.current)) {
      field?.focus();
      if (blockedReason) {
        announce(blockedReason);
      }
      return;
    }
    haptic('tap');
    const invoked = matchCommand(commands, text.trim());
    if (invoked?.command.run) {
      runCommand(invoked.command, invoked.args);
      return;
    }
    const message: PromptMessage = {
      text:
        invoked?.command.expand && invoked.args
          ? invoked.command.expand(invoked.args)
          : text.trim(),
      files: files.take(),
      replyTo: replyTo ?? undefined,
    };
    setReplyTo?.(null);
    setText('');
    if (busy) {
      const item = { ...message, id: `queued-${++queued}` };
      setQueue(list => [...list, item]);
      announce('Message queued. It sends when the reply finishes.');
    } else {
      void deliver(message);
    }
    field?.focus();
  }, [
    canSubmit,
    blockedReason,
    commands,
    runCommand,
    text,
    files,
    busy,
    setText,
    deliver,
    announce,
    setQueue,
    replyTo,
    setReplyTo,
  ]);

  const stop = React.useMemo(
    () =>
      onStop
        ? () => {
            haptic('tap');
            onStop();
            announce('Stop requested');
            textareaRef.current?.focus();
          }
        : undefined,
    [onStop, announce],
  );

  const sendQueuedNow = React.useCallback(
    (id: string) => {
      setQueue(list => {
        const item = list.find(entry => entry.id === id);
        return item
          ? [
              { ...item, failed: false },
              ...list.filter(entry => entry.id !== id),
            ]
          : list;
      });
      if (busy) {
        onStop?.();
      }
    },
    [busy, onStop, setQueue],
  );

  React.useEffect(() => {
    if (!globalDrop || disabled) {
      return;
    }
    let depth = 0;
    const enter = (event: DragEvent) => {
      if (!hasFiles(event)) {
        return;
      }
      depth++;
      setDragging(true);
    };
    const over = (event: DragEvent) => {
      if (hasFiles(event)) {
        event.preventDefault();
      }
    };
    const leave = (event: DragEvent) => {
      if (!hasFiles(event)) {
        return;
      }
      depth = Math.max(0, depth - 1);
      if (depth === 0) {
        setDragging(false);
      }
    };
    const drop = (event: DragEvent) => {
      if (!hasFiles(event)) {
        return;
      }
      event.preventDefault();
      depth = 0;
      setDragging(false);
      addFiles(Array.from(event.dataTransfer?.files ?? []));
      textareaRef.current?.focus();
    };
    window.addEventListener('dragenter', enter);
    window.addEventListener('dragover', over);
    window.addEventListener('dragleave', leave);
    window.addEventListener('drop', drop);
    return () => {
      window.removeEventListener('dragenter', enter);
      window.removeEventListener('dragover', over);
      window.removeEventListener('dragleave', leave);
      window.removeEventListener('drop', drop);
    };
  }, [globalDrop, disabled, addFiles]);

  const context: PromptInputContextValue = {
    icons,
    text,
    setText,
    textareaRef,
    groupRef,
    busy,
    disabled,
    maxLength,
    files: files.files,
    addFiles,
    removeFile: files.remove,
    retryFile: files.retry,
    openFileDialog: () => inputRef.current?.click(),
    queue,
    removeQueued: id => setQueue(list => list.filter(item => item.id !== id)),
    sendQueuedNow,
    submit,
    stop,
    dragging,
    globalDrop,
    announce,
    hintId,
    coarse,
    canSubmit,
    blockedReason,
    commands,
    runCommand,
  };

  return (
    <PromptInputContext.Provider value={context}>
      <form
        data-slot="prompt-input"
        data-status={status}
        className={cn(
          'relative flex min-w-0 flex-col gap-2 [--composer-radius:var(--radius-xl)] [--composer-radius-inner:calc(var(--composer-radius)-1px)] [--composer-radius-outer:calc(var(--composer-radius)+--spacing(1.5))]',
          className,
        )}
        onSubmit={event => {
          event.preventDefault();
          submit();
        }}
        onDragEnter={event => {
          if (globalDrop || disabled || !hasFiles(event)) {
            return;
          }
          dragDepth.current++;
          setDragging(true);
        }}
        onDragOver={event => {
          if (!globalDrop && hasFiles(event)) {
            event.preventDefault();
          }
        }}
        onDragLeave={event => {
          if (globalDrop || !hasFiles(event)) {
            return;
          }
          dragDepth.current = Math.max(0, dragDepth.current - 1);
          if (dragDepth.current === 0) {
            setDragging(false);
          }
        }}
        onDrop={event => {
          if (globalDrop || disabled || !hasFiles(event)) {
            return;
          }
          event.preventDefault();
          dragDepth.current = 0;
          setDragging(false);
          addFiles(Array.from(event.dataTransfer.files));
          textareaRef.current?.focus();
        }}
        {...props}
      >
        {children}
        <input
          ref={inputRef}
          type="file"
          multiple
          accept={CHAT_ATTACHMENT_ACCEPT}
          tabIndex={-1}
          aria-hidden="true"
          className="hidden"
          onChange={event => {
            addFiles(Array.from(event.currentTarget.files ?? []));
            event.currentTarget.value = '';
            textareaRef.current?.focus();
          }}
        />
        <span id={hintId} className="hidden">
          {coarse
            ? 'Press Control or Command plus Enter to send and Enter for a new line.'
            : 'Press Enter to send and Shift Enter for a new line.'}
        </span>
        <span role="status" className="sr-only">
          {announcement}
        </span>
        {globalDrop && dragging ? (
          <div
            aria-hidden="true"
            className="pointer-events-none fixed inset-0 z-50 flex items-center justify-center bg-background/80 backdrop-blur-sm motion-safe:animate-in motion-safe:animation-duration-150 motion-safe:fade-in-0"
          >
            <div className="flex flex-col items-center gap-2 rounded-2xl border-2 border-dashed border-ring px-10 py-8 text-sm text-muted-foreground">
              <icons.PaperclipIcon className="size-6 text-foreground" />
              Drop files to attach
            </div>
          </div>
        ) : null}
      </form>
    </PromptInputContext.Provider>
  );
}

function PromptInputBody({
  className,
  children,
  onMouseDown,
  ...props
}: React.ComponentProps<'div'>) {
  const context = usePromptInput('PromptInputBody');
  const { groupRef } = context;
  const setRef = React.useCallback(
    (node: HTMLDivElement | null) => {
      groupRef.current = node;
      const cleanup = node ? morphHeight(node) : undefined;
      return () => {
        groupRef.current = null;
        cleanup?.();
      };
    },
    [groupRef],
  );

  return (
    <div
      ref={setRef}
      data-slot="prompt-input-body"
      data-disabled={context.disabled ? '' : undefined}
      className={cn(
        'group/composer border relative flex min-w-0 cursor-text flex-wrap items-center gap-1 rounded-(--composer-radius) bg-background p-1.5 transition-shadow duration-150 ease-out data-morphing:overflow-clip motion-reduce:transition-none dark:bg-input/30 forced-colors:border data-disabled:cursor-not-allowed data-disabled:opacity-50',
        className,
      )}
      onMouseDown={event => {
        onMouseDown?.(event);
        const target = event.target as HTMLElement;
        if (
          event.defaultPrevented ||
          target.closest(
            'button, a, input, textarea, [role=button], [tabindex]',
          )
        ) {
          return;
        }
        event.preventDefault();
        context.textareaRef.current?.focus();
      }}
      {...props}
    >
      {children}

      {context.dragging && !context.globalDrop ? (
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 z-10 flex items-center justify-center gap-2 rounded-(--composer-radius) border-2 border-dashed border-ring bg-background/90 text-sm text-muted-foreground motion-safe:animate-in motion-safe:animation-duration-150 motion-safe:fade-in-0"
        >
          <context.icons.PaperclipIcon className="size-4 text-foreground" />
          Drop files to attach
        </div>
      ) : null}
    </div>
  );
}

function PromptInputTextarea({
  className,
  autoFocus,
  onKeyDown,
  onPaste,
  ...props
}: React.ComponentProps<'textarea'>) {
  const context = usePromptInput('PromptInputTextarea');
  const { textareaRef, text, coarse } = context;

  React.useEffect(() => {
    if (autoFocus && !readCoarse()) {
      textareaRef.current?.focus({ preventScroll: true });
    }
  }, [autoFocus, textareaRef]);

  // The `/` menu: open while the message is a command name being typed, until Escape closes it.
  const [highlight, setHighlight] = React.useState(0);
  const [dismissed, setDismissed] = React.useState<string | null>(null);
  const query = context.commands?.length
    ? text.match(/^\/([\w-]*)$/)?.[1]
    : undefined;
  const matches =
    query === undefined || dismissed === text
      ? []
      : context.commands!.filter(command =>
          command.name.startsWith(query.toLowerCase()),
        );
  const active = matches[Math.min(highlight, matches.length - 1)];
  const pick = (command: PromptCommand) => {
    if (command.run && !command.argument) {
      return context.runCommand(command, '');
    }
    context.setText(`/${command.name} `);
    textareaRef.current?.focus();
  };

  return (
    <>
      {matches.length > 0 && (
        <Command
          value={active?.name}
          shouldFilter={false}
          className="absolute bottom-full left-0 z-20 mb-2 h-auto w-80 max-w-full rounded-lg border bg-popover p-1 shadow-md"
        >
          <CommandList>
            <CommandGroup heading="Commands">
              {matches.map(command => {
                const Icon = command.icon;
                return (
                  <CommandItem
                    key={command.name}
                    value={command.name}
                    onMouseDown={event => event.preventDefault()}
                    onMouseMove={() => setHighlight(matches.indexOf(command))}
                    onSelect={() => pick(command)}
                  >
                    {Icon && <Icon />}
                    <span className="shrink-0">/{command.name}</span>
                    {command.argument && (
                      <span className="shrink-0 text-muted-foreground">
                        {command.argument}
                      </span>
                    )}
                    <span className="min-w-0 truncate text-xs text-muted-foreground">
                      {command.description}
                    </span>
                  </CommandItem>
                );
              })}
            </CommandGroup>
          </CommandList>
        </Command>
      )}
      <textarea
        ref={textareaRef}
        data-slot="prompt-input-textarea"
        name="message"
        value={text}
        disabled={context.disabled}
        dir="auto"
        rows={1}
        enterKeyHint={coarse ? 'enter' : 'send'}
        autoComplete="off"
        autoCapitalize="sentences"
        spellCheck
        aria-label={props['aria-label'] ?? 'Message'}
        aria-describedby={context.hintId}
        aria-invalid={
          context.maxLength !== undefined && text.length > context.maxLength
            ? true
            : undefined
        }
        className={cn(
          'order-1 group-data-dictating/composer:invisible field-sizing-content max-h-52 min-h-9 min-w-0 flex-1 basis-full resize-none bg-transparent px-1.5 pt-1 pb-1.5 text-base text-foreground outline-none placeholder:text-muted-foreground disabled:cursor-not-allowed placeholder:line-clamp-1 placeholder:truncate',
          className,
        )}
        onChange={event => {
          context.setText(event.currentTarget.value);
          setHighlight(0);
          setDismissed(null);
        }}
        onKeyDown={event => {
          if (matches.length > 0 && !isComposing(event.nativeEvent)) {
            const step =
              event.key === 'ArrowDown' ? 1 : event.key === 'ArrowUp' ? -1 : 0;
            if (step) {
              event.preventDefault();
              setHighlight(
                (Math.min(highlight, matches.length - 1) +
                  step +
                  matches.length) %
                  matches.length,
              );
              return;
            }
            if (
              (event.key === 'Enter' && !event.shiftKey) ||
              event.key === 'Tab'
            ) {
              event.preventDefault();
              if (active) {
                pick(active);
              }
              return;
            }
            if (event.key === 'Escape') {
              event.preventDefault();
              setDismissed(text);
              return;
            }
          }
          onKeyDown?.(event);
          if (event.defaultPrevented) {
            return;
          }
          if (isComposing(event.nativeEvent)) {
            return;
          }
          const mod = event.metaKey || event.ctrlKey;
          if (event.key === 'Enter') {
            if (event.shiftKey || event.altKey) {
              return;
            }
            const send = mod || !coarse;
            if (send) {
              event.preventDefault();
              context.submit();
            }
            return;
          }
          if (event.key === 'Escape' && context.busy && context.stop) {
            event.preventDefault();
            context.stop();
            return;
          }
        }}
        onPaste={event => {
          onPaste?.(event);
          if (event.defaultPrevented) {
            return;
          }
          const data = event.clipboardData;
          const pasted = Array.from(data.files);
          const plain = data.getData('text/plain');
          if (pasted.length > 0) {
            if (!plain) {
              event.preventDefault();
            }
            context.addFiles(pasted);
            return;
          }
          if (plain.length > PASTE_LIMIT) {
            event.preventDefault();
            context.addFiles(
              [new File([plain], 'Pasted text.txt', { type: 'text/plain' })],
              {
                pasted: plain,
              },
            );
          }
        }}
        {...props}
      />
    </>
  );
}

function PromptInputTools({
  className,
  ...props
}: React.ComponentProps<'div'>) {
  return (
    <div
      data-slot="prompt-input-tools"
      className={cn(
        'order-2 flex min-w-0 items-center gap-0.5 group-data-dictating/composer:invisible',
        className,
      )}
      {...props}
    />
  );
}

function PromptInputActions({
  className,
  ...props
}: React.ComponentProps<'div'>) {
  return (
    <div
      data-slot="prompt-input-actions"
      className={cn('order-3 ms-auto flex items-center gap-1', className)}
      {...props}
    />
  );
}

function PromptInputSubmit({ className }: { className?: string }) {
  const context = usePromptInput('PromptInputSubmit');
  const hasText = Boolean(context.text.trim()) || context.files.length > 0;
  const stopping = context.busy && !hasText && Boolean(context.stop);
  const queueing = context.busy && hasText && Boolean(context.stop);
  const label = stopping ? 'Stop' : queueing ? 'Queue message' : 'Send message';

  return (
    <div className={cn('flex items-center gap-1', className)}>
      {context.busy && hasText && context.stop ? (
        <span className="flex motion-safe:animate-in motion-safe:animation-duration-150 motion-safe:fade-in-0 motion-safe:zoom-in-90">
          <Tooltip>
            <TooltipTrigger
              render={
                <Button
                  type="button"
                  size="icon"
                  variant="secondary"
                  aria-label="Stop"
                  onClick={context.stop}
                  className="rounded-full"
                />
              }
            >
              <context.icons.SquareIcon className="fill-current" />
            </TooltipTrigger>
            <TooltipContent>
              Stop <Keys hotkey="escape" />
            </TooltipContent>
          </Tooltip>
        </span>
      ) : null}
      <Tooltip>
        <TooltipTrigger
          render={
            <Button
              type={stopping ? 'button' : 'submit'}
              size="icon"
              variant={stopping || context.canSubmit ? 'default' : 'secondary'}
              aria-label={label}
              aria-disabled={!stopping && !context.canSubmit ? true : undefined}
              data-mode={stopping ? 'stop' : 'send'}
              onClick={event => {
                if (stopping) {
                  event.preventDefault();
                  context.stop?.();
                }
              }}
              className="group/submit rounded-full"
            />
          }
        >
          <span className="grid *:col-start-1 *:row-start-1">
            <context.icons.ArrowUpIcon className="transition duration-150 ease-out group-data-[mode=stop]/submit:scale-50 group-data-[mode=stop]/submit:opacity-0 motion-reduce:transition-none" />
            <context.icons.SquareIcon className="fill-current scale-50 opacity-0 transition duration-150 ease-out group-data-[mode=stop]/submit:scale-100 group-data-[mode=stop]/submit:opacity-100 motion-reduce:transition-none" />
          </span>
        </TooltipTrigger>
        <TooltipContent>
          {stopping ? (
            <>
              Stop <Keys hotkey="escape" />
            </>
          ) : context.blockedReason ? (
            context.blockedReason
          ) : (
            <>
              {queueing ? 'Queue' : 'Send'}{' '}
              <Keys hotkey={context.coarse ? 'mod+enter' : 'enter'} />
            </>
          )}
        </TooltipContent>
      </Tooltip>
    </div>
  );
}

function fileDescription(file: PromptFile) {
  if (file.state === 'error') {
    return file.error ?? 'Couldn’t upload';
  }
  if (file.state === 'uploading') {
    return file.progress !== undefined
      ? `Uploading ${file.progress}%`
      : 'Uploading';
  }
  if (file.pasted) {
    return `${file.pasted.lines.toLocaleString()} ${file.pasted.lines === 1 ? 'line' : 'lines'}`;
  }
  return formatBytes(file.size);
}

function PromptInputAttachments({ className }: { className?: string }) {
  const context = usePromptInput('PromptInputAttachments');
  const [preview, setPreview] = React.useState<PromptFile | null>(null);

  if (context.files.length === 0) {
    return null;
  }

  return (
    <div
      data-slot="prompt-input-attachments"
      className={cn('order-first min-w-0 basis-full', className)}
    >
      <AttachmentGroup className="w-full">
        {context.files.map(file => (
          <Attachment key={file.id} size="sm" state={file.state}>
            {file.pasted ? (
              <AttachmentTrigger
                aria-label={`Preview ${file.name}`}
                onClick={() => setPreview(file)}
              />
            ) : null}
            {file.preview ? (
              <AttachmentMedia variant="image">
                <Image
                  src={file.preview}
                  alt=""
                  fill
                  unoptimized
                  sizes="40px"
                  className="size-full object-cover"
                />
              </AttachmentMedia>
            ) : (
              <AttachmentMedia>
                {file.pasted ? (
                  <context.icons.FileTextIcon />
                ) : (
                  <context.icons.PaperclipIcon />
                )}
              </AttachmentMedia>
            )}
            <AttachmentContent>
              <AttachmentTitle>{file.name}</AttachmentTitle>
              <AttachmentDescription>
                {fileDescription(file)}
              </AttachmentDescription>
            </AttachmentContent>
            <AttachmentActions>
              {file.state === 'error' && file.retryable ? (
                <AttachmentAction
                  aria-label={`Retry ${file.name}`}
                  onClick={() => context.retryFile(file.id)}
                >
                  <context.icons.RefreshCwIcon />
                </AttachmentAction>
              ) : null}
              <AttachmentAction
                aria-label={`Remove ${file.name}`}
                onClick={() => {
                  context.removeFile(file.id);
                  context.textareaRef.current?.focus();
                }}
              >
                <context.icons.XIcon />
              </AttachmentAction>
            </AttachmentActions>
          </Attachment>
        ))}
      </AttachmentGroup>

      <Dialog
        open={preview !== null}
        onOpenChange={open => {
          if (!open) {
            setPreview(null);
          }
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Pasted text</DialogTitle>
            <DialogDescription>
              {preview ? fileDescription(preview) : null}. Long pastes are sent
              as a file so the message stays readable.
            </DialogDescription>
          </DialogHeader>
          <ScrollArea
            className="min-w-0 rounded-lg bg-muted"
            viewportProps={{ className: 'max-h-80' }}
          >
            <pre className="p-3 font-mono text-xs/5 wrap-anywhere whitespace-pre-wrap">
              {preview?.pasted?.text}
            </pre>
          </ScrollArea>
          <DialogFooter>
            <DialogClose render={<Button variant="outline" />}>
              Close
            </DialogClose>
            <Button
              onClick={() => {
                const field = context.textareaRef.current;
                if (!preview?.pasted || !field) {
                  return;
                }
                const text = preview.pasted.text;
                context.removeFile(preview.id);
                setPreview(null);
                requestAnimationFrame(() => insertText(field, text));
              }}
            >
              Insert as text
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

function PromptInputQueue({ className }: { className?: string }) {
  const context = usePromptInput('PromptInputQueue');
  if (context.queue.length === 0) {
    return null;
  }

  return (
    <ol
      data-slot="prompt-input-queue"
      aria-label="Queued messages"
      className={cn('flex flex-col gap-1', className)}
    >
      {context.queue.map((item, index) => (
        <li
          key={item.id}
          className="flex min-w-0 items-center gap-2 rounded-lg bg-muted/60 py-1 ps-3 pe-1 text-sm motion-safe:animate-in motion-safe:animation-duration-200 motion-safe:fade-in-0 motion-safe:slide-in-from-bottom-1"
        >
          <span className="shrink-0 text-xs text-muted-foreground tabular-nums">
            {index + 1}
          </span>
          <span className="min-w-0 flex-1 truncate">
            {item.failed && (
              <span className="text-destructive">Not sent · </span>
            )}
            {item.text ||
              `${item.files.length} ${item.files.length === 1 ? 'file' : 'files'}`}
          </span>
          <Button
            size="xs"
            variant="ghost"
            onClick={() => context.sendQueuedNow(item.id)}
          >
            {item.failed && !context.busy ? 'Retry' : 'Send now'}
          </Button>
          <Button
            size="icon-xs"
            variant="ghost"
            aria-label="Remove from queue"
            onClick={() => context.removeQueued(item.id)}
          >
            <context.icons.XIcon />
          </Button>
        </li>
      ))}
    </ol>
  );
}

export {
  PromptInput,
  PromptInputAttachments,
  PromptInputActions,
  PromptInputBody,
  PromptInputQueue,
  PromptInputSubmit,
  PromptInputTextarea,
  PromptInputTools,
  usePromptInput,
  type PromptCommand,
  type PromptMessage,
};
