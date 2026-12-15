# Harness evals

The harness's test bench, run with [Vitest](https://vitest.dev). It follows the
usual eval structure:

| Term | Here |
| --- | --- |
| Task | A suite: `suites/<name>/plan.json` (prompt, timeouts, checks), with `seed/` as its environment |
| Trial | One run of a task: one per task, always sampling seed 1 (`HARNESS_SEED=1`), so a run can be repeated exactly |
| Transcript | `transcript.log` (raw output) and `history.jsonl` (the harness's saved conversation) |
| Outcome | The workspace's files after the run, kept as `outcome.diff` against `seed/` |
| Graders | Deterministic checks on the outcome and the transcript, then the Haiku judge for judgement calls |
| Eval harness | `evals.test.mjs` (Vitest) and `driver.mjs` |
| Agent harness | `ts/main.ts` + the C++ sidecar |

Each test runs the real CLI on one task in a fresh launch directory. It passes
when every step ran, every deterministic check passed and, with `JUDGE=1`, the
judge passed every rubric criterion. Tests run one at a time, since they share
the one local model.

The 20 suites are coding tasks, checked by running code wherever possible
(tests, scripts, a server, hidden test files):

| Area | Suites |
| --- | --- |
| Bug fixing | 02 JS bug, 46 Python bug, 11 bug deep in a long file, 14 crashing script |
| Building | 47 implement stubs to pass tests, 01 to-do page, 51 Python to-do CLI, 52 log analyzer, 53 `money.js` from a spec |
| Refactoring | 03 extract a helper, 48 rename across files, 16 remove dead code, 45 one-line change |
| Understanding | 10 question about code, 17 find every file using a token, 49 explain a failing test |
| Running | 50 add an endpoint and try it with curl, 13 drive an interactive program |
| Subagents | 06 Reader survey then implement, 22 Writer builds and the main agent finishes |

Harness mechanics (rewind, resume, checkpoints, `/attach`, notes) are not in
this bench; the suites that covered them are in `archive/`.

## Run

```sh
npm --prefix ts/src/dependencies run evals                      # all 20 tasks, one trial each (about 2 h)
npm --prefix ts/src/dependencies run evals -- -t 16-delete-flow  # one task
JUDGE=1 npm --prefix ts/src/dependencies run evals               # with the Haiku judge
```

A failed test lists each failed step, check and judge criterion. Every test
also carries a note with its hiccups (repeated calls, task stops, …) and the
path of its results. At the end, `results/summary.json` and a printed table
list every task: pass or fail, the judge's count, and what failed.

Environment:

- `JUDGE=1` runs the judge through Claude Code (`claude -p`), so it uses your
  Claude plan's usage limits, not API credits. It sends each task's prompt,
  `outcome.diff`, tool calls with the start of each result, and final answers
  to Anthropic, so it is off by
  default and runs stay on this machine. It needs the `claude` command on your
  PATH, signed in with your plan: `claude auth login`.
- `CODE_DIR=<copy>` runs a frozen copy of `ts/`. `EVAL_OUT=<dir>` writes
  `runs-auto/` and `results/` there instead of `evals/`.
- `LLAMA_MODEL_PATH` = `~/models/qwen2.5-coder-7b/Qwen2.5-Coder-7B-Instruct-Q4_K_M.gguf`
- `SIDECAR_EXECUTABLE` = `<repo>/notes/c/build-release/harness-sidecar`
- The evals run with approval prompts off (`HARNESS_APPROVE=off`).

## Graders

1. **Outcome** (`graders/outcome.mjs`, deterministic): checks on the
   workspace's files after a step: hidden tests and scripts (`command`,
   `nodeTest`), file contents, files left unchanged (`hashEqualsSeed`).
2. **Transcript** (`graders/transcript.mjs`, deterministic): checks on the
   output: `transcriptCount` (e.g. a subagent ran), `answerContains`.
3. **Judge** (`graders/judge.mjs`, Claude Haiku `claude-haiku-5-5`, only with
   `JUDGE=1`): grades each rubric criterion pass or fail and says why. Every
   task gets the criteria in `graders/shared-rubric.md`; a task's own
   `rubric.md` adds more. The judge sees the task, the criteria,
   `outcome.diff`, the tool calls with the first 2,000 characters of each
   result, and the final answers. A criterion it
   cannot decide from that evidence fails.

## Layout

- `suites.txt` — the 20 suites that run.
- `suites/<name>/plan.json` — steps (tasks, commands, checks, timeouts).
- `suites/<name>/seed/` — files copied into the launch dir (they become the
  workspace the agent works in).
- `suites/<name>/hidden/` — files only the checks use: hidden test files,
  check scripts and expected output. Never copied into the workspace. The
  `command` check runs a command in the workspace, with `{hidden}` standing
  for this folder, and passes on exit code 0.
- `suites/<name>/rubric.md` — the judge's criteria for this task, one per
  line (`- <id>: <what must be true>`). Seven tasks have one: 02, 06, 10,
  22, 46, 47, 49.
- `graders/` — the three graders and `shared-rubric.md`.
- `build-seeds.mjs` — writes every suite's plan, seed and rubric
  deterministically: suites in `suites.txt` to `suites/`, the rest to
  `archive/`.
- `archive/` — 33 suites kept but not run (cut on 2026-12-10). To bring one
  back, add its name to `suites.txt` and run `node evals/build-seeds.mjs`.
- `evals.test.mjs` and `vitest.config.mjs` — the Vitest tests and settings.
- `driver.mjs` — runs one task: starts the harness, feeds tasks and
  `/commands`, grades each step, scans for hiccups, runs the judge, and
  writes `results/<suite>/`:
  - `transcript.log` (harness stdout, every tool call), `sidecar.log`
    (stderr), `model.log` (model diagnostics, including reused and prefilled
    tokens per call)
  - `history.jsonl` (the harness's saved conversation)
  - `outcome.diff` (the workspace compared with `seed/`)
  - `grades.json` (every check and judge criterion, and whether the task
    passed)
  - `verdict.json` (the run record: steps, timings, hiccups)
- `lint.mjs` — checks the suites themselves (`node evals/lint.mjs`): a file a
  prompt names must be in the seed or be one the checks expect the run to
  create. Run it after changing `build-seeds.mjs`.
- `HICCUPS.md` — hand-written running notes on model/harness falters.
- `ISSUES.md` — the condensed, actionable list of those falters.
- `migration/` (local only, in `.gitignore`) — the record/replay tools and
  baseline for the LangChain migration (MIGRATION.md); removed once it is
  signed off.

## Held-out suites

`46-python-bugfix`, `48-rename-across-files`, `45-scope-discipline`,
`49-explain-failing-test` and `52-log-analyzer` are held out, one per area. They are run to measure a change, but
their transcripts are never used to motivate one. That keeps a check on
fixes that only fit the other suites.

Nothing in the repo outside `evals/` is touched by a run.
