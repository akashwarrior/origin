import { useId, type ReactNode, type SVGProps } from 'react';

import { cn } from '@/lib/utils';

import styles from './glyphs.module.css';

type GlyphProps = Omit<
  SVGProps<SVGSVGElement>,
  'children' | 'viewBox' | 'seed'
>;

function Mark({
  className,
  children,
  ...props
}: GlyphProps & { children: ReactNode }) {
  return (
    <svg
      viewBox="0 0 20 20"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.6}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
      className={cn('size-4 shrink-0', className)}
      {...props}
    >
      {children}
    </svg>
  );
}

export function WorkingMark(props: GlyphProps) {
  return (
    <Mark {...props}>
      <g className="origin-center motion-safe:animate-[mark-breathe_1.6s_ease-in-out_infinite]">
        <path d="M8.25 3v5.25H3M11.75 3v5.25H17M3 11.75h5.25V17M17 11.75h-5.25V17" />
      </g>
    </Mark>
  );
}

export function ThinkingMark(props: GlyphProps) {
  return (
    <Mark {...props}>
      <path d="M3 5.75 9.75 10 3 14.25M2.75 10h7" />
      <path d="M16.25 4.5c-2.6 3.2-2.6 7.8 0 11" />
    </Mark>
  );
}

const DITHER = [
  ['var(--chart-5)', 'var(--primary)'],
  ['var(--chart-4)', 'var(--chart-1)'],
  ['var(--chart-2)', 'var(--chart-3)'],
] as const;

export function DitherOrb({
  seed = 0,
  className,
  ...props
}: GlyphProps & { seed?: number }) {
  const id = useId();
  const [light, shadow] = DITHER[seed % DITHER.length];
  const orbit = 'motion-safe:animate-[spin_5s_linear_infinite]';
  return (
    <svg
      viewBox="0 0 20 20"
      aria-hidden
      className={cn('size-4 shrink-0', className)}
      {...props}
    >
      <defs>
        <pattern
          id={`${id}d`}
          width="1.6"
          height="1.6"
          patternUnits="userSpaceOnUse"
        >
          <rect width="1" height="1" fill={light} />
        </pattern>
        <pattern
          id={`${id}f`}
          width="1.6"
          height="1.6"
          patternUnits="userSpaceOnUse"
        >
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
          <g className={cn('origin-center [transform-box:view-box]', orbit)}>
            <circle cx="10" cy="10" r="8" fill={`url(#${id}g)`} />
          </g>
        </mask>
        <mask id={`${id}n`}>
          <g className={cn('origin-center [transform-box:view-box]', orbit)}>
            <circle cx="10" cy="10" r="8" fill={`url(#${id}h)`} />
          </g>
        </mask>
        <clipPath id={`${id}c`}>
          <circle cx="10" cy="10" r="8" />
        </clipPath>
      </defs>
      <g clipPath={`url(#${id}c)`}>
        <circle cx="10" cy="10" r="8" fill={shadow} />
        <rect
          width="20"
          height="20"
          fill={`url(#${id}d)`}
          mask={`url(#${id}m)`}
        />
        <rect
          width="20"
          height="20"
          fill={`url(#${id}f)`}
          mask={`url(#${id}n)`}
        />
      </g>
    </svg>
  );
}

export function orbSeed(id: string | undefined) {
  let hash = 0;
  for (const char of id ?? '') {
    hash = (hash * 31 + char.charCodeAt(0)) | 0;
  }
  return Math.abs(hash);
}

type Point = [number, number];

const ringOf = (count: number, radius: number): Point[] =>
  Array.from({ length: count }, (_, i) => {
    const angle = ((-90 + (360 / count) * i) * Math.PI) / 180;
    return [10 + Math.cos(angle) * radius, 10 + Math.sin(angle) * radius];
  });

function DotMark({
  className,
  children,
  ...props
}: GlyphProps & { children: ReactNode }) {
  return (
    <svg
      viewBox="0 0 20 20"
      fill="currentColor"
      aria-hidden
      className={cn('size-4 shrink-0', className)}
      {...props}
    >
      {children}
    </svg>
  );
}

function circles(points: Point[]) {
  const r = points.length > 6 ? 1.45 : 1.75;
  return points.map(([cx, cy], index) => (
    <circle key={index} cx={cx} cy={cy} r={r} />
  ));
}

function pulse(dots: ReactNode[]) {
  return (
    <>
      {dots[0]}
      <g className={styles.pulse}>{dots.slice(1)}</g>
    </>
  );
}

const MATRIX = [2.75, 7.58, 12.42, 17.25];
const CENTER = [5, 6, 9, 10];
const RING = [1, 2, 7, 11, 14, 13, 8, 4];

function matrixDot(index: number) {
  return (
    <circle
      key={index}
      cx={MATRIX[index % 4]}
      cy={MATRIX[Math.floor(index / 4)]}
      r={1.7}
    />
  );
}

const centerDots = CENTER.map(matrixDot);
const outerDots = [0, 1, 2, 3, 4, 7, 8, 11, 12, 13, 14, 15].map(matrixDot);
const ringDots = RING.map((index, step) => (
  <g
    key={index}
    className={styles.step}
    opacity={0.6}
    style={{ animationDelay: `${step * 150}ms` }}
  >
    {matrixDot(index)}
  </g>
));

export function WorkingDots(props: GlyphProps) {
  return (
    <DotMark {...props}>
      <g opacity={0.6}>{centerDots}</g>
      {ringDots}
    </DotMark>
  );
}

export function PulsingDots(props: GlyphProps) {
  return (
    <DotMark {...props}>
      <g className={styles.step} opacity={0.5}>
        {centerDots}
      </g>
      <g
        className={styles.step}
        opacity={0.5}
        style={{ animationDelay: '190ms' }}
      >
        {outerDots}
      </g>
    </DotMark>
  );
}

const queuedDots = circles(ringOf(8, 6.5));
const waitingDots = pulse(
  circles([
    [10, 10],
    [10, 5],
    [15, 10],
    [10, 15],
    [5, 10],
  ]),
);
const idleDots = circles([
  [5, 7.5],
  [10, 7.5],
  [15, 7.5],
  [5, 12.5],
  [10, 12.5],
  [15, 12.5],
]);
const doneDots = circles([
  [3.5, 10],
  [7, 13.5],
  [10.5, 10],
  [14, 6.5],
  [17.5, 3],
]);
const failedDots = circles([
  [10, 10],
  [5, 5],
  [15, 5],
  [15, 15],
  [5, 15],
]);

export function QueuedDots(props: GlyphProps) {
  return (
    <DotMark {...props}>
      <g opacity={0.35}>{queuedDots}</g>
    </DotMark>
  );
}

export function WaitingDots(props: GlyphProps) {
  return <DotMark {...props}>{waitingDots}</DotMark>;
}

export function IdleDots(props: GlyphProps) {
  return (
    <DotMark {...props}>
      <g className={styles.breathe} opacity={0.45}>
        {idleDots}
      </g>
    </DotMark>
  );
}

export function DoneDots(props: GlyphProps) {
  return <DotMark {...props}>{doneDots}</DotMark>;
}

export function FailedDots(props: GlyphProps) {
  return <DotMark {...props}>{failedDots}</DotMark>;
}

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
const subagentDots = SUBAGENT_SHAPES.map(circles);
const SUBAGENT_TINTS = [
  'text-chart-1',
  'text-chart-2',
  'text-chart-3',
  'text-chart-4',
  'text-chart-5',
];

export function SubagentDots({
  seed = 0,
  pace = 'still',
  className,
  ...props
}: GlyphProps & {
  seed?: number;
  pace?: 'still' | 'wait' | 'queued';
}) {
  const dots = subagentDots[seed % subagentDots.length];
  const tint =
    pace === 'queued'
      ? 'text-muted-foreground'
      : SUBAGENT_TINTS[seed % SUBAGENT_TINTS.length];
  return (
    <DotMark
      className={cn(tint, className)}
      opacity={pace === 'queued' ? 0.35 : 1}
      {...props}
    >
      {pace === 'wait' ? pulse(dots) : dots}
    </DotMark>
  );
}
