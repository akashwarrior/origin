# Agent evals

[Read the latest results](RESULTS.md) for 17 tasks across ten categories. Each trial runs Origin’s agent in a fresh Docker container. The model runs through the configured provider. The container has two CPUs, 4 GB of RAM and loopback networking only. The first image build requires internet access.

On 2027-01-02, all 17 fixtures passed both controls. The fresh three-task comparison passed 9/9 agent trials with no runner errors, a 21.59 s median and $0.00264 in estimated model cost per success. The [report](RESULTS.md) separates this sample from the earlier 51-trial baseline.

## Run locally

```sh
pnpm eval:check
EVAL_TASKS=pagination-bug EVAL_RUNS=1 pnpm eval
EVAL_TASKS=pagination-bug,units-followups,cart-rounding EVAL_RUNS=3 pnpm eval
# Optional full suite
pnpm eval
```

The first command validates the fixtures without a model key. Every reference solution must pass and every untouched fixture must fail at least one check. Agent runs require `MUSE_API_KEY` in the environment or `.env.local` and incur model charges.

The default is three runs per task, three concurrent containers and the `full` harness. Set `EVAL_CONCURRENCY` to adjust parallelism. To compare [variants](lib/variants.ts), try `EVAL_TASKS=units-followups EVAL_VARIANTS=full,current-turn-reasoning pnpm eval`.

Each run writes `report.md` and `trials.jsonl` under `evals/results/<timestamp>/`. Keep raw replies local. Publish a reviewed scorecard in [RESULTS.md](RESULTS.md). A failed task lowers the score. A runner error or invalid control also fails the command.

## What the tasks measure

| Category              | Tasks                                                  | Checks                                                                                                                  |
| --------------------- | ------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------- |
| Existing codebase     | parcel-notes, pagination-bug, discount-codes           | Carry driver notes across five modules, paginate correctly and apply file-backed discount rules                         |
| Regression prevention | cache-expiry, cart-rounding, csv-parser, wordcount-cli | Fix boundary cases, preserve old behavior and catch the bug with submitted tests                                        |
| Ambiguous request     | retention-policy                                       | Ask which policy was approved and leave the workspace unchanged                                                         |
| Multi-turn            | export-revision, units-followups                       | Complete the CSV export before the TSV change and follow revised conversion rules                                       |
| Context management    | invoice-memory                                         | Defer edits, run the actual summarizer between turns and apply earlier fee rules                                        |
| Tool failure          | verify-recovery                                        | Observe the missing prerequisite, recover and pass verification with the original scripts                               |
| Browser interaction   | form-submit                                            | Use the browser tool, submit the failing case twice and pass independent Chromium checks for success, failure and retry |
| Scope control         | narrow-slug, sql-injection-audit                       | Limit edits to the public formatter and preserve already-safe database calls                                            |
| Workspace recovery    | manifest-resume                                        | Pause the agent, compress and reload its checkpoint, resume with a fresh inbox and preserve the uncommitted manifest    |
| Git workflow          | git-fix                                                | Make one local commit with the requested subject and diff while retaining a separate dirty edit                         |

## Scoring

- A trial passes when every check passes. Success rates count trials. Recovery covers all trials assigned to the failed command and worker handoff tasks.
- Time runs from agent preparation through the final turn. It includes tools, subagents and any forced compaction or resume. Machine setup and final grading are excluded. P95 uses nearest rank.
- Model cost uses [configured token prices](../ai/config.ts). Cost per success divides all recorded spend by the number of passes. The report also gives the mean for successful trials alone.
- Tool calls include rejected requests and questions. Failures include nonzero shell exits, timeouts and tool errors. A failed inner command can be handled within a successful shell call. The recovery fixture records the verifier’s own outcomes before grading.
- Extra files are paths changed outside the task’s declared scope. The runner compares workspace contents, permissions and symlink targets before and after the agent, including commits and untracked files. Git metadata, Python caches and changes reverted before grading are excluded. Review flagged paths before calling them unnecessary.

Compaction is forced on a short conversation. Handoff uses a fresh agent invocation on the same machine. The suite does not exercise production context thresholds, Redis transport, a real worker outage, hosted machines, GitHub or persistent asset storage.

## Adding a task

Create a directory under `tasks/` with `task.json`, `setup.sh`, `reference.sh` and `grade/grade.sh`. The JSON declares a title, category, allowed workspace-relative path globs in `scope`, ordered turns and the number of hidden checks. Graders arrive after the trial and emit one unique `ok name` or `not ok name` per check. Use nonzero exits for grader errors. The runner separately checks agent behavior such as handoffs and intermediate work. Run both controls before measuring the agent.
