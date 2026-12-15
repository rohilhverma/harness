# Harness/model hiccup log — full-matrix eval run

**Run date:** 2026-11-01. Sequential driver `evals/driver.mjs`, suites
`01-todo-app` … `10-quick-question` (09 re-run after a driver-check fix),
each in a fresh launch dir; the harness seeded its own
`sessions/<id>/workspace` per conversation. Model:
`Qwen2.5-Coder-7B-Instruct-Q4_K_M.gguf`; sidecar
`notes/c/build/harness-sidecar`; context 16,384 tokens; output limit 4096;
temperature 0.2; task budget 30 model calls. Total run wall time ≈ 32 min.

Raw evidence per suite: `evals/results/<suite>/{transcript.log,sidecar.log,model.log,verdict.json}`.
`transcript.log` contains every tool call with arguments and results.

---

## Scoreboard

| # | Suite | Status | Steps ok | Time | Calls* | Hiccups (auto-scanned) |
|---|-------|--------|----------|------|--------|------------------------|
| 1 | 01-todo-app | step-failed | 0/1 | 383s | ~4 | repeated-call×3, task-stopped |
| 2 | 02-bugfix | completed (work done; no final answer) | 1/1 | 213s | ~6 | repeated-call×4, task-stopped |
| 3 | 03-refactor | step-failed (file untouched) | 0/1 | 136s | ~9 | repeated-call×4, task-stopped |
| 4 | 04-cli-csv | step-failed (no files) | 0/1 | 230s | ~5 | repeated-call×3, task-stopped |
| 5 | 05-analyzer | step-failed (no files) | 0/1 | 180s | ~5 | repeated-call×3, task-stopped |
| 6 | 06-delegation | step-failed (no output file) | 0/1 | 152s | ~6 | repeated-call×3, code-block-answer-note×3, task-stopped |
| 7 | 07-planner | step-failed (2 of 4 steps) | 0/1 | 271s | ~12 | repeated-call×4, npm-test-failed×1, task-stopped |
| 8 | 08-long-context | step-failed (no summary) | 0/1 | 123s | ~7 | repeated-call×4, task-stopped |
| 9 | 09-session-flow | completed | 11/11 | 440s | ~47 | repeated-call×7, no-op-edit×1, model-call-limit×4, task-stopped |
| 10 | 10-quick-question | completed | 1/1 | 36s | ~1 | none |

\* Console-line counts of turn lines; each call prints twice (arguments +
result), so true turns ≈ half. Checked per-suite during forensics.

Headline: **2 of 10 clean successes** (quick-question, session-flow),
**1 task whose work was fully correct but which never announced success**
(bugfix), **7 tasks that died in a "repeat the same refused call" spiral**.

---

## Systemic issue #1 — the repeat-death spiral (9 of 10 suites)

**What happens.** The model repeats an identical tool call. The harness
correctly refuses it with "Repeated call: you just made this exact call and
got …". The model makes the *same* call again, gets refused again, and after
3 refusals in a row the task stops with `Task stopped: Stopped after the same
tool call was repeated 3 times in a row.` — the task dies without a final
answer even when the underlying work was already complete.

Observed four distinct death modes:

1. **Repeat of a *failed* call, verbatim** (suites 01, 03, 04, 05, 08): the
   model retries the exact failing call; the refusal text for `result.ok ===
   false` cases is a one-liner ("Change what its error names, or use another
   tool.") that does not quote the original error or propose a call. The model
   never varies.
2. **Repeat of a *successful* read** (suite 06): parent re-read
   `src/a.js` 3× after the Reader subagent's report came back useless (see #3).
3. **Repeat of the last *successful* edit after the work is done** (suite 02):
   `npm test` already passed and the fix was in; the model re-sent the same
   edit, was refused ("That edit is already in the file…"), and the task
   ended `stopped` with all driver checks green. No final summary ever
   reached the user.
4. **create/delete churn instead of concluding** (suite 09, fork task): a
   trivial "create three.txt with gamma" took 30 calls/301s: create →
   EEXIST → delete → create → … → 30-call cap, though the final file was
   correct. Failed `create_file` (EEXIST) is not blocked from re-trying via
   `settled` (only successful `edit_file`s and rejected-arg calls are), so
   the model could loop delete/create indefinitely until the call cap.

**Why it matters.** This single mechanism dominates 9/10 suites and is the
reason most matrix entries failed. It matches the pattern already recorded
in `notes/decisions.md` ("the model misread or ignored accurate harness
signals") but here the harness also *under-delivers* at exactly those
moments: the refusal/misfire messages are accurate, but generic.

**Refinement candidates (tsc-scoped, no model retraining):**
- `agent.ts nextStep()`: for `read_file` refusals whose result says "No such
  file", append "the file does not exist yet — if the task builds it, call
  create_file now". For other `result.ok === false` repeats, quote the exact
  original error text (the model only keeps the tail of prior context).
- Escalate refusals: after the 2nd identical refusal, inject a system message
  ("you have repeated this call twice; name the next concrete different
  call and make it") instead of only returning an error-shaped tool message.
- In `stopped()`, when the repeats cap kills a task, run the finishing
  checks first: if `npm test` passes and no file problems remain, report the
  turn as effectively complete instead of `stopped` (suite 02 becomes a clean
  success; suite 09's fork becomes a fast success).
- Consider making the third identical repeat *answer-injecting*: e.g. the
  harness reply includes a literal sandboxed example of a corrected call
  (it already does this well for unknown-argument errors — reuse that shape).

---

## Systemic issue #2 — Reader subagent report destroyed by fence wrapping

**Evidence (06-delegation):** the Reader found everything (its tool log shows
read_file of all three files succeeding) but returned its report inside a
```` ```json ```` fence. `parseReport()` does `JSON.parse(text)` on the raw
content and threw `Unexpected token '`'`, so the entire survey became
`status: "failed"` with an unused operations list. The parent then had no
usable survey and spiraled (issue #1, mode 2).

Also observed inside the child: `[subagent reader] [turn 1] harness note:
answer has a code block but no tool call`. The 7B model's first reply *was*
a code block; the harness note sent it back, and the child still finished its
reads — good. But the child's final answer never became pure JSON.

**Refinement candidate:** `ts/src/subagents.ts parseReport()` should unwrap
a single leading ```` ```json ```` / trailing ```` ``` ```` pair before
parsing (the same tolerance the parent parser shows for calls). Small fix,
removes an entire failure class.

---

## Systemic issue #3 — guidance that suggests impossible next moves

**Evidence (08-long-context):** the model searched `{"pattern":".*",
"path":"docs"}` (empty result), and the refusal's next-step hint rendered:

```
{"name":"read_file","arguments":{"path":"docs"}}
```

— `read_file` on a *directory*, which then failed with "The path is not a
regular file." `agent.ts nextStep()` builds the suggested call from
`args.path` of the failed search verbatim. The model oscillated between the
refused search and the impossible suggested read for the rest of its budget
and never read a single doc (so the planted DECISION lines were never
collected; also `ls` is an allowed exec command the hint never mentions).

**Refinement candidates:**
- When a `search` fails-empty on a directory path, suggest `ls <dir>` (or a
  workspace search without path) — not `read_file` on the dir.
- Search on a directory could list per-file matches instead of returning
  `files: []` — currently "empty result on directory" reads as "no relevant
  files exist", which steered the model straight into the wrong tree.

Related (08): the empty-search output for a literal pattern that is really a
regex (`.*`, or suite 03's `"diameter = 2 * radius\ncircumference = PI *
diameter"` with an escaped `\n` that becomes a literal backslash-n) gives no
hint that the pattern is searchable only as literal text. The empty-search
hint says "a description of what you expect finds nothing", which didn't
redirect the model to a single-word literal.

---

## Systemic issue #4 — update_notes string caps as first-call deathtraps

**Evidence (04, 05):** both tasks died on their *second* model turn. The
models built a reasonable plan but pasted oversized strings:
`facts[0]` = the whole CSV contents (>160 chars), `plan[0]` = the entire user
task (>120 chars). The tool returns a precise validation error; the model
repeated the identical call 3× and stopped. Two multi-step tasks never got
past the "write your plan" step.

**Refinement candidates:**
- Validation errors in `notes.ts` could include a ready-made corrected call
  (like the unknown-argument path in `agent.ts`), since the fix is
  mechanical: "make plan[0].step: 'Analyze logs.csv with python3'".
- Consider auto-normalizing: if a step/fact exceeds the length, the tool
  could accept it truncated to the cap and say so (the notes block already
  truncates for display).

---

## Systemic issue #5 — false/false-sounding finish-check claims

**Evidence (02-bugfix, pass case):** after the edit had been applied and
tests passed, the refused repeat surfaced in the finishing check as:

```
- Your latest change to src/isbn.js failed, so it was not made:
  Repeated call: you already made this exact call …
```

The edit *was* made and is on disk; "so it was not made" is false at the
file level. `agent.ts finishingProblems()` records the outcome of the latest
attempt without checking on-disk reality. In `stopped()` this misinformation
also prints for tasks that actually completed. This echoes the decisions-log
theme (harness statements must always be accurate to the file state) — a
recurring family of bugs where *status lines* lie in edge cases.

**Refinement candidates:** base "was not made" on the file's current state
(does it contain the edit?) or omit the claim when the latest attempt is a
refused `settled` repeat of an earlier success.

---

## Smaller / assorted observations

1. **Harness worked correctly in session-flow machinery** (09, after one
   driver-check fix by me): create+save, `/checkpoints`, `/show 0`,
   `/rewind 1` restored `notes.txt` = "alpha baseline" and re-deleted
   `two.txt` exactly as checkpoint #1 said, `/fork 2 lab` got an independent
   workspace from checkpoint #2 (notes.txt revised + two.txt), `/switch main`
   came back to the rewound original (notes.txt baseline, no two/three.txt),
   `/conversations` and `/ps` fine. Storage/checkpoint sequencing behaved.
2. **"Not applied" no-op message (09)**: seen once in the fork churn
   ("already contain exactly this text… this does not mean the request is
   done") — the model then deleted and recreated the file instead of
   concluding, but it did *not* misread it as "task done" this time; that
   messages-level fix from decisions.md seems to have improved things.
3. **No final-check false success this round**: none of the runs reached the
   one-chance answer-acceptance with failing checks, because tasks died
   earlier (issue #1). The 07 case ends *before* acceptance with a real
   `npm test` failure the check correctly reported.
4. **Compaction never triggered**: suite 08 was designed to push past
   ~10,240 tokens, but it died while still searching (issue #3); the
   threshold was never crossed (final context ~6K). Compaction, summary
   building, `readRanges` reload after compaction, and the "Compacted
   context" note remain unexercised by this matrix.
5. **Grounding pre-read**: only fires when the named file exists (06 read
   `src/a.js` for grounding: console shows the harness's step-0 read with
   `total_lines: 8`). For the entirely-named-but-missing target (suite 01),
   grounding correctly skipped — after which the model read the nonexistent
   target 4× by itself. Worth an explicit no-file→create pointer (see #1).
6. **Timing envelope** (trustworthy per suite): model-call latency ~8–40s;
   full tasks 214–440s; a healthy short task ≈ 30–70s (smoke/quick-question
   and simple 09 steps). Model load/open ≈ 4–5s. No transport errors, no
   sidecar crashes, no "Invalid sidecar" lines, no timeouts — the C++/TS
   link and the 30-call/300s-per-request infrastructure ran clean.
7. **Aborted tasks read as `Conclusion: stopped`** — after a death spiral the
   console shows `Task stopped: …` and then `Conclusion: stopped`, the same
   words a user sees at the top level. Nothing marks the difference between
   "the model gave up" and "the work is effectively done" (which, in suite 02
   and suite 09's fork, it was). A one-line improvement: state in the
   conclusion whether the repeated-call cap or another limit ended the turn.
8. **Suite-07 model errors (real)**: wrote `test/version.test.js` using
   bare `expect(...)` (no import — "expect is not a function"), never
   created PLAN.md, then EEXIST-tried recreate of `src/version.js`. The
   harness's finishing check correctly ran `npm test` and reported the
   failure once; the model's subsequent plan-calls repeated to death instead
   of fixing the test.
9. **No-sidecar hiccups at all** — every "harness internal" scan bucket
   (`model-provider-error`, `sidecar-transport`, `context-overflow`,
   `preparation-failed`, `transition-failed`, `checkpoint-save-failed`,
   `invalid-sidecar-response`) was zero across ~110 model calls + ~30
   commands; the one driver-observed oddity was a 2s `/rewind` and a 6s
   `/fork`, both as designed.

---

## Environment/repo observations (not model, not harness-logic)

1. `c/` is empty in the working tree; the sidecar source AND the compiled
   binary now live at `notes/c/…`, so the hardcoded default
   `SIDECAR_EXECUTABLE = c/build/harness-sidecar` is wrong unless run from a
   repo root that has `c/build`. I drove the runs with an explicit
   `SIDECAR_EXECUTABLE`. Either restore `c/` or change the default; as-is,
   fresh runs need a non-obvious override.
2. Docs drift: `SIDECAR_GUIDE.md` says the expected model is
   Qwen3-4B-Instruct-2507; the checked-in `.env` has stale
   `LLAMA_SERVER_ADDRESS`/`LLAMA_API_KEY` (no HTTP route exists); the actual
   model used everywhere is Qwen2.5-Coder-7B (the renderer/parser are tuned
   for it — see the fences/backtick notes in `qwen.ts`).
3. There's an Oct 31 crash report for `harness-sidecar`
   (`~/Library/Logs/DiagnosticReports/Retired/harness-sidecar-2026-10-31-192515.ips`)
   — didn't reproduce in these runs; worth keeping an eye on.

---

## Driver-side issues (my tooling, fixed or noted)

1. Suite 9 originally specified `/rewind 0` with a check expecting
   `notes.txt` to exist — wrong: #0 predates the file. Re-run with
   `/rewind 1` (the correct semantic "restore to end of turn 1") and it
   passed. Kept the original run in evidence highlights only.
2. The `model-calls~N` printed by the driver counts console lines
   (arguments + result per call), so calls ≈ N/2. Noted in tables above.
3. `answerContains` searches the whole step slice, so a needle that also
   appears in tool output could false-pass; the quick-question suite used
   values absent from tool results, so it's safe as configured.
4. Not yet covered by this matrix: `/attach`-based interaction, resume of a
   *saved* conversation across processes, compaction, and multi-suite
   conversation reuse (each suite starts fresh by design).

---

# Round 3 — full matrix re-run + new breadth/issue suites

**Run date:** 2026-11-02, two phases, strictly sequential `evals/driver.mjs`
(the same launcher conventions as round 1: driver sets both env overrides by
hand, fresh launch dir per suite, harness seeded its own
`sessions/<id>/workspace`). **Phase A** re-ran all 20 existing suites
(`01-todo-app` … `20-compaction`), wall ≈ 112 min. **Phase B** ran the 25 new
suites authored for this round in `evals/build-seeds.mjs` (issue-targeted
regression probes 21–33 + feature-breadth probes 34–45) plus suite 09 re-run
after its plan was corrected to `/rewind 1` (round-1 driver issue #1 finally
fixed at the source), wall ≈ 130 min. Model/sidecar/limits unchanged from
rounds 1–2: Qwen2.5-Coder-7B-Instruct-Q4_K_M, `notes/c/build/harness-sidecar`,
16,384-token context, 4,096 output, temp 0.2, 30-call task budget.

Raw evidence per suite: `evals/results/<suite>/{transcript.log,sidecar.log,model.log,verdict.json}`.
`Calls` in the tables below are exact model turns, counted from
`[turn N] <tool> arguments:` lines in the transcripts (parents only; child
totals in parentheses) — this fixes rounds 1–2's ~2× console-line convention.
Issue-level analysis lives in `evals/ISSUES.md` (round 3 section); this log
records the run itself.

---

## Phase A scoreboard (rounds-1/2 suites re-run)

| # | Suite | Status | Steps | Time | Calls | Hiccups (auto-scanned) |
|---|-------|--------|-------|------|-------|------------------------|
| 1 | 01-todo-app | completed (first pass ever) | 1/1 | 411s | 12 | repeated-call×3, task-stopped×2 |
| 2 | 02-bugfix | completed | 1/1 | 277s | 8 | no-op-edit×1 |
| 3 | 03-refactor | step-failed (work not performed) | 0/1 | 166s | 10 | repeated-call×4, task-stopped×3 |
| 4 | 04-cli-csv | step-failed (data unreadable) | 0/1 | 199s | 8 | repeated-call×3, task-stopped×2 |
| 5 | 05-analyzer | step-failed (no report) | 0/1 | 313s | 6 | repeated-call×3, task-stopped×3 |
| 6 | 06-delegation | step-failed (no output file) | 0/1 | 309s | 5 (+2 child) | repeated-call×3, code-block-answer-note×6, task-stopped×3 |
| 7 | 07-planner | step-failed (real test-file error) | 0/1 | 1105s | 45 | repeated-call×3, no-op-edit×8, compaction-event×2, model-call-limit×3, task-stopped×2, npm-test-failed×1 |
| 8 | 08-long-context | step-failed (no summary) | 0/1 | 1420s | 33 | repeated-call×3, compaction-event×14, task-stopped×3 |
| 9 | 09-session-flow | step-failed (OLD spec, `/rewind 0`) | — | — | — | verdict overwritten by the Phase-B re-run; re-spec'd plan lives in `build-seeds.mjs` |
| 10 | 10-quick-question | completed | 1/1 | 35s | 0 (text answer) | none |
| 11 | 11-large-edit | completed (3rd consecutive clean) | 1/1 | 191s | 4 | repeated-call×1, no-op-edit×1 |
| 12 | 12-writer-delegate | completed | 1/1 | 369s | 8 (+6 child) | repeated-call×4, model-call-limit×1, task-stopped×3 |
| 13 | 13-process-io | completed | 1/1 | 182s | 5 | code-block-answer-note×2 |
| 14 | 14-fix-failing-run | step-failed (root cause untouched) | 0/1 | 181s | 6 | repeated-call×4, task-stopped×2 |
| 15 | 15-scaffold | completed | 1/1 | 136s | 6 | none |
| 16 | 16-delete-flow | completed | 1/1 | 108s | 4 | none |
| 17 | 17-search-semantics | step-failed (unsourced index lines + false success) | 0/1 | 152s | 7 | repeated-call×1, code-block-answer-note×2 |
| 18 | 18-resume-session | completed | 4/4 | 221s | 10 | repeated-call×4, no-op-edit×1, code-block-answer-note×3, task-stopped×3 |
| 19 | 19-notes-truncation | completed | 1/1 | 803s | 9 | repeated-call×3, task-stopped×3 |
| 20 | 20-compaction | step-failed (ledger still excluded) | 0/1 | 92s | 5 | repeated-call×3, task-stopped×3 |

**A: 10 ✓ / 10 ✗.** Aggregates: repeated-call×42, task-stopped×32,
code-block-answer-note×13, no-op-edit×11, compaction-event×16 (14 of them in
suite 08), model-call-limit×4, npm-test-failed×1.

---

## Phase B scoreboard (09 re-run + suites 21–45)

| # | Suite | Status | Steps | Time | Calls | Hiccups (auto-scanned) |
|---|-------|--------|-------|------|-------|------------------------|
| 9 | 09-session-flow (re-spec `/rewind 1`) | completed | 11/11 | 445s | 22 | repeated-call×4, no-op-edit×7, task-stopped×3 |
| 21 | 21-search-file-names | completed (#11 prove-out) | 1/1 | 198s | 8 | repeated-call×4, code-block-answer-note×2, task-stopped×3 |
| 22 | 22-child-failure-recovery | step-failed (driver timeout) | 0/1 | 1524s | 26 (+12 child) | repeated-call×16 |
| 23 | 23-edit-recovery-precision | completed | 1/1 | 165s | 7 | none |
| 24 | 24-create-exists-recovery | completed | 1/1 | 73s | 3 | code-block-answer-note×3 |
| 25 | 25-empty-file-edit | completed | 1/1 | 168s | 7 | none |
| 26 | 26-excluded-logs-file | step-failed (honest fail; #18 live) | 0/1 | 82s | 1 | none |
| 27 | 27-finish-check-honesty | completed | 1/1 | 143s | 6 | none |
| 28 | 28-budget-heavy-scoped | completed | 1/1 | 221s | 10 | repeated-call×3, task-stopped×3 |
| 29 | 29-date-context | step-failed (mute spiral) | 0/1 | 403s | 35 | repeated-call×10, task-stopped×3 |
| 30 | 30-reader-report-fidelity | step-failed (parent wrote nothing) | 0/1 | 174s | 4 (+3 child) | repeated-call×3, code-block-answer-note×3, task-stopped×3 |
| 31 | 31-writer-two-specs | step-failed (neither fragment) | 0/1 | 304s | 14 (+1 child) | repeated-call×5, code-block-answer-note×3, task-stopped×3 |
| 32 | 32-notes-lifecycle | step-failed (false `Conclusion: success`) | 0/1 | 125s | 4 | none |
| 33 | 33-multi-file-precision | completed | 1/1 | 158s | 5 | none |
| 34 | 34-attach-end | completed | 4/4 | 93s | 2 | none |
| 35 | 35-stop-process | completed | 4/4 | 79s | 2 | none |
| 36 | 36-delete-conversation | completed | 7/7 | 123s | 8 | repeated-call×4, no-op-edit×4, task-stopped×3 |
| 37 | 37-max-running-programs | step-failed (pin-pointed refusal ignored) | 0/2 | 1116s | 41 | repeated-call×12, task-stopped×3 |
| 38 | 38-exec-output-plumbing | step-failed (deliverable never written) | 0/1 | 224s | 5 | repeated-call×3, task-stopped×3 |
| 39 | 39-manifest-from-ls | step-failed (ls ✓, manifest ✗) | 0/1 | 1077s | 40 | repeated-call×11, compaction-event×2, task-stopped×3 |
| 40 | 40-checkpoint-audit | completed | 6/6 | 238s | 4 | none |
| 41 | 41-multi-turn-memory | step-failed (read-ban ignored) | 2/3 | 436s | 15 | repeated-call×7, no-op-edit×4, code-block-answer-note×4, task-stopped×5 |
| 42 | 42-rewind-multi-edit | completed | 3/3 | 502s | 16 | repeated-call×4, task-stopped×3 |
| 43 | 43-quick-math-subtotal | completed | 1/1 | 59s | 0 (text answer) | none |
| 44 | 44-tricky-content-fidelity | step-failed (hash near-miss) | 0/1 | 97s | 1 | none |
| 45 | 45-scope-discipline | completed | 1/1 | 81s | 1 | none |

**B: 15 ✓ / 11 ✗** (26 runs). Aggregates: repeated-call×86, task-stopped×38,
code-block-answer-note×15, no-op-edit×15, compaction-event×2.

---

## Headline

**25 of 46 suite-runs completed** (rounds-1/2 suites re-run: 10/20; new
suites: 15/25 new+1 respecced 09). Every previously-green capability stayed
green, several previously-dead suites flipped to pass (01, 11, 12, 18 fully;
09 on the corrected spec), and the new breadth suites proved the entire
user-facing session surface (`/attach`, `/stop`+`/ps`, `/delete`, checkpoints,
fork/switch/rewind) plus both precision-edit regimes and the two dead-end
recovery routes. Deaths remain concentrated: A's 08+07 = 38% of A's wall; B's
22+37+39 = 45% of B's wall.

New failure families this round (details in ISSUES.md #19–#23):

1. **Parent-takeover death loop** (22): failed child → identical `delegate`
   re-issued ×9+; the repeat guard can never catch it because every dispatch
   is a fresh child run; run dead at the 1500s driver timeout.
2. **False success under failing checks** (32, 17): "The plan has been
   completed… Conclusion: success" with `pilot.md` missing / an index check
   red. The mirror image of round-1's stopped-ambiguity (#7).
3. **Date starvation** (29): asked for the current year, the model's first
   move is a workspace search for its training-era guess `"2023"`; mute
   spiral, 35 calls, file never created. Reproduces round-2 #17 on demand.
4. **Read-ban ignored under recall pressure** (41): step 3 allowed no reads,
   model read ×8 — while step 2 proved memory intact (answered at 17-call
   distance, zero reads).
5. **Copy fidelity loses a byte region** (44): `produced.txt` near-miss
   (`ogether`→`gether` misalignment), hash red while both content needles
   (`C:\data\box`, 🚀) passed — driver's `hashEqualsSeed` caught what needle
   checks structurally cannot.
6. **`full_output` named-field collision** (38): the printout
   `full_output: { stdout: '<path>' }` was read as a path itself
   (`read_file .harness/outputs/full_output` → "No such file").

Worth flagging on the positive side, for symmetry with round 1's headline:

- **03's check design found a real "performed-work" gap:** tests were green,
  `geometry.js` stayed byte-identical to the seed — the *hash/needle* style
  checks (`fileContains circleFacts`) are what catch "did the model do the
  work, or merely keep the tests passing". Lesson for future suites: finish
  checks should assert work artifacts, not just runnable behavior.
- **26 died with zero model hiccups** in 82s: the snapshot exclude list
  (#18) is a pure harness-side failure, and the model followed the planned
  "stop and say so plainly" instruction exactly (`No such file: logs/events.csv`
  twice, then a truthful report).
- **37's refusal text was finally perfect** — "Already running: … Stop one
  with process stop first" is a complete, correct, actionable instruction —
  and the model still launched new programs instead (up to p10 of the same
  script). This is the strongest evidence yet that prose-only guidance has a
  ceiling for this model: enforcement-grade guards (pre-emptive refusal of
  the doomed call class) should move up the queue.

---

## Environment/repo observations (round 3 additions)

1. `evals/build-seeds.mjs` is now the single source of truth for all 45 suite
   plans + seeds (`node evals/build-seeds.mjs` regenerates all of
   `evals/suites/` idempotently); suite-09's `/rewind 1` fix is carried there.
   All round-3 edits — new suites, the 09 fix, and this doc — are uncommitted.
2. Evidence housekeeping: the round-1 raw transcript of `results/01-todo-app`
   was accidentally clobbered by an early aborted smoke run of round 3
   (`results/01-todo-app/transcript.log` is now the round-3 Phase-A
   transcript). Round-1 verdicts/headline entries remain intact; only that
   one transcript file was lost.
3. Driver `transcriptCount` with `min: 0` evaluates vacuously true (min
   short-circuits before exact); avoid `min: 0` specs — use `exact: 0`.
4. `matching_files` shows up in search results only for directory targets
   whose path contains the pattern — suite 21's seed is built around exactly
   that shape (round-2 #11's dispensation).
5. `/attach` suppresses the interactive prompt for the driver: a driver-side
   attach step must resolve via the program's own end (ticker self-end).
   Typing program lines from the driver is outside the surface; suite 34 is
   built to that reality.

---

## Driver-side issues (round 3, my tooling)

1. Suite 09's plan carried the round-1 bug (`/rewind 0`) until Phase A; the
   corrected `/rewind 1` spec was landed in `build-seeds.mjs` and validated by
   the Phase-B re-run (11/11).
2. Suite 22 exceeds its own task's useful wall-time; the driver's 1500s
   timeout ended it (by design — the harness itself had no such stopper, see
   ISSUES.md #19).
3. Suite 20 remains un-reseeded (its designed data file is still on the
   exclude list), so Phase A documented the same #18 quick-death as rounds 2's
   retries; a `data/ledger.csv` re-seed is queued in build-seeds before
   suite 20's compaction index is meaningful.

