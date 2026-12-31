'use client';

import * as React from 'react';
import { flushSync } from 'react-dom';
import { useReducedMotionConfig } from 'motion/react';
import { cn } from '@/lib/utils';

import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from '@/components/ui/tooltip';

import { Keys } from '@/components/common/tooltip-button';
import { useHotkeys } from '@/hooks/use-hotkeys';

import { usePromptInput } from './prompt-input';
import { haptic } from './haptics';
import { insertText } from './text';

function PromptInputAddMenu() {
  const label = 'Add files and more';
  const fileLabel = 'Add photos and files';
  const context = usePromptInput('PromptInputAddMenu');

  return (
    <DropdownMenu>
      <Tooltip>
        <TooltipTrigger
          render={
            <DropdownMenuTrigger
              render={
                <Button
                  type="button"
                  size="icon"
                  variant="ghost"
                  aria-label={label}
                  disabled={context.disabled}
                />
              }
            />
          }
        >
          <context.icons.PlusIcon />
        </TooltipTrigger>
        <TooltipContent>{label}</TooltipContent>
      </Tooltip>
      <DropdownMenuContent
        side="top"
        align="start"
        sideOffset={8}
        finalFocus={context.textareaRef}
      >
        <DropdownMenuItem onClick={context.openFileDialog}>
          <context.icons.PaperclipIcon />
          {fileLabel}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

type Recognition = {
  continuous: boolean;
  interimResults: boolean;
  lang: string;
  start: () => void;
  stop: () => void;
  abort: () => void;
  onresult:
    | ((event: {
        resultIndex: number;
        results: ArrayLike<{ isFinal: boolean; 0: { transcript: string } }>;
      }) => void)
    | null;
  onerror: ((event: { error: string }) => void) | null;
  onend: (() => void) | null;
};

type RecognitionConstructor = new () => Recognition;

function getRecognition() {
  if (typeof window === 'undefined') {
    return null;
  }
  const scope = window as unknown as {
    SpeechRecognition?: RecognitionConstructor;
    webkitSpeechRecognition?: RecognitionConstructor;
  };
  return scope.SpeechRecognition ?? scope.webkitSpeechRecognition ?? null;
}

function subscribeNothing() {
  return () => {};
}

function canRecord() {
  return (
    typeof navigator !== 'undefined' &&
    typeof navigator.mediaDevices?.getUserMedia === 'function'
  );
}

const sampleEvery = 50;

function Waveform({
  levelsRef,
  sampledRef,
}: {
  levelsRef: React.RefObject<number[]>;
  sampledRef: React.RefObject<number>;
}) {
  const canvasRef = React.useRef<HTMLCanvasElement>(null);
  const still = useReducedMotionConfig();

  React.useEffect(() => {
    const canvas = canvasRef.current;
    const context = canvas?.getContext('2d');
    if (!canvas || !context) {
      return;
    }
    const ratio = Math.min(2, window.devicePixelRatio || 1);
    const styles = getComputedStyle(canvas);
    const bar = styles.color;
    const dot = styles.borderTopColor || bar;
    let frame = 0;

    const draw = () => {
      const width = Math.max(1, Math.round(canvas.clientWidth * ratio));
      const height = Math.max(1, Math.round(canvas.clientHeight * ratio));
      if (canvas.width !== width || canvas.height !== height) {
        canvas.width = width;
        canvas.height = height;
      }
      context.clearRect(0, 0, width, height);
      const step = 5 * ratio;
      const thickness = 2.5 * ratio;
      const slots = Math.floor(width / step) + 1;
      const levels = levelsRef.current;
      const start = Math.max(0, levels.length - slots);
      const filled = levels.length - start;
      const middle = height / 2;
      const progress = still
        ? 0
        : Math.min(1, (performance.now() - sampledRef.current) / sampleEvery);
      const shift = levels.length > 0 ? progress * step : 0;
      for (let slot = 0; slot < slots; slot++) {
        const x =
          width - (slots - slot) * step + (step - thickness) / 2 - shift + step;
        const index = slot - (slots - filled);
        if (index < 0) {
          context.fillStyle = dot;
          context.globalAlpha = 0.5;
          context.beginPath();
          context.arc(x + thickness / 2, middle, ratio, 0, Math.PI * 2);
          context.fill();
          continue;
        }
        const level = levels[start + index];
        const size = Math.max(thickness, level * height * 0.9);
        context.globalAlpha = 0.85;
        context.fillStyle = bar;
        context.beginPath();
        context.roundRect(x, middle - size / 2, thickness, size, thickness / 2);
        context.fill();
      }
      context.globalAlpha = 1;
      if (!still) {
        frame = requestAnimationFrame(draw);
      }
    };

    frame = requestAnimationFrame(draw);
    return () => cancelAnimationFrame(frame);
  }, [levelsRef, sampledRef, still]);

  return (
    <canvas
      ref={canvasRef}
      aria-hidden="true"
      className="h-8 min-w-0 flex-1 border-muted-foreground text-foreground/70 rtl:-scale-x-100"
    />
  );
}

type DictationStatus = 'idle' | 'recording' | 'transcribing';

type DictationSession = {
  stream: MediaStream | null;
  audio: AudioContext | null;
  timer: ReturnType<typeof setInterval> | undefined;
  recognition: Recognition | null;
  heard: string;
  pending: string;
  ended: Promise<void>;
  stopped: boolean;
  finish: () => void;
};

function releaseMeter(session: DictationSession) {
  clearInterval(session.timer);
  session.stream?.getTracks().forEach(track => track.stop());
  session.stream = null;
  void session.audio?.close().catch(() => {});
  session.audio = null;
}

function discardSession(session: DictationSession) {
  session.stopped = true;
  releaseMeter(session);
  session.finish();
  if (session.recognition) {
    session.recognition.onend = null;
    session.recognition.onerror = null;
    session.recognition.onresult = null;
    try {
      session.recognition.abort();
    } catch {
      // Recognition may never have started.
    }
  }
}

const DICTATION_SHORTCUT = 'ctrl+shift+d';

/** Dictation through the browser's speech recognition, shown only where it is available. */
function PromptInputDictation() {
  const context = usePromptInput('PromptInputDictation');
  const supported = React.useSyncExternalStore(
    subscribeNothing,
    () => canRecord() && getRecognition() !== null,
    () => false,
  );
  const [status, setStatus] = React.useState<DictationStatus>('idle');
  const sessionRef = React.useRef<DictationSession | null>(null);
  const levelsRef = React.useRef<number[]>([]);
  const sampledRef = React.useRef(0);
  const latest = React.useRef(context);
  React.useLayoutEffect(() => {
    latest.current = context;
  });
  const { announce, textareaRef } = context;

  const start = React.useCallback(async () => {
    if (sessionRef.current || !canRecord()) {
      return;
    }
    let finish: () => void = () => {};
    const ended = new Promise<void>(resolve => {
      finish = resolve;
    });
    const session: DictationSession = {
      stream: null,
      audio: null,
      timer: undefined,
      recognition: null,
      heard: '',
      pending: '',
      ended,
      stopped: false,
      finish,
    };
    sessionRef.current = session;
    levelsRef.current = [];
    sampledRef.current = performance.now();
    setStatus('recording');
    haptic('tap');

    const fail = (message: string) => {
      if (sessionRef.current !== session) {
        return;
      }
      sessionRef.current = null;
      discardSession(session);
      setStatus('idle');
      announce(message);
      textareaRef.current?.focus();
    };

    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    } catch {
      fail('Microphone access is blocked');
      return;
    }
    if (session.stopped) {
      stream.getTracks().forEach(track => track.stop());
      return;
    }
    session.stream = stream;
    try {
      const audio = new AudioContext();
      session.audio = audio;
      const analyser = audio.createAnalyser();
      analyser.fftSize = 1024;
      audio.createMediaStreamSource(stream).connect(analyser);
      const samples = new Float32Array(analyser.fftSize);
      let smooth = 0;
      session.timer = setInterval(() => {
        analyser.getFloatTimeDomainData(samples);
        let sum = 0;
        for (const sample of samples) {
          sum += sample * sample;
        }
        const level = Math.min(1, Math.sqrt(sum / samples.length) * 6);
        smooth += (level - smooth) * (level > smooth ? 0.65 : 0.3);
        levelsRef.current.push(smooth);
        if (levelsRef.current.length > 400) {
          levelsRef.current.shift();
        }
        sampledRef.current = performance.now();
      }, sampleEvery);

      const Recognition = getRecognition();
      if (!Recognition) {
        return fail('Speech recognition is unavailable');
      }
      const recognition = new Recognition();
      session.recognition = recognition;
      recognition.continuous = true;
      recognition.interimResults = true;
      recognition.lang = document.documentElement.lang || navigator.language;
      recognition.onresult = event => {
        let pending = '';
        for (
          let index = event.resultIndex;
          index < event.results.length;
          index++
        ) {
          const result = event.results[index];
          if (result.isFinal) {
            session.heard += ` ${result[0].transcript}`;
          } else {
            pending += result[0].transcript;
          }
        }
        session.pending = pending;
      };
      recognition.onerror = event => {
        if (event.error === 'no-speech') {
          return;
        }
        fail(
          event.error === 'not-allowed' || event.error === 'service-not-allowed'
            ? 'Speech recognition is blocked'
            : 'Speech recognition stopped',
        );
      };
      recognition.onend = () => {
        if (!session.stopped) {
          try {
            recognition.start();
            return;
          } catch {
            fail('Speech recognition stopped');
          }
        }
        finish();
      };
      recognition.start();
      announce('Recording. Press Escape to cancel.');
    } catch {
      fail('Couldn’t start dictation');
    }
  }, [announce, textareaRef]);

  const stop = React.useCallback(
    async (action: 'insert' | 'send' | 'cancel') => {
      const session = sessionRef.current;
      if (!session || session.stopped) {
        return;
      }
      session.stopped = true;
      haptic('tick');
      if (action === 'cancel') {
        sessionRef.current = null;
        discardSession(session);
        setStatus('idle');
        announce('Recording discarded');
        textareaRef.current?.focus();
        return;
      }
      releaseMeter(session);
      if (session.recognition) {
        setStatus('transcribing');
        const timeout = window.setTimeout(session.finish, 1500);
        try {
          session.recognition.stop();
          await session.ended;
        } catch {
          announce('Speech recognition stopped');
        } finally {
          window.clearTimeout(timeout);
        }
        if (sessionRef.current !== session) {
          return;
        }
      }
      sessionRef.current = null;
      discardSession(session);
      setStatus('idle');
      const field = textareaRef.current;
      const text = `${session.heard} ${session.pending}`
        .replace(/\s+/g, ' ')
        .trim();
      if (!field || !text) {
        announce('Didn’t catch anything');
        textareaRef.current?.focus();
        return;
      }
      const before = field.value.slice(0, field.selectionStart);
      const transcript = before && !/\s$/.test(before) ? ` ${text}` : text;
      if (action === 'send') {
        // Commit the transcript and submit it in the same event, before the next edit.
        const value =
          before + transcript + field.value.slice(field.selectionEnd);
        flushSync(() => latest.current.setText(value));
        latest.current.submit();
      } else {
        insertText(field, transcript);
      }
    },
    [announce, textareaRef],
  );

  React.useEffect(
    () => () => {
      const session = sessionRef.current;
      if (!session) {
        return;
      }
      sessionRef.current = null;
      discardSession(session);
    },
    [],
  );

  useHotkeys(
    {
      [DICTATION_SHORTCUT]: () => {
        if (sessionRef.current) {
          void stop('insert');
          return;
        }
        if (context.disabled || status !== 'idle') {
          return false;
        }
        // With two composers on screen, the one dictating or focused takes the shortcut.
        const owner =
          document.querySelector('[data-dictating]') ??
          document.activeElement?.closest("[data-slot='prompt-input']");
        if (owner && !owner.contains(context.groupRef.current)) {
          return false;
        }
        void start();
      },
      escape: () => {
        if (!sessionRef.current) {
          return false;
        }
        void stop('cancel');
      },
    },
    { enabled: supported },
  );

  React.useEffect(() => {
    const group = context.groupRef.current;
    if (!group) {
      return;
    }
    if (status === 'idle') {
      group.removeAttribute('data-dictating');
    } else {
      group.setAttribute('data-dictating', '');
    }
  }, [status, context.groupRef]);

  if (!supported) {
    return null;
  }

  return (
    <>
      <Tooltip>
        <TooltipTrigger
          render={
            <Button
              type="button"
              size="icon"
              variant="ghost"
              aria-label="Dictate"
              disabled={context.disabled || status !== 'idle'}
              onClick={() => void start()}
            />
          }
        >
          <context.icons.MicIcon />
        </TooltipTrigger>
        <TooltipContent>
          Dictate <Keys hotkey={DICTATION_SHORTCUT} />
        </TooltipContent>
      </Tooltip>
      {status !== 'idle' ? (
        <div
          role="group"
          aria-label="Dictation"
          className="absolute inset-px z-20 flex items-center gap-2 rounded-(--composer-radius-inner) bg-background p-1.75 dark:bg-card"
        >
          <Tooltip>
            <TooltipTrigger
              render={
                <Button
                  type="button"
                  size="icon"
                  variant="outline"
                  className="rounded-full"
                  aria-label="Cancel dictation"
                  disabled={status !== 'recording'}
                  onClick={() => void stop('cancel')}
                />
              }
            >
              <context.icons.XIcon />
            </TooltipTrigger>
            <TooltipContent>
              Cancel <Keys hotkey="escape" />
            </TooltipContent>
          </Tooltip>
          <div className="relative flex min-w-0 flex-1 items-center px-2">
            {status === 'transcribing' ? (
              <span className="flex h-8 flex-1 items-center justify-center text-sm shimmer motion-safe:animate-in motion-safe:animation-duration-200 motion-safe:fade-in-0">
                Transcribing…
              </span>
            ) : (
              <Waveform levelsRef={levelsRef} sampledRef={sampledRef} />
            )}
          </div>
          <Tooltip>
            <TooltipTrigger
              render={
                <Button
                  type="button"
                  size="icon"
                  variant="secondary"
                  aria-label="Stop and insert text"
                  disabled={status !== 'recording'}
                  onClick={() => void stop('insert')}
                  className="relative rounded-full"
                />
              }
            >
              {status === 'recording' ? (
                <span
                  aria-hidden="true"
                  className="absolute -inset-1 rounded-full border border-foreground/15 motion-safe:animate-pulse"
                />
              ) : null}
              <context.icons.SquareIcon className="fill-current" />
            </TooltipTrigger>
            <TooltipContent>
              Stop <Keys hotkey={DICTATION_SHORTCUT} />
            </TooltipContent>
          </Tooltip>
          <Tooltip>
            <TooltipTrigger
              render={
                <Button
                  type="button"
                  size="icon"
                  className="rounded-full"
                  aria-label="Send now"
                  disabled={status !== 'recording'}
                  onClick={() => void stop('send')}
                />
              }
            >
              <context.icons.ArrowUpIcon />
            </TooltipTrigger>
            <TooltipContent>Send</TooltipContent>
          </Tooltip>
        </div>
      ) : null}
    </>
  );
}

function PromptInputMeter({ showAt = 0.8 }: { showAt?: number }) {
  const context = usePromptInput('PromptInputMeter');
  const limit = context.maxLength;
  const used = context.text.length;
  const ratio = limit ? used / limit : 0;
  const level = ratio > 1 ? 2 : ratio >= showAt ? 1 : 0;
  const previous = React.useRef(level);
  const { announce } = context;

  React.useEffect(() => {
    if (!limit) {
      return;
    }
    if (level > previous.current) {
      announce(
        level === 2
          ? `Over the ${limit.toLocaleString()} character limit`
          : `${(limit - used).toLocaleString()} characters left`,
      );
    }
    previous.current = level;
  }, [announce, level, limit, used]);

  if (!limit || level === 0) {
    return null;
  }
  const left = limit - used;

  return (
    <span
      role="img"
      aria-label={
        left >= 0
          ? `${left.toLocaleString()} characters left`
          : `${(-left).toLocaleString()} characters over the limit`
      }
      className={cn(
        'px-1 text-xs tabular-nums motion-safe:animate-in motion-safe:animation-duration-150 motion-safe:fade-in-0',
        ratio > 1 ? 'text-destructive' : 'text-muted-foreground',
      )}
    >
      {left.toLocaleString()}
    </span>
  );
}

/** A slim row under the composer for status that belongs to it, such as the context meter. */
function PromptInputMeta({ className, ...props }: React.ComponentProps<'div'>) {
  return (
    <div
      data-slot="prompt-input-meta"
      className={cn(
        '-mt-1 flex min-h-6 items-center justify-end gap-3 px-3.5',
        className,
      )}
      {...props}
    />
  );
}

export {
  PromptInputAddMenu,
  PromptInputDictation,
  PromptInputMeta,
  PromptInputMeter,
};
