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
  const lines = [
    '# Origin agent evaluation',
    '',
    `${meta.started} · ${meta.model} · ${new Set(trials.map(t => t.task)).size} tasks · ${trials.length} trials`,
  ];
  const variants = Map.groupBy(trials, t => t.variant);
  if (variants.size > 1) {
    lines.push(
      '',
      '## Variant comparison',
      '',
      '| Variant | Success | Median | P95 | Mean calls | Spend |',
      '| --- | ---: | ---: | ---: | ---: | ---: |',
    );
    for (const [name, rows] of variants) {
      const s = summarize(rows);
      lines.push(
        `| ${name} | ${success(rows)} | ${s.median} | ${s.p95} | ${s.calls.toFixed(2)} | ${money(s.cost)} |`,
      );
    }
  }
  for (const [variant, group] of variants) {
    const passed = group.filter(t => t.passed);
    const recovery = group.filter(
      t => t.category === 'Tool failure' || t.category === 'Workspace recovery',
    );
    const { median, p95, cost, calls, failures, extras } = summarize(group);
    const commands = group.reduce(
      (sum, t) => sum + (t.scorecard?.commandFailures ?? 0),
      0,
    );
    const incomplete = group.filter(t => t.error);
    lines.push(
      '',
      `## ${variant === 'full' ? 'Full harness' : variant}`,
      '',
      '| Metric | Result |',
      '| --- | ---: |',
      `| Task success | ${success(group)} |`,
      `| Median completion time | ${median} |`,
      `| P95 completion time | ${p95} |`,
      `| Estimated model spend | ${money(cost)} |`,
      `| Cost per success, including failed attempts | ${passed.length ? money(cost / passed.length) : '—'} |`,
      `| Mean cost of passing trials | ${passed.length ? money(summarize(passed).cost / passed.length) : '—'} |`,
      `| Mean tool calls per trial | ${calls.toFixed(2)} (${group.reduce((sum, t) => sum + t.toolCalls, 0)} total) |`,
      `| Failed tool calls | ${failures} (${commands} command failures) |`,
      `| Files changed outside scope | ${extras} |`,
      `| Recovery success | ${success(recovery)} |`,
      `| Trial errors | ${incomplete.length} |`,
      '',
      '### By category',
      '',
      '| Category | Success |',
      '| --- | ---: |',
    );
    for (const [category, rows] of groups(group, t => t.category)) {
      lines.push(`| ${category} | ${success(rows)} |`);
    }
    lines.push(
      '',
      '### By task',
      '',
      '| Task | Success | Median | Mean calls | Failed calls | Extra files | Total cost |',
      '| --- | ---: | ---: | ---: | ---: | ---: | ---: |',
    );
    for (const [task, rows] of groups(group, t => t.task)) {
      const s = summarize(rows);
      lines.push(
        `| ${task} | ${success(rows)} | ${s.median} | ${s.calls.toFixed(1)} | ${s.failures} | ${s.extras} | ${money(s.cost)} |`,
      );
    }
    const failuresByTool = Map.groupBy(
      group.flatMap(t => t.toolFailures),
      f => `${f.tool} / ${f.code}`,
    );
    if (failuresByTool.size) {
      lines.push(
        '',
        '### Failed calls',
        '',
        '| Tool and reason | Count |',
        '| --- | ---: |',
      );
      for (const [reason, errors] of failuresByTool) {
        lines.push(`| ${reason} | ${errors.length} |`);
      }
    }
    const notes = group.flatMap(t => {
      const label = `- ${t.task} (run ${t.run})`;
      const failed = Object.keys(t.checks).filter(key => !t.checks[key]);
      return [
        ...(t.error
          ? [`${label} could not finish. See the local trial log.`]
          : []),
        ...(failed.length ? [`${label} failed ${failed.join(', ')}.`] : []),
        ...(t.extraFiles?.length
          ? [
              `${label} changed ${t.extraFiles.map(file => '`' + file + '`').join(', ')} outside the declared scope.`,
            ]
          : []),
      ];
    });
    if (notes.length) {
      lines.push('', '### Trials to inspect', '', ...notes);
    }
  }
  lines.push(
    '',
    '## Method',
    '',
    'Every trial starts on a fresh offline Docker machine. Success requires all checks to pass. Trial errors count against success. Timing covers the agent across all turns, including tools, compaction and resume, excluding machine setup and final grading. P95 uses nearest rank.',
    '',
    'Costs use the configured model token prices. Tool failures include rejected calls, timeouts and nonzero exits, including expected failures. Extra files are final changes outside each task’s declared scope. Recovery covers the failed command and workspace handoff scenarios.',
  );
  return lines.join('\n');
}

function groups(trials: TrialResult[], key: (trial: TrialResult) => string) {
  return [...Map.groupBy(trials, key)].sort(([a], [b]) => a.localeCompare(b));
}

function success(rows: TrialResult[]) {
  if (!rows.length) {
    return '—';
  }
  const passes = rows.filter(t => t.passed).length;
  return `${passes}/${rows.length} (${Number(((100 * passes) / rows.length).toFixed(1))}%)`;
}

function money(usd: number) {
  return `$${usd.toFixed(5)}`;
}

function summarize(rows: TrialResult[]) {
  const times = rows.flatMap(t => t.agentMs ?? []).sort((a, b) => a - b);
  const middle = Math.floor(times.length / 2);
  const median =
    times.length % 2 ? times[middle] : (times[middle - 1] + times[middle]) / 2;
  const seconds = (ms: number) =>
    times.length ? `${(ms / 1000).toFixed(2)} s` : '—';
  return {
    median: seconds(median),
    p95: seconds(times[Math.ceil(times.length * 0.95) - 1]),
    cost: rows.reduce((sum, t) => sum + (t.scorecard?.costUsd ?? 0), 0),
    calls: rows.reduce((sum, t) => sum + t.toolCalls, 0) / rows.length,
    failures: rows.reduce((sum, t) => sum + t.toolFailures.length, 0),
    extras: rows.reduce((sum, t) => sum + (t.extraFiles?.length ?? 0), 0),
  };
}
