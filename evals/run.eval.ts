import { mkdirSync, writeFileSync, appendFileSync } from 'node:fs';
import path from 'node:path';

import { it } from 'vitest';
import { z } from 'zod';

import { MODEL } from '@/ai/config';

import { report, verdict } from './lib/report';
import { loadTasks } from './lib/tasks';
import { runTrial, type TrialResult } from './lib/trial';
import { VARIANTS } from './lib/variants';

/**
 * Runs every (variant, task, run) trial and writes evals/results/<time>/{trials.jsonl,report.md}.
 * Settings come from the environment, e.g.
 *   EVAL_VARIANTS=full,no-completion-check EVAL_RUNS=3 EVAL_CONCURRENCY=3 pnpm eval
 */
const names = z
  .string()
  .transform(value => [...new Set(value.split(',').map(s => s.trim()))])
  .pipe(z.array(z.string().min(1)));
const positive = z.coerce.number().int().positive();
const config = z
  .object({
    EVAL_MODE: z.enum(['agent', 'oracle', 'none']).default('agent'),
    EVAL_VARIANTS: names.optional(),
    EVAL_TASKS: names.optional(),
    EVAL_RUNS: positive.optional(),
    EVAL_CONCURRENCY: positive.default(3),
  })
  .parse(process.env);
const { EVAL_MODE: mode, EVAL_CONCURRENCY: concurrency } = config;
const variants =
  mode === 'agent' ? (config.EVAL_VARIANTS ?? ['full']) : ['full'];
const runs = mode === 'agent' ? (config.EVAL_RUNS ?? 3) : 1;
const tasks = loadTasks(config.EVAL_TASKS);

it(`eval: ${mode}, ${variants.join(' + ')}, ${tasks.length} tasks × ${runs} runs`, async () => {
  const unknown = variants.filter(v => !Object.hasOwn(VARIANTS, v));
  if (unknown.length) {
    throw new Error(
      `Unknown variants: ${unknown.join(', ')}. Known: ${Object.keys(VARIANTS).join(', ')}`,
    );
  }
  if (mode === 'agent' && !process.env.MUSE_API_KEY) {
    throw new Error('MUSE_API_KEY is not set (.env.local).');
  }

  const started = new Date().toISOString();
  const dir = path.join(
    import.meta.dirname,
    'results',
    started.replace(/[:.]/g, '-'),
  );
  // Run i of every variant and task before run i+1, so a stopped eval still compares like with like.
  const queue = Array.from({ length: runs }, (_, r) =>
    variants.flatMap(variant =>
      tasks.map(task => ({ task, variant, run: r + 1 })),
    ),
  ).flat();
  const results: TrialResult[] = [];
  let next = 0;
  const worker = async () => {
    while (next < queue.length) {
      const { task, variant, run } = queue[next++];
      const result = await runTrial(
        task,
        variant,
        VARIANTS[variant].features,
        run,
        mode,
      );
      if (!results.length) {
        mkdirSync(dir, { recursive: true });
      }
      results.push(result);
      appendFileSync(
        path.join(dir, 'trials.jsonl'),
        `${JSON.stringify(result)}\n`,
      );
      const card = result.scorecard;
      console.log(
        `[${results.length}/${queue.length}] ${variant} ${task.id} #${run}: ${verdict(result)} ${result.checksPassed}/${result.checksTotal}` +
          (card
            ? ` · ${card.steps} steps · ${(result.wallMs / 60_000).toFixed(1)} min · $${card.costUsd.toFixed(4)}`
            : '') +
          (result.error ? ` · ${result.error}` : ''),
      );
    }
  };
  await Promise.all(
    Array.from({ length: Math.min(concurrency, queue.length) }, worker),
  );

  const markdown = report(results, { started, mode, model: MODEL });
  writeFileSync(path.join(dir, 'report.md'), `${markdown}\n`);
  console.log(`\n${markdown}\n\nResults: ${dir}`);

  const invalid = results.filter(t =>
    ['ERROR', 'UNEXPECTED'].includes(verdict(t)),
  );
  if (invalid.length) {
    throw new Error(
      `Invalid ${mode} results for ${invalid.map(t => t.task).join(', ')}. See ${dir}/report.md`,
    );
  }
});
