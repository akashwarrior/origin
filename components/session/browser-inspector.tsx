'use client';

import { useState } from 'react';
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

import { cssColorBytes } from '@/components/session/css-color';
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
import type {
  ElementRect,
  InspectedElement,
} from '@/lib/sessions/session-types';

export type BrowserToolMode = 'select' | 'region' | 'draw';

type StyleDraft = Record<string, string>;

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
  const [r, g, b, a] = cssColorBytes(raw) ?? [0, 0, 0, 0];
  const hex = `#${[r, g, b].map(n => n.toString(16).padStart(2, '0')).join('')}`;
  return { hex, alpha: Math.round((a / 255) * 100) };
}

function clampPopoverPosition(
  anchor: ElementRect,
  containerWidth: number,
  containerHeight: number,
  cardWidth: number,
  cardHeight: number,
) {
  let left = anchor.x + anchor.width + 12;
  if (left + cardWidth > containerWidth - 12) {
    left = Math.max(12, anchor.x - cardWidth - 12);
  }
  if (left + cardWidth > containerWidth - 12) {
    left = Math.max(12, containerWidth - cardWidth - 12);
  }
  const top = Math.max(
    12,
    Math.min(containerHeight - cardHeight - 72, anchor.y),
  );
  return { left, top };
}

export function BrowserInspectorOverlay({
  visible,
  viewportWidth,
  viewportHeight,
  scaleX,
  scaleY,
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
  visible: boolean;
  viewportWidth: number;
  viewportHeight: number;
  scaleX: number;
  scaleY: number;
  tool: BrowserToolMode;
  onToolChange: (tool: BrowserToolMode) => void;
  hovered: InspectedElement | null;
  selected: InspectedElement | null;
  region: ElementRect | null;
  strokes: Array<Array<{ x: number; y: number }>>;
  styleEdits: StyleDraft;
  onStyleChange: (cssProp: string, value: string) => void;
  onResetStyles: () => void;
  onClear: () => void;
  sending: boolean;
  onSubmitPrompt: (description: string) => Promise<void>;
}) {
  const [prompt, setPrompt] = useState('');
  const [expanded, setExpanded] = useState(false);
  const [dragOffset, setDragOffset] = useState<{ x: number; y: number } | null>(
    null,
  );

  const activeBox = selected?.rect ?? hovered?.rect ?? null;
  const scaled = (rect: ElementRect): ElementRect => ({
    x: rect.x * scaleX,
    y: rect.y * scaleY,
    width: rect.width * scaleX,
    height: rect.height * scaleY,
  });

  const displayWidth = viewportWidth * scaleX;
  const displayHeight = viewportHeight * scaleY;
  const guideBox = activeBox ? scaled(activeBox) : null;
  const right = guideBox ? guideBox.x + guideBox.width : undefined;
  const bottom = guideBox ? guideBox.y + guideBox.height : undefined;
  const regionBox = region ? scaled(region) : null;
  const strokeBox = (() => {
    const pts = strokes.flat();
    if (!pts.length) {
      return null;
    }
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const p of pts) {
      if (p.x < minX) {
        minX = p.x;
      }
      if (p.y < minY) {
        minY = p.y;
      }
      if (p.x > maxX) {
        maxX = p.x;
      }
      if (p.y > maxY) {
        maxY = p.y;
      }
    }
    return scaled({
      x: minX,
      y: minY,
      width: Math.max(12, maxX - minX),
      height: Math.max(12, maxY - minY),
    });
  })();
  const popoverAnchor = selected
    ? scaled(selected.rect)
    : (regionBox ?? strokeBox);

  const cardWidth = expanded && selected ? 308 : 300;
  const cardHeight = expanded && selected ? 310 : 44;
  const basePos = popoverAnchor
    ? clampPopoverPosition(
        popoverAnchor,
        displayWidth,
        displayHeight,
        cardWidth,
        cardHeight,
      )
    : null;
  const cardPos = basePos
    ? {
        left: Math.max(
          8,
          Math.min(
            displayWidth - cardWidth - 8,
            basePos.left + (dragOffset?.x ?? 0),
          ),
        ),
        top: Math.max(
          8,
          Math.min(
            displayHeight - cardHeight - 68,
            basePos.top + (dragOffset?.y ?? 0),
          ),
        ),
      }
    : null;

  const startDrag = (event: React.MouseEvent) => {
    event.preventDefault();
    event.stopPropagation();
    const ox = dragOffset?.x ?? 0;
    const oy = dragOffset?.y ?? 0;
    const { clientX, clientY } = event;
    const onMove = (e: MouseEvent) => {
      setDragOffset({
        x: ox + e.clientX - clientX,
        y: oy + e.clientY - clientY,
      });
    };
    const onUp = () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  };

  const handleSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (sending || (!prompt.trim() && !Object.keys(styleEdits).length)) {
      return;
    }
    await onSubmitPrompt(prompt.trim());
  };

  const currentVal = (cssProp: string, fallback: string) =>
    styleEdits[cssProp] ?? fallback;
  const textColor = selected
    ? parseCssColor(currentVal('color', selected.styles.color))
    : { hex: '#ededed', alpha: 100 };
  const bgColor = selected
    ? parseCssColor(
        currentVal('background-color', selected.styles.backgroundColor),
      )
    : { hex: '#000000', alpha: 0 };
  const fontOptions =
    selected && !FONT_OPTIONS.includes(selected.styles.fontFamily)
      ? [selected.styles.fontFamily, ...FONT_OPTIONS]
      : FONT_OPTIONS;

  return (
    <div
      hidden={!visible}
      inert={sending}
      className="pointer-events-none absolute inset-0 overflow-hidden"
    >
      {guideBox ? (
        <svg className="absolute inset-0 size-full">
          <g stroke="var(--primary)" strokeOpacity="0.45" strokeDasharray="3 3">
            <line x1={guideBox.x} x2={guideBox.x} y2={displayHeight} />
            <line x1={right} x2={right} y2={displayHeight} />
            <line y1={guideBox.y} y2={guideBox.y} x2={displayWidth} />
            <line y1={bottom} y2={bottom} x2={displayWidth} />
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

      {regionBox ? (
        <div
          className="absolute border border-dashed border-blue-500 bg-blue-500/10"
          style={{
            left: regionBox.x,
            top: regionBox.y,
            width: Math.max(2, regionBox.width),
            height: Math.max(2, regionBox.height),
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
              points={pts.map(p => `${p.x * scaleX},${p.y * scaleY}`).join(' ')}
            />
          ))}
        </svg>
      ) : null}

      {cardPos && (selected || region || strokes.length > 0) ? (
        <div
          className="pointer-events-auto absolute z-20 rounded-xl border bg-popover/95 text-popover-foreground shadow-2xl backdrop-blur-md"
          style={{ left: cardPos.left, top: cardPos.top, width: cardWidth }}
          onClick={e => e.stopPropagation()}
          onMouseDown={e => e.stopPropagation()}
        >
          <form
            onSubmit={handleSubmit}
            className="flex items-center gap-1.5 px-2 py-1.5"
          >
            <TooltipButton
              size="icon-xs"
              onMouseDown={startDrag}
              label="Drag inspector"
              className="cursor-grab text-muted-foreground active:cursor-grabbing"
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
              disabled={
                sending ||
                (!prompt.trim() && Object.keys(styleEdits).length === 0)
              }
              label="Send change to Origin"
              className="rounded-full"
            >
              <ArrowUpIcon className="size-3.5" />
            </TooltipButton>
          </form>

          {expanded && selected ? (
            <div className="border-t px-3 py-2.5 text-xs">
              {selected.isMedia ? (
                <div className="space-y-2">
                  <InspectorSelect
                    label="Object fit"
                    value={currentVal('object-fit', selected.styles.objectFit)}
                    options={OBJECT_FIT_OPTIONS}
                    onChange={value => onStyleChange('object-fit', value)}
                  />
                  <InspectorInput
                    label="Opacity"
                    value={currentVal('opacity', selected.styles.opacity)}
                    onChange={val => onStyleChange('opacity', val)}
                  />
                  <InspectorInput
                    label="Width"
                    value={currentVal('width', selected.styles.width)}
                    onChange={val => onStyleChange('width', val)}
                  />
                  <InspectorInput
                    label="Height"
                    value={currentVal('height', selected.styles.height)}
                    onChange={val => onStyleChange('height', val)}
                  />
                  <InspectorInput
                    label="Min width"
                    value={currentVal('min-width', selected.styles.minWidth)}
                    onChange={val => onStyleChange('min-width', val)}
                  />
                </div>
              ) : (
                <div className="space-y-2">
                  <InspectorSelect
                    label="Font family"
                    value={currentVal(
                      'font-family',
                      selected.styles.fontFamily,
                    )}
                    options={fontOptions.map(font => ({
                      label: font,
                      value: font,
                    }))}
                    onChange={value => onStyleChange('font-family', value)}
                  />
                  <InspectorInput
                    label="Font size"
                    value={currentVal('font-size', selected.styles.fontSize)}
                    onChange={val => onStyleChange('font-size', val)}
                  />
                  <InspectorRow label="Text color">
                    <ColorField
                      label="Text color"
                      hex={textColor.hex}
                      alpha={textColor.alpha}
                      onChange={hex => onStyleChange('color', hex)}
                    />
                  </InspectorRow>
                  <InspectorInput
                    label="Opacity"
                    value={currentVal('opacity', selected.styles.opacity)}
                    onChange={val => onStyleChange('opacity', val)}
                  />
                  <InspectorRow label="Background">
                    <ColorField
                      label="Background"
                      hex={bgColor.hex}
                      alpha={bgColor.alpha}
                      onChange={hex => onStyleChange('background-color', hex)}
                    />
                  </InspectorRow>
                </div>
              )}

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

      <div
        className="pointer-events-auto absolute bottom-4 left-1/2 z-20 flex -translate-x-1/2 items-center gap-1 rounded-xl border bg-popover/95 p-1 text-popover-foreground shadow-xl backdrop-blur-md"
        onClick={event => event.stopPropagation()}
        onMouseDown={event => event.stopPropagation()}
      >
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

function InspectorSelect({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: string;
  options: { label: string; value: string }[];
  onChange: (value: string) => void;
}) {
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
  children: React.ReactNode;
}) {
  return (
    <div className="grid grid-cols-[88px_minmax(0,1fr)] items-center gap-2">
      <span className="truncate text-muted-foreground">{label}</span>
      {children}
    </div>
  );
}

function InspectorInput({
  label,
  value,
  onChange,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
}) {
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

function ColorField({
  label,
  hex,
  alpha,
  onChange,
}: {
  label: string;
  hex: string;
  alpha: number;
  onChange: (hex: string) => void;
}) {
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
