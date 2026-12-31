import type { Mode, TrialResult } from './trial';

export function verdict(trial: TrialResult) {
  if (trial.error) {
    return 'ERROR';
  }
  if (trial.mode === 'agent') {
    return trial.passed ? 'PASS' : 'FAIL';
  }
  return trial.passed === (trial.mode === 'oracle') ? 'EXPECTED' : 'UNEXPECTED';
}

const mean = (values: number[]) =>
  values.length ? values.reduce((a, b) => a + b, 0) / values.length : 0;
const quantile = (values: number[], q: number) => {
  if (!values.length) {
    return 0;
  }
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[
    Math.min(sorted.length - 1, Math.floor(q * (sorted.length - 1) + 0.5))
  ];
};
const k = (n: number) =>
  n >= 1000 ? `${(n / 1000).toFixed(n >= 100_000 ? 0 : 1)}k` : n.toFixed(0);
const pct = (n: number) => `${(n * 100).toFixed(0)}%`;
const money = (n: number) => `$${n.toFixed(4)}`;
const signed = (n: number, format: (n: number) => string) =>
  `${n > 0 ? '+' : n < 0 ? '−' : '±'}${format(Math.abs(n))}`;

type Summary = ReturnType<typeof summarize>;

function summarize(trials: TrialResult[]) {
  const scored = trials.filter(t => t.scorecard);
  const card = (pick: (t: TrialResult) => number) => mean(scored.map(pick));
  const runs = [...new Set(trials.map(t => t.run))].sort((a, b) => a - b);
  const passRateByRun = runs.map(run =>
    mean(trials.filter(t => t.run === run).map(t => Number(t.passed))),
  );
  const passes = trials.filter(t => t.passed).length;
  const totalCost = scored.reduce(
    (sum, t) => sum + (t.scorecard?.costUsd ?? 0),
    0,
  );
  return {
    passRate: mean(trials.map(t => Number(t.passed))),
    passRateByRun,
    checks: mean(
      trials.map(t => (t.checksTotal ? t.checksPassed / t.checksTotal : 0)),
    ),
    medianMinutes: quantile(
      scored.map(t => t.wallMs / 60_000),
      0.5,
    ),
    p90Minutes: quantile(
      scored.map(t => t.wallMs / 60_000),
      0.9,
    ),
    steps: card(t => t.scorecard!.steps),
    toolErrors: card(t => t.scorecard!.toolErrors),
    commandFailures: card(t => t.scorecard!.commandFailures),
    cacheHit: (() => {
      const cached = scored.reduce(
        (sum, t) => sum + t.scorecard!.cachedInputTokens,
        0,
      );
      const all =
        cached + scored.reduce((sum, t) => sum + t.scorecard!.inputTokens, 0);
      return all ? cached / all : 0;
    })(),
    uncached: card(t => t.scorecard!.inputTokens),
    cached: card(t => t.scorecard!.cachedInputTokens),
    output: card(t => t.scorecard!.outputTokens),
    reasoning: card(t => t.scorecard!.reasoningTokens),
    cost: card(t => t.scorecard!.costUsd),
    costPerPass: passes ? totalCost / passes : Number.NaN,
    firstStep: mean(scored.map(t => t.firstStepInputTokens ?? 0)),
    peak: mean(scored.map(t => t.peakInputTokens ?? 0)),
    subagents: card(t => t.scorecard!.subagentRuns),
    compactions: mean(trials.map(t => t.compactions)),
    prunes: mean(trials.map(t => t.prunes)),
    changesAfterCheck: mean(trials.map(t => t.changesAfterCheck)),
  };
}

export function report(
  trials: TrialResult[],
  meta: { started: string; mode: Mode; model: string },
) {
  if (meta.mode !== 'agent') {
    const reference = meta.mode === 'oracle';
    return [
      reference ? '# Reference solutions' : '# Untouched tasks',
      '',
      reference
        ? 'Every task must pass all checks.'
        : 'Every task must fail at least one check.',
      '',
      '| Task | Checks passed | Result |',
      '| --- | --- | --- |',
      ...trials.map(
        t =>
          `| ${t.task} | ${t.checksPassed}/${t.checksTotal} | ${verdict(t)} |`,
      ),
      ...trials.flatMap(t => {
        if (t.error) {
          return [`\n${t.task}\n\n    ${t.error.replaceAll('\n', '\n    ')}`];
        }
        if (!reference || t.passed) {
          return [];
        }
        return [
          `\n${t.task} failed ${Object.keys(t.checks)
            .filter(name => !t.checks[name])
            .join(', ')}`,
        ];
      }),
    ].join('\n');
  }
  const variants = [...new Set(trials.map(t => t.variant))];
  const tasks = [...new Set(trials.map(t => t.task))].sort();
  const byVariant = new Map<string, Summary>(
    variants.map(v => [v, summarize(trials.filter(t => t.variant === v))]),
  );
  const lines: string[] = [
    `# Eval report`,
    '',
    `${meta.started} · mode ${meta.mode} · model ${meta.model} · ${trials.length} trials · ${tasks.length} tasks`,
    '',
    '## Scorecard (mean per trial)',
    '',
    '| Variant | Pass | Pass by run | Checks | Time (median / p90) | Steps | Tool errors | Failed commands | Uncached in | Cached in | Cache hit | Output | Reasoning | Cost | Cost per pass | First step in | Peak step in | Subagents | Compactions | Prunes | Edits after check |',
    '| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |',
  ];
  for (const [variant, s] of byVariant) {
    lines.push(
      `| ${variant} | ${pct(s.passRate)} | ${s.passRateByRun.map(pct).join(' / ')} | ${pct(s.checks)} | ${s.medianMinutes.toFixed(1)} / ${s.p90Minutes.toFixed(1)} min | ${s.steps.toFixed(1)} | ${s.toolErrors.toFixed(1)} | ${s.commandFailures.toFixed(1)} | ${k(s.uncached)} | ${k(s.cached)} | ${pct(s.cacheHit)} | ${k(s.output)} | ${k(s.reasoning)} | ${money(s.cost)} | ${Number.isNaN(s.costPerPass) ? '–' : money(s.costPerPass)} | ${k(s.firstStep)} | ${k(s.peak)} | ${s.subagents.toFixed(1)} | ${s.compactions.toFixed(1)} | ${s.prunes.toFixed(1)} | ${s.changesAfterCheck.toFixed(1)} |`,
    );
  }
  const base = byVariant.get('full');
  if (base && byVariant.size > 1) {
    lines.push(
      '',
      '## Against `full`',
      '',
      'Differences within the pass-by-run spread are noise; rerun before believing them.',
      '',
      '| Variant | Pass | Checks | Cost | Uncached in | Cached in | Output | Steps |',
      '| --- | --- | --- | --- | --- | --- | --- | --- |',
    );
    for (const [variant, s] of byVariant) {
      if (variant === 'full') {
        continue;
      }
      lines.push(
        `| ${variant} | ${signed(s.passRate - base.passRate, pct)} | ${signed(s.checks - base.checks, pct)} | ${signed(s.cost - base.cost, money)} | ${signed(s.uncached - base.uncached, k)} | ${signed(s.cached - base.cached, k)} | ${signed(s.output - base.output, k)} | ${signed(s.steps - base.steps, n => n.toFixed(1))} |`,
      );
    }
  }
  lines.push(
    '',
    '## Per task (passes / trials, mean checks)',
    '',
    `| Task | ${variants.join(' | ')} |`,
    `| --- | ${variants.map(() => '---').join(' | ')} |`,
  );
  for (const task of tasks) {
    const cells = variants.map(variant => {
      const ts = trials.filter(t => t.task === task && t.variant === variant);
      return `${ts.filter(t => t.passed).length}/${ts.length}, ${pct(mean(ts.map(t => (t.checksTotal ? t.checksPassed / t.checksTotal : 0))))}`;
    });
    lines.push(`| ${task} | ${cells.join(' | ')} |`);
  }
  const failedChecks = new Map<string, number>();
  for (const t of trials) {
    for (const [check, ok] of Object.entries(t.checks)) {
      if (!ok) {
        failedChecks.set(
          `${t.task}/${check}`,
          (failedChecks.get(`${t.task}/${check}`) ?? 0) + 1,
        );
      }
    }
  }
  if (failedChecks.size) {
    lines.push('', '## Checks failed most', '');
    for (const [check, count] of [...failedChecks]
      .sort((a, b) => b[1] - a[1])
      .slice(0, 15)) {
      lines.push(`- ${check}: ${count}×`);
    }
  }
  const errors = trials.filter(t => t.error);
  if (errors.length) {
    lines.push('', '## Trial errors (infrastructure, not the agent)', '');
    for (const t of errors) {
      lines.push(`- ${t.variant} / ${t.task} / run ${t.run}: ${t.error}`);
    }
  }
  return lines.join('\n');
}
