# Agent evals

These seven tasks measure how Origin's coding agent edits and tests small repositories, including one multi-turn conversation. They exercise the current agent loop and model settings. They do not cover the web app, live GitHub operations or hosted machines.

## Validate the tasks

Run `pnpm eval:check` with Docker available. Each reference solution must pass every check. Each untouched task must fail at least one check. Neither run calls the model or requires an API key.

Each trial runs in a fresh offline Docker container built from the same tool image as local sandboxes with 2 CPUs, 4 GB of RAM and networking disabled. The first image build requires internet access. The runner copies in the grader after the trial ends. For tasks that request tests, the submitted suite must pass with more executed tests than the starter suite. It must also catch the original bug or a deliberately incorrect implementation on the conversion task.

## Measure the agent

Set `MUSE_API_KEY` in your environment or `.env.local`. Model calls incur charges. Start with a single trial before running the full suite.

```sh
EVAL_TASKS=pagination-bug EVAL_RUNS=1 pnpm eval
EVAL_TASKS=units-followups EVAL_VARIANTS=full,current-turn-reasoning pnpm eval
pnpm eval
```

The default is three runs per task, three trials at once and the `full` configuration. Adjust parallelism with `EVAL_CONCURRENCY`. The model comes from [ai/config.ts](../ai/config.ts). [Variants](lib/variants.ts) isolate loop warnings, continuation after an output limit, subagents, reasoning across turns and tighter context budgets.

Read `report.md` and `trials.jsonl` under `evals/results/<timestamp>/`. Compare pass rates across repeated runs alongside individual checks, elapsed time, tokens, cost and tool failures. The command exits unsuccessfully on invalid configuration, trial errors or unexpected reference and baseline results. Ordinary agent failures contribute to the score.

## Task coverage

| Task                | What the grader checks                                                                     |
| ------------------- | ------------------------------------------------------------------------------------------ |
| cart-rounding       | Exact totals, quantities and empty carts                                                   |
| csv-parser          | Quoted fields, escaping, malformed input and the restriction on using Python's CSV library |
| pagination-bug      | Page boundaries and API results across modules                                             |
| wordcount-cli       | Command-line options, output format and tie ordering                                       |
| sql-injection-audit | Parameterized database calls and unchanged behavior of unaffected queries                  |
| discount-codes      | File-backed pricing, validation and daily reports across a generated store package         |
| units-followups     | Three successive requests that change conversion rules and rounding                        |

To add a task, create a directory in `tasks/` with `task.json` (title, expected check count and ordered turns), `setup.sh`, `reference.sh` and `grade/grade.sh`. Each check must print one unique `ok name` or `not ok name` line. Use a nonzero grader exit code for execution errors. Run both controls before comparing models.
