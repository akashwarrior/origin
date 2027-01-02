'use client';

import Image from 'next/image';
import { atom, useAtomValue, useSetAtom } from 'jotai';
import {
  type ComponentProps,
  type ComponentType,
  type ReactNode,
  type RefObject,
  createContext,
  useCallback,
  useContext,
  useEffect,
  useEffectEvent,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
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

import type { ReplyTo } from '@/ai/message/metadata';
import { useHydrated } from '@/hooks/use-hydrated';
import { CHAT_ATTACHMENT_ACCEPT } from '@/lib/assets';
import { morphHeight } from '@/lib/motion';
import { MAX_CHAT_BATCH } from '@/lib/project-chat/protocol';
import { cn, randomUuid } from '@/lib/utils';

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
import { Shortcut, TooltipButton } from '@/components/common/tooltip-button';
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

import { haptic } from './haptics';
import { formatBytes, insertText, isComposing } from './text';
import {
  uploadError,
  usePromptFiles,
  type PromptFile,
  type PromptFileOptions,
} from './use-prompt-files';

type PromptStatus = 'ready' | 'submitted' | 'streaming' | 'error';

export interface PromptMessage {
  text: string;
  files: PromptFile[];
  replyTo?: ReplyTo;
}

interface QueuedMessage extends PromptMessage {
  id: string;
  failed?: boolean;
}

// A side chat can be closed and reopened while its messages are waiting.
const queuesAtom = atom<Record<string, QueuedMessage[]>>({});
const emptyQueue: QueuedMessage[] = [];

function usePromptQueue(key: string) {
  const queueAtom = useMemo(
    () => atom(get => get(queuesAtom)[key] ?? emptyQueue),
    [key],
  );
  const queue = useAtomValue(queueAtom);
  const setQueues = useSetAtom(queuesAtom);

  function setQueue(update: (items: QueuedMessage[]) => QueuedMessage[]) {
    setQueues(current => {
      const next = { ...current };
      const items = update(current[key] ?? emptyQueue);
      if (items.length) {
        next[key] = items;
      } else {
        delete next[key];
      }
      return next;
    });
  }

  return { queue, setQueue };
}

export interface PromptCommand {
  name: string;
  description: string;
  icon: ComponentType<{ className?: string }>;
  acceptsArgs?: boolean;
  run: (args: string) => void;
}

function matchCommand(commands: PromptCommand[], text: string) {
  const match = text.match(/^\/([\w-]+)(?:\s+(.*))?$/s);
  if (!match) {
    return;
  }
  const [, name, args = ''] = match;
  const command = commands.find(entry => entry.name === name);
  return command && (!args || command.acceptsArgs)
    ? { command, args }
    : undefined;
}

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

const PASTE_LIMIT = 5000;

interface PromptInputContextValue {
  icons: typeof chatIcons;
  text: string;
  setText: (value: string) => void;
  textareaRef: RefObject<HTMLTextAreaElement | null>;
  groupRef: RefObject<HTMLDivElement | null>;
  busy: boolean;
  disabled: boolean;
  maxLength: number;
  attachments: ReturnType<typeof usePromptFiles>;
  openFileDialog: () => void;
  queue: QueuedMessage[];
  removeQueued: (id: string) => void;
  sendQueuedNow: () => void;
  queueError: string | null;
  queueFailed: boolean;
  submit: () => void;
  stop?: () => void;
  dragging: boolean;
  globalDrop: boolean;
  announce: (message: string) => void;
  hintId: string;
  coarse: boolean;
  canSubmit: boolean;
  blockedReason: string | null;
  commands: PromptCommand[];
  runCommand: (command: PromptCommand, args: string) => void;
}

const PromptInputContext = createContext<PromptInputContextValue | null>(null);

export function usePromptInput(part: string) {
  const context = useContext(PromptInputContext);
  if (!context) {
    throw new Error(`${part} must be used within <PromptInput>.`);
  }
  return context;
}

const coarsePointer =
  typeof window === 'undefined' ? null : window.matchMedia('(pointer: coarse)');

function subscribeCoarse(callback: () => void) {
  coarsePointer?.addEventListener('change', callback);
  return () => coarsePointer?.removeEventListener('change', callback);
}

function readCoarse() {
  return coarsePointer?.matches ?? false;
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
  const hydrated = useHydrated();
  const [text, update] = useState(() =>
    typeof window === 'undefined' ? '' : readDraft(key),
  );
  const pending = useRef<{ timer: number; value: string } | null>(null);
  const flush = useCallback(() => {
    if (!pending.current) {
      return;
    }
    window.clearTimeout(pending.current.timer);
    writeDraft(key, pending.current.value);
    pending.current = null;
  }, [key]);

  useEffect(() => {
    window.addEventListener('pagehide', flush);
    return () => {
      window.removeEventListener('pagehide', flush);
      flush();
    };
  }, [flush]);

  function setText(value: string) {
    update(value);
    window.clearTimeout(pending.current?.timer);
    if (value) {
      pending.current = { value, timer: window.setTimeout(flush, 400) };
    } else {
      pending.current = null;
      writeDraft(key, '');
    }
  }

  return { text: hydrated ? text : '', setText };
}

interface PromptInputProps extends PromptFileOptions {
  children: ReactNode;
  onSubmit: (messages: PromptMessage[]) => Promise<void>;
  icons?: typeof chatIcons;
  status?: PromptStatus;
  onStop?: () => void;
  onQueue?: () => void;
  maxLength: number;
  draftKey: string;
  globalDrop?: boolean;
  disabled?: boolean;
  commands?: PromptCommand[];
  replyTo?: ReplyTo | null;
  setReplyTo?: (reply: ReplyTo | null) => void;
}

export function PromptInput({
  icons = chatIcons,
  onSubmit,
  status = 'ready',
  onStop,
  onQueue,
  maxLength,
  draftKey,
  globalDrop = false,
  disabled = false,
  commands = [],
  replyTo,
  setReplyTo,
  maxFiles,
  maxFileSize,
  upload,
  children,
}: PromptInputProps) {
  const { text, setText } = usePromptDraft(draftKey);
  const coarse = useSyncExternalStore(subscribeCoarse, readCoarse, () => false);
  const { queue, setQueue } = usePromptQueue(draftKey);

  const [dragging, setDragging] = useState(false);
  const [announcement, setAnnouncement] = useState('');
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const groupRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const formRef = useRef<HTMLFormElement>(null);
  const hintId = useId();
  const busy = status === 'submitted' || status === 'streaming';

  function announce(message: string) {
    setAnnouncement(current => (current === message ? `${message} ` : message));
  }

  const attachments = usePromptFiles({
    maxFiles,
    maxFileSize,
    upload,
    announce,
  });
  const currentReply = useRef(replyTo);
  useLayoutEffect(() => {
    currentReply.current = replyTo;
  }, [replyTo]);

  const delivering = useRef(false);
  async function deliver(input: PromptMessage | QueuedMessage[]) {
    delivering.current = true;
    announce('Sending message');
    try {
      await onSubmit(Array.isArray(input) ? input : [input]);
    } catch {
      if (Array.isArray(input)) {
        const failed = input.map(item => ({ ...item, failed: true }));
        setQueue(list => [...failed, ...list]);
        announce('Couldn’t send. Your messages are still queued.');
        return;
      }
      const message = input;
      const field = textareaRef.current;
      if (
        field &&
        !field.value &&
        !currentReply.current &&
        attachments.restore(message.files)
      ) {
        setText(message.text);
        setReplyTo?.(message.replyTo ?? null);
        announce('Couldn’t send. Your message is back in the box.');
      } else if (onStop) {
        const item = { ...message, id: randomUuid(), failed: true };
        setQueue(list => [item, ...list]);
        announce('Couldn’t send. Retry the message above your draft.');
      } else {
        writeDraft(draftKey, message.text);
      }
      return;
    } finally {
      delivering.current = false;
    }
    announce('Message sent');
    haptic('success');
  }

  const queueFailed = queue.some(item => item.failed);
  const queueError = useMemo(() => {
    if (!queue.length) {
      return null;
    }
    if (queue.length > MAX_CHAT_BATCH) {
      return `Send up to ${MAX_CHAT_BATCH} messages at once.`;
    }
    const files = queue.flatMap(item => item.files);
    if (files.length > maxFiles) {
      return `Queued messages can include up to ${maxFiles} files in total.`;
    }
    return uploadError(files);
  }, [queue, maxFiles]);

  const sendQueue = useEffectEvent(() => {
    if (delivering.current) {
      return;
    }
    const batch = new Set(queue);
    setQueue(list => list.filter(item => !batch.has(item)));
    void deliver(queue);
  });

  useEffect(() => {
    if (!busy && !disabled && queue.length && !queueError && !queueFailed) {
      sendQueue();
    }
  }, [busy, disabled, queue, queueError, queueFailed]);

  const trimmed = text.trim();
  const blockedReason =
    text.length > maxLength
      ? `Your message is over ${maxLength.toLocaleString()} characters`
      : attachments.blockedReason;
  const canSubmit =
    !disabled && !blockedReason && (trimmed.length > 0 || attachments.hasReady);

  function runCommand(command: PromptCommand, args: string) {
    setText('');
    command.run(args);
    textareaRef.current?.focus();
  }

  function submit() {
    const field = textareaRef.current;
    if (!canSubmit || (!busy && delivering.current)) {
      field?.focus();
      if (blockedReason) {
        announce(blockedReason);
      }
      return;
    }
    haptic();
    const invoked = matchCommand(commands, trimmed);
    if (invoked) {
      runCommand(invoked.command, invoked.args);
      return;
    }
    const message: PromptMessage = {
      text: trimmed,
      files: attachments.take(),
      replyTo: replyTo ?? undefined,
    };
    setReplyTo?.(null);
    setText('');
    if (busy) {
      const item = { ...message, id: randomUuid() };
      onQueue?.();
      setQueue(list => [...list, item]);
      announce('Message queued. It sends when the reply finishes.');
    } else {
      void deliver(message);
    }
    field?.focus();
  }

  function stop() {
    haptic();
    onStop?.();
    announce('Stop requested');
    textareaRef.current?.focus();
  }

  function removeQueued(id: string) {
    setQueue(list => list.filter(item => item.id !== id));
  }

  function sendQueuedNow() {
    if (queueFailed) {
      setQueue(list =>
        list.map(item => (item.failed ? { ...item, failed: false } : item)),
      );
    }
    if (busy) {
      onStop?.();
    }
  }

  const dropFiles = useEffectEvent((files: FileList) => {
    attachments.add(Array.from(files));
    textareaRef.current?.focus();
  });

  useEffect(() => {
    const target = globalDrop ? window : formRef.current;
    if (!target) {
      return;
    }
    let depth = 0;
    function handleDrag(event: Event) {
      if (
        !(event instanceof DragEvent) ||
        !event.dataTransfer?.types.includes('Files')
      ) {
        return;
      }
      event.preventDefault();
      if (disabled) {
        return;
      }
      switch (event.type) {
        case 'dragenter':
          depth++;
          setDragging(true);
          break;
        case 'dragleave':
          depth = Math.max(0, depth - 1);
          if (!depth) {
            setDragging(false);
          }
          break;
        case 'drop':
          depth = 0;
          setDragging(false);
          dropFiles(event.dataTransfer.files);
          break;
      }
    }
    const controller = new AbortController();
    for (const name of ['dragenter', 'dragover', 'dragleave', 'drop']) {
      target.addEventListener(name, handleDrag, { signal: controller.signal });
    }
    return () => controller.abort();
  }, [globalDrop, disabled]);

  const context: PromptInputContextValue = {
    icons,
    text,
    setText,
    textareaRef,
    groupRef,
    busy,
    disabled,
    maxLength,
    attachments,
    openFileDialog: () => inputRef.current?.click(),
    queue,
    removeQueued,
    sendQueuedNow,
    queueError,
    queueFailed,
    submit,
    stop: onStop ? stop : undefined,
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
    <PromptInputContext value={context}>
      <form
        ref={formRef}
        data-slot="prompt-input"
        data-status={status}
        className="relative flex min-w-0 flex-col gap-2 [--composer-radius:var(--radius-xl)] [--composer-radius-inner:calc(var(--composer-radius)-1px)] [--composer-radius-outer:calc(var(--composer-radius)+--spacing(1.5))]"
        onSubmit={event => {
          event.preventDefault();
          submit();
        }}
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
            attachments.add(Array.from(event.currentTarget.files ?? []));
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
    </PromptInputContext>
  );
}

export function PromptInputBody({
  className,
  children,
}: {
  className?: string;
  children: ReactNode;
}) {
  const context = usePromptInput('PromptInputBody');
  const { groupRef, icons, textareaRef } = context;
  useLayoutEffect(
    () => (groupRef.current ? morphHeight(groupRef.current) : undefined),
    [groupRef],
  );

  return (
    <div
      ref={groupRef}
      data-slot="prompt-input-body"
      data-disabled={context.disabled ? '' : undefined}
      className={cn(
        'group/composer border relative flex min-w-0 cursor-text flex-wrap items-center gap-1 rounded-(--composer-radius) bg-background p-1.5 transition-shadow duration-150 ease-out data-morphing:overflow-clip motion-reduce:transition-none dark:bg-input/30 forced-colors:border data-disabled:cursor-not-allowed data-disabled:opacity-50',
        className,
      )}
      onMouseDown={event => {
        const target = event.target;
        if (
          !(target instanceof Element) ||
          target.closest(
            'button, a, input, textarea, [role=button], [tabindex]',
          )
        ) {
          return;
        }
        event.preventDefault();
        textareaRef.current?.focus();
      }}
    >
      {children}

      {context.dragging && !context.globalDrop ? (
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 z-10 flex items-center justify-center gap-2 rounded-(--composer-radius) border-2 border-dashed border-ring bg-background/90 text-sm text-muted-foreground motion-safe:animate-in motion-safe:animation-duration-150 motion-safe:fade-in-0"
        >
          <icons.PaperclipIcon className="size-4 text-foreground" />
          Drop files to attach
        </div>
      ) : null}
    </div>
  );
}

export function PromptInputTextarea({
  className,
  autoFocus,
  placeholder,
}: Pick<
  ComponentProps<'textarea'>,
  'className' | 'autoFocus' | 'placeholder'
>) {
  const context = usePromptInput('PromptInputTextarea');
  const { textareaRef, text, coarse } = context;

  useEffect(() => {
    if (autoFocus && !readCoarse()) {
      textareaRef.current?.focus({ preventScroll: true });
    }
  }, [autoFocus, textareaRef]);

  const [highlight, setHighlight] = useState(0);
  const [dismissed, setDismissed] = useState<string | null>(null);
  const query =
    dismissed !== text && text.startsWith('/')
      ? text.slice(1).toLowerCase()
      : null;
  const matches =
    query === null
      ? []
      : context.commands.filter(command => command.name.startsWith(query));
  const index = Math.min(highlight, matches.length - 1);
  const active = matches[index];
  return (
    <>
      {matches.length > 0 && (
        <Command
          value={active?.name}
          shouldFilter={false}
          className="absolute bottom-full left-0 z-20 mb-2 h-auto w-80 max-w-full rounded-lg border bg-popover p-1 shadow-md"
        >
          <CommandList className="max-h-[min(24rem,50dvh)]">
            <CommandGroup heading="Commands">
              {matches.map((command, i) => {
                const Icon = command.icon;
                return (
                  <CommandItem
                    key={command.name}
                    value={command.name}
                    className="cursor-pointer"
                    onMouseDown={event => event.preventDefault()}
                    onMouseMove={() => setHighlight(i)}
                    onSelect={() => context.runCommand(command, '')}
                  >
                    <Icon />
                    <span className="shrink-0">/{command.name}</span>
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
        aria-label="Message"
        placeholder={placeholder}
        aria-describedby={context.hintId}
        aria-invalid={text.length > context.maxLength}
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
          if (isComposing(event.nativeEvent)) {
            return;
          }
          const { key, shiftKey, altKey, ctrlKey, metaKey } = event;
          if (active) {
            if (key === 'ArrowDown' || key === 'ArrowUp') {
              event.preventDefault();
              const step = key === 'ArrowDown' ? 1 : -1;
              setHighlight((index + step + matches.length) % matches.length);
              return;
            }
            if ((key === 'Enter' && !shiftKey) || key === 'Tab') {
              event.preventDefault();
              context.runCommand(active, '');
              return;
            }
            if (key === 'Escape') {
              event.preventDefault();
              setDismissed(text);
              return;
            }
          }
          if (
            key === 'Enter' &&
            !shiftKey &&
            !altKey &&
            (!coarse || ctrlKey || metaKey)
          ) {
            event.preventDefault();
            context.submit();
          }
          if (key === 'Escape' && context.busy && context.stop) {
            event.preventDefault();
            context.stop();
          }
        }}
        onPaste={event => {
          const data = event.clipboardData;
          const pasted = Array.from(data.files);
          const plain = data.getData('text/plain');
          if (pasted.length > 0) {
            if (!plain) {
              event.preventDefault();
            }
            context.attachments.add(pasted);
            return;
          }
          if (plain.length > PASTE_LIMIT) {
            event.preventDefault();
            context.attachments.add(
              [new File([plain], 'Pasted text.txt', { type: 'text/plain' })],
              plain,
            );
          }
        }}
      />
    </>
  );
}

export function PromptInputTools({
  className,
  ...props
}: ComponentProps<'div'>) {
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

export function PromptInputActions({ children }: { children: ReactNode }) {
  return (
    <div
      data-slot="prompt-input-actions"
      className="order-3 ms-auto flex items-center gap-1"
    >
      {children}
    </div>
  );
}

export function PromptInputSubmit() {
  const {
    busy,
    text,
    attachments,
    stop,
    blockedReason,
    canSubmit,
    icons,
    coarse,
  } = usePromptInput('PromptInputSubmit');
  const running = busy && !!stop;
  const stopping = running && !text.trim() && !attachments.files.length;
  const queueing = running && !stopping;
  const stopHint = <Shortcut label="Stop" hotkey="escape" />;
  const sendHint = (
    <Shortcut
      label={queueing ? 'Queue' : 'Send'}
      hotkey={coarse ? 'mod+enter' : 'enter'}
    />
  );

  return (
    <div className="flex items-center gap-1">
      {queueing && (
        <TooltipButton
          size="icon"
          variant="secondary"
          label="Stop"
          tooltip={stopHint}
          onClick={stop}
          className="rounded-full motion-safe:animate-in motion-safe:animation-duration-150 motion-safe:fade-in-0 motion-safe:zoom-in-90"
        >
          <icons.SquareIcon className="fill-current" />
        </TooltipButton>
      )}
      <TooltipButton
        type={stopping ? 'button' : 'submit'}
        size="icon"
        variant={stopping || canSubmit ? 'default' : 'secondary'}
        label={stopping ? 'Stop' : queueing ? 'Queue message' : 'Send message'}
        tooltip={stopping ? stopHint : (blockedReason ?? sendHint)}
        aria-disabled={!stopping && !canSubmit}
        data-mode={stopping ? 'stop' : 'send'}
        onClick={stopping ? stop : undefined}
        className="group/submit rounded-full"
      >
        <span className="grid *:col-start-1 *:row-start-1">
          <icons.ArrowUpIcon className="transition duration-150 ease-out group-data-[mode=stop]/submit:scale-50 group-data-[mode=stop]/submit:opacity-0 motion-reduce:transition-none" />
          <icons.SquareIcon className="fill-current scale-50 opacity-0 transition duration-150 ease-out group-data-[mode=stop]/submit:scale-100 group-data-[mode=stop]/submit:opacity-100 motion-reduce:transition-none" />
        </span>
      </TooltipButton>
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

export function PromptInputAttachments() {
  const { attachments, icons, textareaRef } = usePromptInput(
    'PromptInputAttachments',
  );
  const [preview, setPreview] = useState<PromptFile | null>(null);

  if (attachments.files.length === 0) {
    return null;
  }

  return (
    <div
      data-slot="prompt-input-attachments"
      className="order-first min-w-0 basis-full"
    >
      <AttachmentGroup className="w-full">
        {attachments.files.map(file => (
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
                {file.pasted ? <icons.FileTextIcon /> : <icons.PaperclipIcon />}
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
                  onClick={() => attachments.retry(file.id)}
                >
                  <icons.RefreshCwIcon />
                </AttachmentAction>
              ) : null}
              <AttachmentAction
                aria-label={`Remove ${file.name}`}
                onClick={() => {
                  attachments.remove(file.id);
                  textareaRef.current?.focus();
                }}
              >
                <icons.XIcon />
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
                const field = textareaRef.current;
                if (!preview?.pasted || !field) {
                  return;
                }
                const text = preview.pasted.text;
                attachments.remove(preview.id);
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

export function PromptInputQueue() {
  const {
    queue,
    icons,
    busy,
    sendQueuedNow,
    removeQueued,
    queueError,
    queueFailed,
  } = usePromptInput('PromptInputQueue');
  if (queue.length === 0) {
    return null;
  }

  const retry = !busy && queueFailed;
  const action = retry ? 'Retry' : 'Send now';
  const groupAction = retry ? 'Retry all' : 'Send all now';
  return (
    <>
      <ol
        data-slot="prompt-input-queue"
        aria-label="Queued messages"
        className="flex flex-col gap-1"
      >
        {queue.map((item, index) => (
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
            {index === 0 && (
              <Button
                type="button"
                size="xs"
                variant="ghost"
                disabled={!!queueError}
                onClick={sendQueuedNow}
              >
                {queue.length === 1 ? action : groupAction}
              </Button>
            )}
            <Button
              size="icon-xs"
              variant="ghost"
              type="button"
              aria-label="Remove from queue"
              onClick={() => removeQueued(item.id)}
            >
              <icons.XIcon />
            </Button>
          </li>
        ))}
      </ol>
      {queueError && (
        <p role="alert" className="px-2 text-xs text-destructive">
          {queueError}
        </p>
      )}
    </>
  );
}
