# Design rules

How Origin looks and moves. Follow these rules in new work.

## Brand

- `lib/brand.ts` defines the name, slug and branch prefix. The clover logo with a rounded-square
  opening lives in `components/common/logo.tsx` and `app/icon.svg`.
- Brand artwork: `components/common/brand-art.tsx` (`public/brand/folio.png`) on the landing and
  auth pages; working pages (home, sessions, review, settings) stay plain.
- Type: Inter for everything. Headlines are light (300) and only at 28px or larger, with
  `text-balance` and letter-spacing around -0.02em.

## Color & Theme Tokens

- All theming lives in shadcn's standard theme tokens in `app/globals.css` (`--background`,
  `--foreground`, `--primary`, `--muted`, `--sidebar-*`, `--chart-1`…`--chart-5`, `--radius`).
  Avoid adding custom semantic tokens or hand-editing stock `components/ui/*` components so new
  components added via the shadcn CLI work out of the box.
- Surfaces and text are neutral grays in both themes. Accent is royal blue (`--primary`, periwinkle
  in dark mode).
- Status colours use the chart tokens: `--chart-1` blue for running, `--chart-2` green for
  done/additions/passing checks/open PRs, `--chart-3` amber for pending, `--chart-4` purple for
  review/merged.
- One filled primary action per view; everything else stays neutral.
- Use theme tokens only, never literal colors in components.

## Surfaces

- Corners: shadcn's default `--radius` (0.625rem). Nested corners stay concentric.
- Prefer stock shadcn components and variants for menus, dialogs, tabs, radio groups, selects,
  switches, fields, inputs, sidebar and buttons.

## Motion

- Animate only what isn't used constantly; menus, keystrokes and row hovers change instantly or
  within 150ms on color or opacity.
- Never `transition-all`: name the transitioned properties.
- Respect reduced motion (`prefers-reduced-motion` and `[data-reduce-motion]`).

## Text

- Counts, timers and changing numbers use `tabular-nums`.
- Real punctuation in copy: "…", curly quotes, en dashes.
- Headings `text-balance`, multi-line card titles `text-pretty`.
