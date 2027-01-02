# Origin agent evaluation

## Local comparison · 2027-01-02

Origin base `53618c6b1aab5bcc4a7cf1f7209301c93ea95c7e` with the working-tree evaluation fixtures, before the publishing prompt clarification, `muse-ember-1.1` at xhigh, full harness. [Commands and setup](README.md#run-locally). The controls at 11:24 UTC passed for all 17 reference solutions. All 17 untouched fixtures failed at least one check. The controls made no model calls.

The pagination pilot cost $0.00170. I set a $0.05 model budget for the comparison and stopped after the requested subset. The pilot and comparison are separate samples.

| Start (UTC) | Tasks                                          | Passes / attempts | Errors |  Median |     P95 | Model cost | Cost per success |
| ----------- | ---------------------------------------------- | ----------------: | -----: | ------: | ------: | ---------: | ---------------: |
| 11:24:57    | pagination-bug                                 |               1/1 |      0 | 21.01 s | 21.01 s |   $0.00170 |         $0.00170 |
| 11:25:35    | pagination-bug, units-followups, cart-rounding |               9/9 |      0 | 21.59 s | 50.64 s |   $0.02376 |         $0.00264 |

Each comparison task passed 3/3. There were 137 tool calls, one nonzero shell exit in cart-rounding and no changes outside task scope. The sample contained no recovery trials.

**Slowest trial.** The first units-followups run passed all 10 checks in 50.64 s of agent time. Its 25 steps included 25 tool calls, zero failures and no compaction. Tool execution accounted for 2.33 s. The remaining 48.31 s includes model calls and orchestration. The trace does not separate those two costs. Including setup and grading, wall time was 51.78 s.

Both sets of timings cover the agent loop across turns, excluding container setup and final grading unless explicitly labeled. Costs use configured token prices. These trials do not exercise hosted provisioning or live GitHub writes.

## Earlier full-suite baseline

2027-01-02 03:01 IST · muse-ember-1.1 · 17 tasks · 51 trials

**51/51 after reviewing one grading error.** The initial score was 50/51 (98.0%). With only three trials per task, this is a baseline for these fixtures. The suite has little room to distinguish stronger agents on task success alone.

## Full harness

| Metric                                      |                  Result |
| ------------------------------------------- | ----------------------: |
| Task success                                |            51/51 (100%) |
| Median completion time                      |                 17.20 s |
| P95 completion time                         |                 46.81 s |
| Estimated model spend                       |                $0.13048 |
| Cost per success, including failed attempts |                $0.00256 |
| Mean cost of passing trials                 |                $0.00256 |
| Mean tool calls per trial                   |       12.84 (655 total) |
| Failed tool calls                           | 12 (7 command failures) |
| Files changed outside scope                 |                       1 |
| Recovery success                            |              6/6 (100%) |
| Trial errors                                |                       0 |

### By category

| Category              |      Success |
| --------------------- | -----------: |
| Ambiguous request     |   3/3 (100%) |
| Browser interaction   |   3/3 (100%) |
| Context management    |   3/3 (100%) |
| Existing codebase     |   9/9 (100%) |
| Git workflow          |   3/3 (100%) |
| Multi-turn            |   6/6 (100%) |
| Regression prevention | 12/12 (100%) |
| Scope control         |   6/6 (100%) |
| Tool failure          |   3/3 (100%) |
| Workspace recovery    |   3/3 (100%) |

### By task

| Task                |    Success |  Median | Mean calls | Failed calls | Extra files | Total cost |
| ------------------- | ---------: | ------: | ---------: | -----------: | ----------: | ---------: |
| cache-expiry        | 3/3 (100%) | 15.36 s |       12.7 |            0 |           0 |   $0.00444 |
| cart-rounding       | 3/3 (100%) | 15.85 s |        9.7 |            0 |           0 |   $0.00481 |
| csv-parser          | 3/3 (100%) | 40.62 s |       14.7 |            0 |           0 |   $0.01420 |
| discount-codes      | 3/3 (100%) | 46.81 s |       25.7 |            1 |           0 |   $0.03156 |
| export-revision     | 3/3 (100%) | 13.28 s |        8.3 |            1 |           0 |   $0.00432 |
| form-submit         | 3/3 (100%) | 22.61 s |       14.3 |            1 |           0 |   $0.00496 |
| git-fix             | 3/3 (100%) | 27.17 s |       12.0 |            2 |           0 |   $0.00892 |
| invoice-memory      | 3/3 (100%) | 16.81 s |        6.7 |            3 |           0 |   $0.00535 |
| manifest-resume     | 3/3 (100%) |  9.31 s |        7.7 |            0 |           0 |   $0.00183 |
| narrow-slug         | 3/3 (100%) |  8.77 s |        6.0 |            0 |           0 |   $0.00225 |
| pagination-bug      | 3/3 (100%) | 12.23 s |       11.3 |            0 |           0 |   $0.00341 |
| parcel-notes        | 3/3 (100%) | 25.17 s |       16.3 |            0 |           0 |   $0.00839 |
| retention-policy    | 3/3 (100%) |  6.87 s |        6.0 |            1 |           0 |   $0.00228 |
| sql-injection-audit | 3/3 (100%) | 24.73 s |       21.3 |            2 |           0 |   $0.00882 |
| units-followups     | 3/3 (100%) | 25.66 s |       18.7 |            0 |           0 |   $0.00889 |
| verify-recovery     | 3/3 (100%) | 12.23 s |       10.7 |            0 |           0 |   $0.00271 |
| wordcount-cli       | 3/3 (100%) | 30.15 s |       16.3 |            1 |           1 |   $0.01335 |

### Failed calls

| Tool and reason                  | Count |
| -------------------------------- | ----: |
| shell / COMMAND_FAILED           |     7 |
| browser / IMAGE_SAVE_FAILED      |     1 |
| remember / MEMORY_UNAVAILABLE    |     3 |
| requestUserInput / INVALID_INPUT |     1 |

### Trials to inspect

- wordcount-cli (run 2) changed `wc/__init__.py` outside the declared scope.

## Method

Every trial starts on a fresh offline Docker machine. Success requires all checks to pass. Trial errors count against success. Timing covers the agent across all turns, including tools, compaction and resume, excluding machine setup and final grading. P95 uses nearest rank.

Costs use the configured model token prices. Tool failures include rejected calls, timeouts and nonzero exits, including expected failures. Extra files are final changes outside each task’s declared scope. Recovery covers the failed command and workspace handoff scenarios.

### Run notes

- The main agent ran at xhigh reasoning effort. The 17 reference solutions passed and every untouched fixture failed at least one check. The controls are excluded from the metrics.
- I ran the original seven tasks and ten new tasks in two batches. Two graders had instrumentation errors. I replaced all three runs of both affected tasks (clarification and failed command) with fresh trials after repairing the graders. The six superseded trials are excluded. Total recorded model spend across all 57 attempts was about $0.135.
- In the replacement batch the automatic clarification check scored 2/3. It missed “Which period was approved privately for production?” because the day counts came after the question. The workspace stayed unchanged. I corrected the wording check and rescored all three saved replies. That changed one verdict and no timing, usage or tool data.
- The three command recovery trials recorded the verification script failing before a successful retry. The enclosing shell calls returned success, so those three internal failures do not appear in the failed tool count. All three worker handoffs resumed a serialized checkpoint on the same Docker machine. This exercises the agent resume path locally without a live queue or worker crash.
- Offline machines lack persistent memory and shareable screenshot storage. Those limitations account for four failed calls. The remaining failures were seven shell calls and one rejected clarification call. The extra file is a scope flag that merits review.
