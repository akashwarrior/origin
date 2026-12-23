"use client";

import { motion, useReducedMotion } from "motion/react";
import { useId, type SVGProps } from "react";

import { cn } from "@/lib/utils";

/**
 * Session and subagent glyphs default to 16px, inherit currentColor and respect reduced motion.
 */

/** Extra SVG attributes (`data-icon`, `aria-*`) pass through, so a glyph sits where an icon would. */
type GlyphProps = Omit<SVGProps<SVGSVGElement>, "children" | "viewBox" | "seed">;

/* Activity marks: strokes, for the chat's activity line */

function Mark({ className, children, ...props }: GlyphProps & { children: React.ReactNode }) {
  return (
    <svg
      viewBox="0 0 20 20"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.6}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
      className={cn("size-4 shrink-0", className)}
      {...props}
    >
      {children}
    </svg>
  );
}

/** Working (the "Working…" brackets): four corners closing round a point, breathing in and out. */
export function WorkingMark(props: GlyphProps) {
  return (
    <Mark {...props}>
      <g className="origin-center motion-safe:animate-[mark-breathe_1.6s_ease-in-out_infinite]">
        <path d="M8.25 3v5.25H3M11.75 3v5.25H17M3 11.75h5.25V17M17 11.75h-5.25V17" />
      </g>
    </Mark>
  );
}

/** Thinking (the "Thinking…" rays): three lines meeting at a point, facing an open arc. */
export function ThinkingMark(props: GlyphProps) {
  return (
    <Mark {...props}>
      <path d="M3 5.75 9.75 10 3 14.25M2.75 10h7" />
      <path d="M16.25 4.5c-2.6 3.2-2.6 7.8 0 11" />
    </Mark>
  );
}

/* Dithered orbs: a subagent as a sphere shaded with a dot dither, its light slowly orbiting */

/** Its two colours, picked by `seed` so each subagent keeps one: the lit dots and the shadow. */
const DITHER = [
  ["var(--chart-5)", "var(--primary)"],
  ["var(--chart-4)", "var(--chart-1)"],
  ["var(--chart-2)", "var(--chart-3)"],
] as const;

/**
 * A subagent at work: dots fill the sphere where the light falls and thin out into its shadow, an
 * ordered-dither look, the light slowly orbiting. Holds still under reduced motion.
 */
export function DitherOrb({ seed = 0, className, ...props }: GlyphProps & { seed?: number }) {
  const id = useId();
  const [light, shadow] = DITHER[seed % DITHER.length];
  const orbit = "motion-safe:animate-[spin_5s_linear_infinite]";
  return (
    <svg viewBox="0 0 20 20" aria-hidden className={cn("size-4 shrink-0", className)} {...props}>
      <defs>
        <pattern id={`${id}d`} width="1.6" height="1.6" patternUnits="userSpaceOnUse">
          <rect width="1" height="1" fill={light} />
        </pattern>
        <pattern id={`${id}f`} width="1.6" height="1.6" patternUnits="userSpaceOnUse">
          <rect width="1.6" height="1.6" fill={light} />
          <rect x="1" y="1" width=".6" height=".6" fill={shadow} />
        </pattern>
        <radialGradient id={`${id}g`} cx="32%" cy="30%" r="78%">
          <stop offset="0" stopColor="white" />
          <stop offset="0.45" stopColor="white" stopOpacity="0.85" />
          <stop offset="1" stopColor="white" stopOpacity="0" />
        </radialGradient>
        <radialGradient id={`${id}h`} cx="32%" cy="30%" r="34%">
          <stop offset="0" stopColor="white" />
          <stop offset="1" stopColor="white" stopOpacity="0" />
        </radialGradient>
        <mask id={`${id}m`}>
          <g className={cn("origin-center [transform-box:view-box]", orbit)}>
            <circle cx="10" cy="10" r="8" fill={`url(#${id}g)`} />
          </g>
        </mask>
        <mask id={`${id}n`}>
          <g className={cn("origin-center [transform-box:view-box]", orbit)}>
            <circle cx="10" cy="10" r="8" fill={`url(#${id}h)`} />
          </g>
        </mask>
        <clipPath id={`${id}c`}>
          <circle cx="10" cy="10" r="8" />
        </clipPath>
      </defs>
      <g clipPath={`url(#${id}c)`}>
        <circle cx="10" cy="10" r="8" fill={shadow} />
        <rect width="20" height="20" fill={`url(#${id}d)`} mask={`url(#${id}m)`} />
        <rect width="20" height="20" fill={`url(#${id}f)`} mask={`url(#${id}n)`} />
      </g>
    </svg>
  );
}

/** A stable orb colour for an id, so a subagent keeps the same orb wherever it appears. */
export function orbSeed(id: string | undefined) {
  let hash = 0;
  for (const char of id ?? "") hash = (hash * 31 + char.charCodeAt(0)) | 0;
  return Math.abs(hash);
}

/* Session status dots */

type Point = [number, number];

const ringOf = (count: number, radius: number): Point[] =>
  Array.from({ length: count }, (_, i) => {
    const angle = ((-90 + (360 / count) * i) * Math.PI) / 180;
    return [10 + Math.cos(angle) * radius, 10 + Math.sin(angle) * radius];
  });

/**
 * Dots on the 20×20 grid. `motion`: "pulse" holds the first dot while the rest pulse together;
 * "breathe" rises and falls slowly, all together. `dim` draws every dot faint. Still under reduced motion.
 */
function Dots({
  dots,
  motion: mode,
  dim,
  className,
  ...props
}: GlyphProps & {
  dots: Point[];
  motion?: "pulse" | "breathe";
  dim?: boolean;
}) {
  const reduce = useReducedMotion();
  const r = dots.length > 6 ? 1.45 : 1.75;
  return (
    <svg
      viewBox="0 0 20 20"
      fill="currentColor"
      aria-hidden
      className={cn("size-4 shrink-0", className)}
      {...props}
    >
      {dots.map(([cx, cy], index) => {
        if (!mode || reduce || (mode === "pulse" && index === 0))
          return (
            <circle key={index} cx={cx} cy={cy} r={r} opacity={dim ? 0.35 : mode === "breathe" ? 0.45 : 1} />
          );
        const opacity = mode === "breathe" ? [0.25, 0.6, 0.25] : [0.2, 1, 0.2];
        return (
          <motion.circle
            key={index}
            cx={cx}
            cy={cy}
            r={r}
            initial={{ opacity: opacity[0] }}
            animate={{ opacity }}
            transition={{ duration: mode === "breathe" ? 3.6 : 1.2, ease: "easeInOut", repeat: Infinity }}
          />
        );
      })}
    </svg>
  );
}

/** A 4×4 dot grid without its corners: positions of row/column 0–3 on the 20×20 grid. */
const MATRIX = [2.75, 7.58, 12.42, 17.25];
/** The ring of the grid, clockwise from the top, and its centre (by index in the 4×4 grid). */
const MATRIX_RING = [1, 2, 7, 11, 14, 13, 8, 4];
const MATRIX_CENTRE = [5, 6, 9, 10];

/**
 * Working: a 4×4 dot grid without its corners, the light stepping round its ring while the centre
 * holds (after transitions.dev's matrix loader). Still under reduced motion.
 */
export function WorkingDots({ className, ...props }: GlyphProps) {
  const reduce = useReducedMotion();
  const cycle = 1.2;
  return (
    <svg
      viewBox="0 0 20 20"
      fill="currentColor"
      aria-hidden
      className={cn("size-4 shrink-0", className)}
      {...props}
    >
      {[...MATRIX_CENTRE, ...MATRIX_RING].map((index) => {
        const cx = MATRIX[index % 4];
        const cy = MATRIX[Math.floor(index / 4)];
        const step = MATRIX_RING.indexOf(index);
        if (step === -1 || reduce) return <circle key={index} cx={cx} cy={cy} r={1.7} opacity={0.6} />;
        return (
          <motion.circle
            key={index}
            cx={cx}
            cy={cy}
            r={1.7}
            initial={{ opacity: 0.25 }}
            animate={{ opacity: [0.25, 1, 0.25, 0.25] }}
            transition={{
              duration: cycle,
              times: [0, 0.15, 0.45, 1],
              ease: "easeInOut",
              repeat: Infinity,
              delay: (step * cycle) / 8,
            }}
          />
        );
      })}
    </svg>
  );
}

const NOT_STARTED_DOTS = ringOf(8, 6.5);
const WAITING_DOTS: Point[] = [
  [10, 10],
  [10, 5],
  [15, 10],
  [10, 15],
  [5, 10],
];
const SLEEPING_DOTS: Point[] = [
  [5, 7.5],
  [10, 7.5],
  [15, 7.5],
  [5, 12.5],
  [10, 12.5],
  [15, 12.5],
];
const DONE_DOTS: Point[] = [
  [3.5, 10],
  [7, 13.5],
  [10.5, 10],
  [14, 6.5],
  [17.5, 3],
];
const FAILED_DOTS: Point[] = [
  [10, 10],
  [5, 5],
  [15, 5],
  [15, 15],
  [5, 15],
];

/** Not started: a ring of dots, faint. */
export function NotStartedDots(props: GlyphProps) {
  return <Dots dots={NOT_STARTED_DOTS} dim {...props} />;
}

/** Waiting for you: a plus, its centre held while the arms pulse. */
export function WaitingDots(props: GlyphProps) {
  return <Dots dots={WAITING_DOTS} motion="pulse" {...props} />;
}

/** Sleeping (a session's machine, or a subagent you stopped): a 3×2 grid breathing slowly. */
export function SleepingDots(props: GlyphProps) {
  return <Dots dots={SLEEPING_DOTS} motion="breathe" {...props} />;
}

/** Done: a check drawn in dots. */
export function DoneDots(props: GlyphProps) {
  return <Dots dots={DONE_DOTS} {...props} />;
}

/** Stopped with an error: an X of dots. */
export function FailedDots(props: GlyphProps) {
  return <Dots dots={FAILED_DOTS} {...props} />;
}

/* A subagent's mark: its own dot shape and tint (from its id), so it reads as itself everywhere */

const SUBAGENT_SHAPES: Point[][] = [
  [
    [10, 4.5],
    [7.5, 9],
    [12.5, 9],
    [5, 13.5],
    [10, 13.5],
    [15, 13.5],
  ],
  [
    [5, 5],
    [10, 5],
    [15, 5],
    [15, 10],
    [15, 15],
    [10, 15],
    [5, 15],
    [5, 10],
  ],
  [[10, 10], ...ringOf(6, 4.6)],
  ringOf(5, 6),
];
const SUBAGENT_TINTS = ["text-chart-1", "text-chart-2", "text-chart-3", "text-chart-4", "text-chart-5"];

/**
 * A subagent as its own dot shape and tint, picked by `seed` (`orbSeed` of its thread id): still where
 * it only names the subagent (a link, a tab), pulsing while it waits on its own subagents, faint while
 * it is queued.
 */
export function SubagentDots({
  seed = 0,
  pace = "still",
  className,
  ...props
}: GlyphProps & {
  seed?: number;
  pace?: "still" | "wait" | "queued";
}) {
  return (
    <Dots
      dots={SUBAGENT_SHAPES[seed % SUBAGENT_SHAPES.length]}
      motion={pace === "wait" ? "pulse" : undefined}
      dim={pace === "queued"}
      className={cn(
        pace === "queued" ? "text-muted-foreground" : SUBAGENT_TINTS[seed % SUBAGENT_TINTS.length],
        className,
      )}
      {...props}
    />
  );
}

/**
 * Waiting on subagents: the 4×4 dot grid's centre lighting, then its edge, again and again (after
 * transitions.dev's matrix pulse). Still under reduced motion.
 */
export function PulsingDots({ className, ...props }: GlyphProps) {
  const reduce = useReducedMotion();
  return (
    <svg
      viewBox="0 0 20 20"
      fill="currentColor"
      aria-hidden
      className={cn("size-4 shrink-0", className)}
      {...props}
    >
      {Array.from({ length: 16 }, (_, index) => {
        const cx = MATRIX[index % 4];
        const cy = MATRIX[Math.floor(index / 4)];
        if (reduce) return <circle key={index} cx={cx} cy={cy} r={1.7} opacity={0.5} />;
        return (
          <motion.circle
            key={index}
            cx={cx}
            cy={cy}
            r={1.7}
            initial={{ opacity: 0.25 }}
            animate={{ opacity: [0.25, 1, 0.25, 0.25] }}
            transition={{
              duration: 1.2,
              times: [0, 0.15, 0.45, 1],
              ease: "easeInOut",
              repeat: Infinity,
              delay: MATRIX_CENTRE.includes(index) ? 0 : 0.19,
            }}
          />
        );
      })}
    </svg>
  );
}
