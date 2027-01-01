'use client';

import {
  type PointerEvent,
  type ReactNode,
  type SubmitEvent,
  useMemo,
  useRef,
  useState,
} from 'react';

import {
  ArrowUpIcon,
  BoxSelectIcon,
  GripVerticalIcon,
  MousePointer2Icon,
  PencilIcon,
  RotateCcwIcon,
  SlidersHorizontalIcon,
  Trash2Icon,
} from '@/components/common/contour';
import { TooltipButton } from '@/components/common/tooltip-button';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import {
  InputGroup,
  InputGroupAddon,
  InputGroupInput,
} from '@/components/ui/input-group';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Separator } from '@/components/ui/separator';
import { Toggle } from '@/components/ui/toggle';
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group';
import type { ElementRect, InspectedElement } from '@/lib/preview/messages';

export type BrowserToolMode = 'select' | 'region' | 'draw';

export interface Point {
  x: number;
  y: number;
}

const FONT_OPTIONS = [
  'Geist',
  'Inter',
  'System UI',
  'JetBrains Mono',
  'Georgia',
  'sans-serif',
];
const OBJECT_FIT_OPTIONS = [
  { value: 'fill', label: 'Fill' },
  { value: 'contain', label: 'Contain' },
  { value: 'cover', label: 'Cover' },
  { value: 'none', label: 'None' },
  { value: 'scale-down', label: 'Scale down' },
];

function parseCssColor(raw: string) {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 1;
  const context = canvas.getContext('2d');
  if (!context) {
    return { hex: '#000000', alpha: 0 };
  }
  context.fillStyle = 'transparent';
  context.fillStyle = raw;
  context.fillRect(0, 0, 1, 1);
  const [r, g, b, a] = context.getImageData(0, 0, 1, 1).data;
  const hex = `#${[r, g, b].map(n => n.toString(16).padStart(2, '0')).join('')}`;
  return { hex, alpha: Math.round((a / 255) * 100) };
}

function strokeBounds(strokes: Array<Point[]>) {
  if (!strokes.length) {
    return null;
  }
  let x = Infinity;
  let y = Infinity;
  let right = -Infinity;
  let bottom = -Infinity;
  for (const stroke of strokes) {
    for (const point of stroke) {
      x = Math.min(x, point.x);
      y = Math.min(y, point.y);
      right = Math.max(right, point.x);
      bottom = Math.max(bottom, point.y);
    }
  }
  return {
    x,
    y,
    width: Math.max(12, right - x),
    height: Math.max(12, bottom - y),
  };
}

export function BrowserInspectorOverlay({
  viewportWidth,
  viewportHeight,
  tool,
  onToolChange,
  hovered,
  selected,
  region,
  strokes,
  styleEdits,
  onStyleChange,
  onResetStyles,
  onClear,
  sending,
  onSubmitPrompt,
}: {
  viewportWidth: number;
  viewportHeight: number;
  tool: BrowserToolMode;
  onToolChange: (tool: BrowserToolMode) => void;
  hovered: InspectedElement | null;
  selected: InspectedElement | null;
  region: ElementRect | null;
  strokes: Array<Point[]>;
  styleEdits: Record<string, string>;
  onStyleChange: (cssProp: string, value: string) => void;
  onResetStyles: () => void;
  onClear: () => void;
  sending: boolean;
  onSubmitPrompt: (description: string) => Promise<void>;
}) {
  const [prompt, setPrompt] = useState('');
  const [expanded, setExpanded] = useState(false);
  const [offset, setOffset] = useState({ x: 0, y: 0 });
  const dragStart = useRef({ x: 0, y: 0 });

  const guideBox = selected?.rect ?? hovered?.rect;
  const right = guideBox ? guideBox.x + guideBox.width : undefined;
  const bottom = guideBox ? guideBox.y + guideBox.height : undefined;
  const strokeBox = useMemo(() => strokeBounds(strokes), [strokes]);
  const anchor = selected?.rect ?? region ?? strokeBox;
  const cardWidth = Math.min(
    expanded && selected ? 308 : 300,
    Math.max(0, viewportWidth - 16),
  );
  const cardHeight = expanded && selected ? 310 : 44;

  function cardPosition(box: ElementRect) {
    const right = box.x + box.width + 12;
    const left =
      right + cardWidth <= viewportWidth - 12
        ? right
        : Math.max(12, box.x - cardWidth - 12);
    const top = Math.max(12, Math.min(viewportHeight - cardHeight - 72, box.y));
    return {
      width: cardWidth,
      left: Math.max(
        8,
        Math.min(viewportWidth - cardWidth - 8, left + offset.x),
      ),
      top: Math.max(
        8,
        Math.min(viewportHeight - cardHeight - 68, top + offset.y),
      ),
    };
  }

  function startDrag(event: PointerEvent<HTMLButtonElement>) {
    if (event.button !== 0) {
      return;
    }
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    dragStart.current = {
      x: event.clientX - offset.x,
      y: event.clientY - offset.y,
    };
  }

  function drag(event: PointerEvent<HTMLButtonElement>) {
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      setOffset({
        x: event.clientX - dragStart.current.x,
        y: event.clientY - dragStart.current.y,
      });
    }
  }

  const canSubmit =
    !sending && Boolean(prompt.trim() || Object.keys(styleEdits).length);
  function handleSubmit(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    if (canSubmit) {
      void onSubmitPrompt(prompt.trim());
    }
  }

  function field(prop: keyof InspectedElement['styles'], label: string) {
    return {
      label,
      value: styleEdits[prop] ?? selected?.styles[prop] ?? '',
      onChange: (value: string) => onStyleChange(prop, value),
    };
  }

  const font = selected?.styles['font-family'];
  const fontOptions =
    font && !FONT_OPTIONS.includes(font)
      ? [font, ...FONT_OPTIONS]
      : FONT_OPTIONS;

  return (
    <div
      inert={sending}
      className="pointer-events-none absolute inset-0 overflow-hidden"
    >
      {guideBox ? (
        <svg className="absolute inset-0 size-full">
          <g stroke="var(--primary)" strokeOpacity="0.45" strokeDasharray="3 3">
            <line x1={guideBox.x} x2={guideBox.x} y2={viewportHeight} />
            <line x1={right} x2={right} y2={viewportHeight} />
            <line y1={guideBox.y} y2={guideBox.y} x2={viewportWidth} />
            <line y1={bottom} y2={bottom} x2={viewportWidth} />
          </g>
          <rect
            x={guideBox.x}
            y={guideBox.y}
            width={Math.max(1, guideBox.width)}
            height={Math.max(1, guideBox.height)}
            fill="var(--primary)"
            fillOpacity={selected ? 0.08 : 0.05}
            stroke="var(--primary)"
            strokeWidth={selected ? '1.5' : '1'}
          />
        </svg>
      ) : null}

      {region ? (
        <div
          className="absolute border border-dashed border-blue-500 bg-blue-500/10"
          style={{
            left: region.x,
            top: region.y,
            width: Math.max(2, region.width),
            height: Math.max(2, region.height),
          }}
        />
      ) : null}

      {strokes.length > 0 ? (
        <svg className="absolute inset-0 size-full">
          {strokes.map((pts, index) => (
            <polyline
              key={index}
              fill="none"
              stroke="#3b82f6"
              strokeWidth="2.5"
              strokeLinecap="round"
              strokeLinejoin="round"
              points={pts.map(p => `${p.x},${p.y}`).join(' ')}
            />
          ))}
        </svg>
      ) : null}

      {anchor ? (
        <div
          className="pointer-events-auto absolute z-20 rounded-xl border bg-popover/95 text-popover-foreground shadow-2xl backdrop-blur-md"
          style={cardPosition(anchor)}
        >
          <form
            onSubmit={handleSubmit}
            className="flex items-center gap-1.5 px-2 py-1.5"
          >
            <TooltipButton
              size="icon-xs"
              onPointerDown={startDrag}
              onPointerMove={drag}
              label="Drag inspector"
              className="cursor-grab touch-none text-muted-foreground active:cursor-grabbing"
            >
              <GripVerticalIcon className="size-3.5" />
            </TooltipButton>
            {selected && (
              <Toggle
                size="sm"
                pressed={expanded}
                onPressedChange={setExpanded}
                aria-label="Inspect styles"
                className="size-6 min-w-6 px-0"
              >
                <SlidersHorizontalIcon className="size-3.5" />
              </Toggle>
            )}
            <Input
              value={prompt}
              onChange={event => setPrompt(event.target.value)}
              aria-label="Describe a change"
              placeholder="Describe a change…"
              className="h-7 flex-1 border-0 px-1 text-xs shadow-none focus-visible:ring-0 md:text-xs dark:bg-transparent"
              autoFocus
            />
            <TooltipButton
              type="submit"
              variant="default"
              size="icon-xs"
              disabled={!canSubmit}
              label="Send change to Origin"
              className="rounded-full"
            >
              <ArrowUpIcon className="size-3.5" />
            </TooltipButton>
          </form>

          {expanded && selected ? (
            <div className="border-t px-3 py-2.5 text-xs">
              <div className="space-y-2">
                {selected.isMedia ? (
                  <>
                    <InspectorSelect
                      {...field('object-fit', 'Object fit')}
                      options={OBJECT_FIT_OPTIONS}
                    />
                    <InspectorInput {...field('opacity', 'Opacity')} />
                    <InspectorInput {...field('width', 'Width')} />
                    <InspectorInput {...field('height', 'Height')} />
                    <InspectorInput {...field('min-width', 'Min width')} />
                  </>
                ) : (
                  <>
                    <InspectorSelect
                      {...field('font-family', 'Font family')}
                      options={fontOptions.map(value => ({
                        label: value,
                        value,
                      }))}
                    />
                    <InspectorInput {...field('font-size', 'Font size')} />
                    <InspectorRow label="Text color">
                      <ColorField {...field('color', 'Text color')} />
                    </InspectorRow>
                    <InspectorInput {...field('opacity', 'Opacity')} />
                    <InspectorRow label="Background">
                      <ColorField
                        {...field('background-color', 'Background')}
                      />
                    </InspectorRow>
                  </>
                )}
              </div>

              <div className="mt-3 flex items-center justify-between border-t pt-2">
                <div className="flex items-center gap-1">
                  <TooltipButton
                    size="icon-xs"
                    label="Reset style tweaks"
                    onClick={onResetStyles}
                  >
                    <RotateCcwIcon className="size-3.5" />
                  </TooltipButton>
                  <TooltipButton
                    size="icon-xs"
                    label="Clear selection"
                    onClick={onClear}
                  >
                    <Trash2Icon className="size-3.5" />
                  </TooltipButton>
                </div>
                <Button variant="ghost" size="xs" onClick={onClear}>
                  Cancel
                </Button>
              </div>
            </div>
          ) : null}
        </div>
      ) : null}

      <div className="pointer-events-auto absolute bottom-4 left-1/2 z-20 flex -translate-x-1/2 items-center gap-1 rounded-xl border bg-popover/95 p-1 text-popover-foreground shadow-xl backdrop-blur-md">
        <ToggleGroup
          aria-label="Annotation tool"
          size="sm"
          spacing={1}
          value={[tool]}
          onValueChange={([next]) => {
            if (next === 'select' || next === 'region' || next === 'draw') {
              onToolChange(next);
            }
          }}
        >
          <ToggleGroupItem
            value="select"
            aria-label="Select element"
            className="px-0"
          >
            <MousePointer2Icon />
          </ToggleGroupItem>
          <ToggleGroupItem
            value="region"
            aria-label="Select region"
            className="px-0"
          >
            <BoxSelectIcon />
          </ToggleGroupItem>
          <ToggleGroupItem value="draw" aria-label="Annotate" className="px-0">
            <PencilIcon />
          </ToggleGroupItem>
        </ToggleGroup>
        <Separator orientation="vertical" className="my-1" />
        <TooltipButton
          label="Clear selection and annotations"
          disabled={!selected && !region && strokes.length === 0}
          onClick={onClear}
        >
          <Trash2Icon />
        </TooltipButton>
      </div>
    </div>
  );
}

interface FieldProps {
  label: string;
  value: string;
  onChange: (value: string) => void;
}

function InspectorSelect({
  label,
  value,
  options,
  onChange,
}: FieldProps & { options: Array<{ label: string; value: string }> }) {
  return (
    <InspectorRow label={label}>
      <Select
        items={options}
        value={value}
        onValueChange={next => {
          if (next !== null) {
            onChange(next);
          }
        }}
      >
        <SelectTrigger
          aria-label={label}
          size="sm"
          className="w-full min-w-0 text-xs data-[size=sm]:h-7"
        >
          <SelectValue className="truncate" />
        </SelectTrigger>
        <SelectContent>
          {options.map(option => (
            <SelectItem
              key={option.value}
              value={option.value}
              className="text-xs"
            >
              {option.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </InspectorRow>
  );
}

function InspectorRow({
  label,
  children,
}: {
  label: string;
  children: ReactNode;
}) {
  return (
    <div className="grid grid-cols-[88px_minmax(0,1fr)] items-center gap-2">
      <span className="truncate text-muted-foreground">{label}</span>
      {children}
    </div>
  );
}

function InspectorInput({ label, value, onChange }: FieldProps) {
  return (
    <InspectorRow label={label}>
      <Input
        aria-label={label}
        value={value}
        onChange={event => onChange(event.target.value)}
        className="h-7 px-2 font-mono text-xs md:text-xs"
      />
    </InspectorRow>
  );
}

function ColorField({ label, value, onChange }: FieldProps) {
  const { hex, alpha } = useMemo(() => parseCssColor(value), [value]);
  const [draft, setDraft] = useState<string | null>(null);
  return (
    <InputGroup className="h-7">
      <InputGroupAddon>
        <label
          className="relative size-4 cursor-pointer overflow-hidden rounded border bg-muted focus-within:ring-2 focus-within:ring-ring"
          style={{
            backgroundColor: `color-mix(in srgb, ${hex} ${alpha}%, transparent)`,
          }}
        >
          <input
            aria-label={`Pick ${label.toLowerCase()}`}
            type="color"
            value={hex}
            onChange={event => onChange(event.target.value)}
            className="sr-only"
          />
        </label>
      </InputGroupAddon>
      <InputGroupInput
        aria-label={`${label} hex`}
        value={draft ?? hex.slice(1)}
        onChange={event => {
          const clean = event.target.value
            .replace(/[^0-9a-fA-F]/g, '')
            .slice(0, 6);
          setDraft(clean);
          if (clean.length === 6) {
            onChange(`#${clean}`);
          }
        }}
        onBlur={() => setDraft(null)}
        className="h-7 min-w-0 font-mono text-xs md:text-xs"
      />
      <InputGroupAddon align="inline-end" className="font-mono text-[11px]">
        {alpha}%
      </InputGroupAddon>
    </InputGroup>
  );
}
