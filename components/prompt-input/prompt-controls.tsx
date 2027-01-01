'use client';

import { useReducedMotionConfig } from 'motion/react';
import { type ReactNode, useEffect, useRef, useState } from 'react';
import { flushSync } from 'react-dom';

import { Shortcut, TooltipButton } from '@/components/common/tooltip-button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { useHotkeys } from '@/hooks/use-hotkeys';
import { useHydrated } from '@/hooks/use-hydrated';
import { cn } from '@/lib/utils';

import { haptic } from './haptics';
import { usePromptInput } from './prompt-input';
import { insertText } from './text';

export function PromptInputAddMenu() {
  const { icons, disabled, openFileDialog, textareaRef } =
    usePromptInput('PromptInputAddMenu');
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        disabled={disabled}
        render={<TooltipButton size="icon" label="Add files and more" />}
      >
        <icons.PlusIcon />
      </DropdownMenuTrigger>
      <DropdownMenuContent
        side="top"
        align="start"
        sideOffset={8}
        finalFocus={textareaRef}
      >
        <DropdownMenuItem onClick={openFileDialog}>
          <icons.PaperclipIcon />
          Add photos and files
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

interface Recognition {
  continuous: boolean;
  interimResults: boolean;
  lang: string;
  start(): void;
  stop(): void;
  abort(): void;
  onresult: ((event: SpeechRecognitionEvent) => void) | null;
  onerror: ((event: SpeechRecognitionErrorEvent) => void) | null;
  onend: (() => void) | null;
}

type RecognitionConstructor = new () => Recognition;

function getRecognition() {
  if (!navigator.mediaDevices?.getUserMedia) {
    return null;
  }
  const browser = window as Window & {
    SpeechRecognition?: RecognitionConstructor;
    webkitSpeechRecognition?: RecognitionConstructor;
  };
  return browser.SpeechRecognition ?? browser.webkitSpeechRecognition ?? null;
}

const SAMPLE_MS = 50;

function Waveform({ stream }: { stream: MediaStream }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const still = useReducedMotionConfig();

  useEffect(() => {
    const canvas = ref.current;
    const ctx = canvas?.getContext('2d');
    if (!canvas || !ctx) {
      return;
    }
    // Dictation still works without Web Audio.
    let audio: AudioContext;
    try {
      audio = new AudioContext();
    } catch {
      return;
    }
    const analyser = audio.createAnalyser();
    analyser.fftSize = 1024;
    audio.createMediaStreamSource(stream).connect(analyser);
    const samples = new Float32Array(analyser.fftSize);
    const levels: number[] = [];
    const { color, borderTopColor } = getComputedStyle(canvas);
    const scale = Math.min(2, window.devicePixelRatio);
    const step = 5 * scale;
    let lastSample = 0;
    let level = 0;
    let frame = 0;

    const draw = (now: number) => {
      const width = Math.round(canvas.clientWidth * scale);
      const height = Math.round(canvas.clientHeight * scale);
      if (canvas.width !== width || canvas.height !== height) {
        canvas.width = width;
        canvas.height = height;
      }
      if (now - lastSample >= SAMPLE_MS) {
        analyser.getFloatTimeDomainData(samples);
        let sum = 0;
        for (const sample of samples) {
          sum += sample * sample;
        }
        const volume = Math.min(1, Math.sqrt(sum / samples.length) * 6);
        level += (volume - level) * (volume > level ? 0.65 : 0.3);
        levels.unshift(level);
        levels.length = Math.min(levels.length, Math.ceil(width / step));
        lastSample = now;
      }

      ctx.clearRect(0, 0, width, height);
      const offset = still ? 0 : ((now - lastSample) / SAMPLE_MS) * step;
      for (let i = 0; i * step < width; i++) {
        const x = width - i * step - offset;
        const filled = i < levels.length;
        const bar = (filled ? 2.5 : 2) * scale;
        const size = filled ? Math.max(bar, levels[i] * height * 0.9) : bar;
        ctx.fillStyle = filled ? color : borderTopColor;
        ctx.globalAlpha = filled ? 0.85 : 0.5;
        ctx.beginPath();
        ctx.roundRect(x - bar / 2, (height - size) / 2, bar, size, bar / 2);
        ctx.fill();
      }
      if (!still) {
        frame = requestAnimationFrame(draw);
      }
    };

    frame = requestAnimationFrame(draw);
    return () => {
      cancelAnimationFrame(frame);
      void audio.close();
    };
  }, [stream, still]);

  return (
    <canvas
      ref={ref}
      aria-hidden="true"
      className="h-8 min-w-0 flex-1 border-muted-foreground text-foreground/70 rtl:-scale-x-100"
    />
  );
}

const DICTATION_SHORTCUT = 'ctrl+shift+d';
const TRANSCRIPTION_TIMEOUT_MS = 1500;

type DictationState =
  | { status: 'idle' | 'starting' | 'transcribing' }
  | { status: 'recording'; stream: MediaStream };

interface Recording {
  recognition: Recognition;
  stream?: MediaStream;
  timeout?: number;
  segments: string[];
}

function stopMicrophone(stream: MediaStream) {
  for (const track of stream.getTracks()) {
    track.stop();
  }
}

function release({ recognition, stream, timeout }: Recording) {
  window.clearTimeout(timeout);
  if (stream) {
    stopMicrophone(stream);
  }
  recognition.onend = null;
  recognition.onresult = null;
  recognition.onerror = null;
  recognition.abort();
}

export function PromptInputDictation() {
  const { icons, disabled, groupRef, textareaRef, announce, setText } =
    usePromptInput('PromptInputDictation');
  const Recognizer = useHydrated() ? getRecognition() : undefined;
  const unsupported = Recognizer === null;
  const active = useRef<Recording | null>(null);
  const [state, setState] = useState<DictationState>({ status: 'idle' });
  const dictating = state.status !== 'idle';
  const transcribing = state.status === 'transcribing';

  useEffect(() => {
    if (!dictating) {
      return;
    }
    const group = groupRef.current;
    group?.setAttribute('data-dictating', '');
    return () => {
      group?.removeAttribute('data-dictating');
      if (active.current) {
        release(active.current);
        active.current = null;
      }
    };
  }, [dictating, groupRef]);

  function reset(message?: string) {
    if (active.current) {
      release(active.current);
      active.current = null;
    }
    setState({ status: 'idle' });
    if (message) {
      announce(message);
      textareaRef.current?.focus();
    }
  }

  async function start() {
    if (!Recognizer || active.current || disabled) {
      return;
    }
    const recognition = new Recognizer();
    const recording: Recording = { recognition, segments: [] };
    active.current = recording;
    setState({ status: 'starting' });
    haptic();

    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    } catch {
      if (active.current === recording) {
        reset('Microphone access is blocked');
      }
      return;
    }
    // Permission may arrive after the user cancels or leaves the conversation.
    if (active.current !== recording) {
      stopMicrophone(stream);
      return;
    }
    recording.stream = stream;
    setState({ status: 'recording', stream });
    recognition.continuous = true;
    recognition.interimResults = true;
    recognition.lang = document.documentElement.lang || navigator.language;
    recognition.onerror = ({ error }) => {
      if (error !== 'no-speech') {
        const blocked =
          error === 'not-allowed' || error === 'service-not-allowed';
        reset(
          blocked
            ? 'Speech recognition is blocked'
            : 'Speech recognition stopped',
        );
      }
    };
    function listen() {
      // The browser restarts result indices at zero after a pause.
      const { segments } = recording;
      const offset = segments.length;
      recognition.onresult = ({ results, resultIndex }) => {
        segments.length = offset + resultIndex;
        for (let i = resultIndex; i < results.length; i++) {
          segments.push(results[i][0].transcript);
        }
      };
      try {
        recognition.start();
      } catch {
        reset('Speech recognition stopped');
      }
    }
    recognition.onend = listen;
    announce('Recording. Press Escape to cancel.');
    listen();
  }

  function stop(action: 'insert' | 'send' | 'cancel') {
    const recording = active.current;
    if (!recording || transcribing) {
      return;
    }
    haptic();
    if (action === 'cancel' || !recording.stream) {
      reset(
        action === 'cancel' ? 'Recording discarded' : 'Didn’t catch anything',
      );
      return;
    }
    stopMicrophone(recording.stream);
    recording.stream = undefined;
    setState({ status: 'transcribing' });
    const { recognition } = recording;
    const finish = () => {
      const field = textareaRef.current;
      const text = recording.segments.join(' ').replace(/\s+/g, ' ').trim();
      if (!field || !text) {
        reset('Didn’t catch anything');
        return;
      }
      reset();
      const before = field.value.slice(0, field.selectionStart);
      const transcript = before && !/\s$/.test(before) ? ' ' + text : text;
      if (action === 'send') {
        const value =
          before + transcript + field.value.slice(field.selectionEnd);
        flushSync(() => setText(value));
        field.form?.requestSubmit();
      } else {
        insertText(field, transcript);
      }
    };
    recognition.onend = finish;
    recording.timeout = window.setTimeout(finish, TRANSCRIPTION_TIMEOUT_MS);
    try {
      recognition.stop();
    } catch {
      finish();
    }
  }

  useHotkeys(
    {
      [DICTATION_SHORTCUT]: () => {
        if (dictating) {
          return stop('insert');
        }
        const owner =
          document.querySelector('[data-dictating]') ??
          document.activeElement?.closest('[data-slot="prompt-input"]');
        if (disabled || (owner && !owner.contains(groupRef.current))) {
          return false;
        }
        return void start();
      },
      escape: () => {
        if (!dictating) {
          return false;
        }
        return stop('cancel');
      },
    },
    { enabled: !!Recognizer, capture: dictating },
  );

  return (
    <>
      <TooltipButton
        label="Dictate"
        size="icon"
        tooltip={
          unsupported ? (
            'Dictation is unavailable in this browser'
          ) : (
            <Shortcut label="Dictate" hotkey={DICTATION_SHORTCUT} />
          )
        }
        aria-disabled={unsupported}
        className="aria-disabled:opacity-50"
        disabled={disabled || dictating}
        onClick={start}
      >
        <icons.MicIcon />
      </TooltipButton>
      {dictating && (
        <div
          role="group"
          aria-label="Dictation"
          className="absolute inset-px z-20 flex items-center gap-2 rounded-(--composer-radius-inner) bg-background p-1.75 dark:bg-card"
        >
          <TooltipButton
            label="Cancel dictation"
            size="icon"
            variant="outline"
            tooltip={<Shortcut label="Cancel" hotkey="escape" />}
            className="rounded-full"
            disabled={transcribing}
            onClick={() => stop('cancel')}
          >
            <icons.XIcon />
          </TooltipButton>
          <div className="relative flex min-w-0 flex-1 items-center px-2">
            {transcribing && (
              <span className="flex h-8 flex-1 items-center justify-center text-sm shimmer motion-safe:animate-in motion-safe:animation-duration-200 motion-safe:fade-in-0">
                Transcribing…
              </span>
            )}
            {state.status === 'recording' && <Waveform stream={state.stream} />}
          </div>
          <TooltipButton
            label="Stop and insert text"
            size="icon"
            variant="secondary"
            tooltip={<Shortcut label="Stop" hotkey={DICTATION_SHORTCUT} />}
            className="relative rounded-full"
            disabled={transcribing}
            onClick={() => stop('insert')}
          >
            {!transcribing && (
              <span
                aria-hidden="true"
                className="absolute -inset-1 rounded-full border border-foreground/15 motion-safe:animate-pulse"
              />
            )}
            <icons.SquareIcon className="fill-current" />
          </TooltipButton>
          <TooltipButton
            label="Send now"
            tooltip="Send"
            size="icon"
            variant="default"
            className="rounded-full"
            disabled={transcribing}
            onClick={() => stop('send')}
          >
            <icons.ArrowUpIcon />
          </TooltipButton>
        </div>
      )}
    </>
  );
}

export function PromptInputMeter() {
  const { maxLength, text, announce } = usePromptInput('PromptInputMeter');
  const left = maxLength - text.length;
  const visible = maxLength > 0 && text.length >= maxLength * 0.8;
  const over = left < 0;
  const previous = useRef({ visible, over });

  useEffect(() => {
    if (visible) {
      if (over && !previous.current.over) {
        announce(`Over the ${maxLength.toLocaleString()} character limit`);
      } else if (!previous.current.visible) {
        announce(`${left.toLocaleString()} characters left`);
      }
    }
    previous.current = { visible, over };
  }, [announce, visible, over, left, maxLength]);

  if (!visible) {
    return null;
  }
  const count = Math.abs(left);
  const unit = count === 1 ? 'character' : 'characters';
  const remaining = over ? 'over the limit' : 'left';
  return (
    <span
      role="img"
      aria-label={`${count.toLocaleString()} ${unit} ${remaining}`}
      className={cn(
        'px-1 text-xs tabular-nums motion-safe:animate-in motion-safe:animation-duration-150 motion-safe:fade-in-0',
        over ? 'text-destructive' : 'text-muted-foreground',
      )}
    >
      {left.toLocaleString()}
    </span>
  );
}

export function PromptInputMeta({ children }: { children: ReactNode }) {
  return (
    <div
      data-slot="prompt-input-meta"
      className="-mt-1 flex min-h-6 items-center justify-end gap-3 px-3.5"
    >
      {children}
    </div>
  );
}
