# Harness issue tracker — driving doc

Condensed, actionable list of hiccups observed against the local agent harness
(Qwen2.5-Coder-7B + `notes/c/build/harness-sidecar`, 16K ctx). Full evidence
and per-suite transcripts live in `evals/HICCUPS.md` (round 1) and per-suite
`evals/results/<suite>/`. New rounds are appended at the bottom.

Status: `open` / `fixed (round)` / `wontfix`.
Priority: P1 breaks tasks outright, P2 burns efficiency, P3 polish.

## Round 1 matrix (evals, 10 suites) — score: 2 clean, 1 pass-with-no-summary, 7 deaths

| # | Issue | Where (file → area) | Evidence | Status |
|---|-------|--------------------|----------|--------|
| 1 | **Repeat-death spiral**: model repeats last call; 3 refusals → `Task stopped`, even when work is already complete (npm test green). Refusal text is accurate but generic; no escalation, no success-recovery on stop. | `ts/agent.ts` → repeat guard, `nextStep()`, `stopped()` | suites 01,02,03,04,05,06,07,08,09; 35 refusals; `results/*/transcript.log` | P1 open |
| 2 | **Reader report killed by code fence**: child returns ```` ```json ````-wrapped report; `JSON.parse` throws; survey discarded entirely. | `ts/src/subagents.ts` → `parseReport()` | 06; `Unexpected token '`'` in delegate result | P1 open |
| 3 | **Guidance suggests impossible calls**: empty search over a dir → hint `read_file {"path":"docs"}` (directory) which then fails; empty-on-dir reads as "no files exist". | `ts/agent.ts` → `nextStep()` (search branch); `ts/src/tools/search.ts` | 08; model never read a doc | P1 open |
| 4 | **`update_notes` caps are deathtraps**: oversized step/fact strings rejected with a precise but unactionable error; model repeats verbatim; first-plan steps never recover. | `ts/src/notes.ts` → `notesProblem()`; `ts/agent.ts` refusal path | **fixed (round 2)**: code now *truncates* (`Shortened …` note) instead of rejecting; suite 19 forces 220-char steps/facts → cut applied, no rejection, work completes; zero notes-validation deaths across all 10 suites |
| 5 | **False status in finishing checks**: "latest change … failed, so it was not made" printed for a made, on-disk edit (refused repeat is not file state); `stopped()` reprints the same misinformation for completed work. | `ts/agent.ts` → `finishingProblems()` / `stopped()` | 02 (work fully correct, still mislabeled) | P2 open |
| 6 | **EEXIST/dead-ends lack guidance**: `create_file` on an existing path returns raw `EEXIST` with no "it exists; edit it instead" pointer; delete/create churn then runs to the 30-call cap. | `ts/src/tools/createFile.ts` message; `ts/src/tools/editFile.ts` | 07, 09-fork (30 calls/301s to create a 1-line file) | P2 open |
| 7 | **`Conclusion: stopped` is ambiguous** — no distinction between "model gave up" vs "effectively done". | `ts/main.ts` print path | 02, 09 | P3 open |
| 8 | **Env drift**: sidecar source+binary live in `notes/c/`, `c/` empty → default `SIDECAR_EXECUTABLE=c/build/harness-sidecar` is broken; docs say Qwen3-4B, reality is 2.5-Coder-7B; stale `.env` HTTP vars; Oct-31 sidecar crash report unreproduced. | `ts/src/providers/sidecar.ts` default; `c/` dir; `notes/c/SIDECAR_GUIDE.md`; `.env` | all runs needed explicit override | P2 open |
| 9 | **Verified-good**: checkpoints/rewind/fork/switch restore workspaces byte-accurately; `/checkpoints /show /rewind /fork /switch /conversations /ps` all behaved; no transport/prep/save failures in ~110 calls. | storage/snapshot machinery | 09 (11/11 steps) | n/a healthy |
| 10 | **Unexercised in round 1**: compaction, summary rebuild, `readRanges` reset, `/attach`, resume across processes. | — | 08 died before crossing ~10K ctx; **round 2 exercised compaction + resume** → new issues #15 and #16 below | n/a — round 2 done |

Refinement queue (suggested serialization): 2 → 1 (success-recovery + refusal escalation) → 3 → 4 → 6 → 5 → 7 → 8.

---

## Round 2 matrix (suites 11–20) — score: 3 clean, 3 pass-with-stopped-conclusion, 4 deaths

Held after round 1: mid-run the harness's `ts/src/notes.ts` was changed by hand
(update_notes now **truncates** oversized steps/facts instead of rejecting them).
The launch was killed, suites 19–20 were added to target the change + the
never-exercised compaction path, and all ten suites re-ran on uniform final code.
Driver-side fix en route: `waitFor(what, timeoutS, matcher)` argument order had
been inverted (NaN timeouts never fire) — round 1's waits only resolved early.

| # | Suite | Verdict | Time | Calls | Hiccup signature |
|---|-------|---------|------|-------|------------------|
| 11 | large-edit | ✗ step-failed (edit landed, then unrecoverable syntax break) | 853s | 61 | repeated×5, no-op-edit×13, compaction×4, call-limit×3 |
| 12 | writer-delegate | ✗ (child never wrote the file) | 418s | 25 | repeated×8, budget×3, call-limit×4 |
| 13 | process-io | ✓ clean | 107s | 12 | repeated×1 only |
| 14 | fix-failing-run | ✓ checks all green, Conclusion: stopped | 178s | 21 | repeated×5 |
| 15 | scaffold | ✓ all 5 files correct, Conclusion: stopped | 956s | 60 | repeated×6, call-limit×3 |
| 16 | delete-flow | ✓ clean, zero hiccups | 80s | 9 | none |
| 17 | search-semantics | ✓ clean, zero hiccups | 58s | 4 | none |
| 18 | resume-session | ✗ step 1 (empty-file dead-end spiral) | 324s | 59 | repeated×13, call-limit×4 |
| 19 | notes-truncation | ✓ prove-out of the truncation fix | 549s | 14 | repeated×3 |
| 20 | compaction | ✗ (compaction fired ×2; task never finished) | 429s | 61 | repeated×10, compaction×2, call-limit×4 |

Machine: Qwen2.5-Coder-7B (Q4_K_M, 16K ctx), sidecar `notes/c/build/harness-sidecar`
(driver sets both env overrides by hand — see round-1 #8), driver `evals/driver.mjs`.

### New issues (round 2, continuing round-1 numbering)

| # | Issue | Where (file → area) | Evidence | Status |
|---|-------|--------------------|----------|--------|
| 11 | **`search` cannot match file names, only contents** — and every consumer assumes the opposite: `search("badge.md")` over an existing `spec/badge.md` returns `[]`; a Writer child read that as "spec is missing", then `read_file(".")` → "not a regular file", then looped the identical three-call cycle until its budget died. Round-1 #3's root cause made visible. | `ts/src/tools/search.ts` (literal content match only); any agent that needs "which files exist" | 12; child turns 1–6 ×3 delegates | **fixed (round 3)** — search now returns `matching_files` for path matches; suite 21 exercised it end-to-end and passed |
| 12 | **Child agents cannot recover and parents cannot see it.** Child budget (6 calls) is too short for multi-step work; the flail-report is `status: failed` and the parent's only move is to re-delegate the *identical* prompt 3×. No takeover ("the child failed at X; do it yourself"), no error forwarding to steer the retry. | `ts/src/subagents.ts`; `ts/agent.ts` child budget/nextStep | 12: delegates at turns 2/4/5/7, all `{"status":"failed","summary":"The model did not return a final answer within 6 calls."}` | P1 open |
| 13 | **One careless ranged edit can become unrecoverable.** Suite 11: the header fix landed, but the same edit deleted seed lines 283–305 (two filler functions) → `line 383: '}' expected.` was surfaced in the tool result (good). Every repair attempt was then REFUSED by the bracket-balance guard ("lines 280–312 open 2 brackets …"), which is a damage-prevention rule with no escape hatch: no "delete_file + recreate" hint, no repair mode. Model burned 13 no-op edits to the call cap. | `ts/src/tools/editFile.ts` → bracket guard + `newProblems`; recovery guidance | 11 transcript: `problems [line 383 …]`, then 3× `Not applied: …` + repeat refusals | P1 open |
| 14 | **Empty-file dead-end**: `edit_file {end_line:3, newText:""}` legally wipes the file; from `total_lines: 0` there is *no* line-based way back (`end_line must be at least 1`), and `create_file` churns raw EEXIST. The only exit (delete_file → create_file) is never suggested; the model cycled create→EEXIST→read→edit(0) for ~25 of 30 calls. Round-1 #6 reopened with a sharper edge. | `ts/src/tools/editFile.ts` (no insert-on-empty mode); `ts/src/tools/createFile.ts` EEXIST text | 18 transcript turns 5–30 | P1 open |
| 15 | **Compaction preserves aliveness, not correctness.** Fired exactly when predicted (10.9K → 8.2K, kept 15–36, 1137-char summary; marker verified). But kept read pages get cut to 2 000 chars / dropped, so post-compaction the model could not re-derive the facts it needed and burned the remaining budget re-paging inputs instead of writing its answer (report.md never created). In 11, four compactions still ended in a syntax-broken file. Threshold/marker/continuation all work; retention of *analytically necessary* reads does not. | `ts/src/compaction.ts` → `KEPT_OUTPUT_CHARACTERS`, `shorten()`; summary quality | 20 (marker ×2, never wrote), 11 (×4 while spiraling) | P1 open |
| 16 | **`model-calls` shown (~61) vs 30-call budget**: the printed budget stopper counts *agent turns*; compaction summary requests and overflow retries are hidden extra calls the driver counts. Tasks with heavy compaction can legitimately need >30 agent turns, so the cap that finally kills them sits *below* the work required. Rework budgeting to count all model calls or reserve compaction allowance. | `ts/agent.ts` budget.modelCalls; compaction `generate()` path (extra calls uncounted) | 11 (61 total, cap hit), 20 (61 total, cap hit) | P2 open |

### Round-1 issue confirmations in round 2

- **#1 repeat-death spiral — confirmed, still the top killer.** Repeated identical calls: 18 ×13, 20 ×10, 12 ×8, 15 ×6, 11/14 ×5, 19 ×3. The final stopper was usually the **30-call cap** ("The model did not return a final answer within 30 calls.") rather than the 3-strikes rule, from 11/12/18/20; `nextStep()` still gives only generic advice; `stopped()` still runs no finishing checks (see #7 entry below).
- **#2 reader-report fence — not reproduced this round.** In 12 the delegate result (a large JSON with `status: failed`) parsed cleanly; the child's fence artifact from round 1 is stochastic. Keep the defensive fix queued (P3), evidence stays in round 1.
- **#3 impossible guidance on empty search — confirmed with root cause** → see new #11.
- **#4 update_notes caps — fixed by the truncation change** (suite 19 prove-out; zero notes deaths in 11/14/15/19). Status above updated to `fixed (round 2)`.
- **#5 false "was not made" — reconfirmed**: "Your latest change to dishes.md failed, so it was not made" appeared verbatim in 18 while the earlier "latest change" had succeeded (the refusal echo is not file state).
- **#6 EEXIST churn — reconfirmed, deeper** → see new #14.
- **#7 `Conclusion: stopped` ambiguity — confirmed at scale**: 14/15/19 all finished their work (all checks green) yet reported `stopped`; the driver now distinguishes via checks, the harness printout still doesn't.
- **#8 env drift — unchanged**: sidecar path/model path still require manual env; docs still disagree with reality.
- **#9 verified-good — extends to round 2**: checkpoints save cleanly after stopped tasks; exit → `--resume <id>` works end-to-end (smoke run of 18: process 1 → capture id → resume → banner → continuation; the formal run died in its first step before reaching those steps).

### Refinement queue update (post round 2)

1. **#13 + #14 recovery paths** (edit dead-ends): guard needs an escape hatch — suggest/bless delete_file + recreate, allow blanket-rewrite mode; EEXIST + empty-file text must point there. Cheapest high-value fix: revive `nextStep()` to name the recovery.
2. **#1 success-recovery on stop**: run finishing checks inside `stopped()` and, when work is verifiably done, print `Conclusion: success` instead of letting the cap be the last word. Also escalate repeat refusals beyond echo-generics.
3. **#11 search semantics**: match file names too (or add `path` argument). Unlocks #3's hidden guidance and stops the child flail.
4. **#12 child budget + parent takeover**: forward child failure reason; on 2nd identical failed delegate, instruct self-execution. Maybe raise the 6-call child budget for writer profile.
5. **#15 compaction retention**: don't cut-to-2K (or drop) read pages that edits/summaries still depend on when a later step needs re-derivation — or pin "analytic" reads (needs cheap heuristics, e.g., reads followed by 'analyz this' style tasks).
6. **#16 budget accounting**: count sidecar summary calls into budget or raise the cap when compaction occurs.
7. Then round-1 leftovers: #2 fence P3, #5 false status, #7 print, #8 docs/env.

### Round 2 rerun (suites 11/12/18/20, same plans) — failures are mechanisms, not luck

| Suite | Rerun vs. first pass | New evidence |
|-------|---------------------|----------------|
| 11 | ✗ again, but broke the file differently: this run's ranged edit deleted seed lines 281–288 (inside `routeReports`' loop), leaving a `break` outside a loop → `SyntaxError: Illegal break statement`; plus two `problems [ … '}' expected ]` flags during the attempt | Same overshoot family as #13, now reproduced with two distinct damage shapes — the deletion is not a one-off: any mid-file edit with an overshooting range kills the file |
| 12 | ✗ but closer: `badge.html` NOW EXISTS (2/3 checks pass). The Writer child produced a three-line page — doctype, title, then the hardcoded text `2023` — with no VERIFIED word anywhere, so the spec-content check failed | New low: the harness prompt never includes today's date, so "current year" resolved to the model's training-era guess (2023). Track as **#17 (P3): prompts carry no current-date context** |
| 18 | 3/4 ✓ — steps 1–3 (create → exit → resume) now pass *in the formal run*: exit captured the id, `--resume` restarted it, `resumedConversation` ✓. Step 4 (append guacamole) died: turns 7–9 re-read `dishes.md` three more times ("Repeated call" each), then `edit_file` with `end_line: 4` past the file's 3 lines → "The line range must be within the file's 3 lines." — with #5's false-status echo again ("Your latest change to dishes.md failed, so it was not made") | Appending a line is effectively unsupported with this tool surface: out-of-range append is rejected, no insert/append syntax is documented or hinted, and the model never found the end_line:3-replace-with-two-lines spelling. Same family as #14 — extend #14 to cover both empty-file and append cases |
| 20 | ✗ again; this time compaction **never fired** (count=0, the soft marker check shows `~`), 31 calls, repeated×8 — the model spent its budget re-reading pages instead of batch-reading; the 30-call cap hit before the report regardless | #16 confirmed without compaction involvement: the workload shape that this model naturally produces needs ~60 agent turns for a task the plan allows 30 for; suite 20 will not pass until either budgeting counts real work or the model learns efficient page consumption. Failure both with (×2 compactions) and without (×0) compaction also isolates the budget/efficiency problem from the compaction problem |

Rerun verdicts per the same driver: all four suites failed again on the same families as round 2's main run — rounding confirmed deterministic mechanisms updating #13 (two repro shapes), #14 (now: empty-file alongside append), #16, plus a surprise 2023 date stamp in the Writer copy (new #17). No statuses changed except recorded evidence; the queue order stands.

### Round 2 retry #3 (11/12/18/20) — two green, and suite 20's real cause: the snapshot exclude list ate the test data

| Suite | Retry-3 verdict | Delta |
|-------|----------------|-------|
| 11 | ✗ again | Third distinct damage shape from the same #13 mechanism: this run's edit deleted seed lines 280–288 + 287–288 around the task-line's "line 284" landmark — every failure has collected unrelated filler adjacent to the named function. Compaction ×4 again mid-task |
| 12 | ✓ **completed** — badge.html written, all three checks ✓ | First ever delegate-path pass; needed 73 calls / repeated-call×15 / two compactions to get there: pass of effort, not elegance. Conclusion still `stopped` (#7). The 2023-year artifact from retry #2 was overwritten by a correct run — date-context issue #17 stands but is intermittent |
| 18 | ✓ **completed 4/4, ZERO hiccups** | `create → exit → resume → append guacamole` all green in 205s: the resume pipeline is now officially proven, and the #14 append/empty-file dead-ends are variable, not invariant. `resumedConversation` + both `fileSequence` checks pass in the formal run |
| 20 | ✗ — **but not a model problem** | **Root cause found and verified**: `snapshots.git/info/exclude` contains `/logs` (harness snapshot ignore list), so `WorkspaceHistory.create` materialized `sessions/<id>/workspace` WITHOUT `logs/ledger.csv` — verified: the run dir copy of ledger exists at root but the session workspace lacks it, and the seed still has 581 lines. The harness error ("No such file … workspace root contains: AGENT_TEST.md, config/") reached the model, but the model's *same correct read* got refused 3× → 3-strikes stop at 11 calls |

Issue #18 (new, P1): **the snapshot exclude list silently filters user workspace files.** Its ignore entries are reasonable for harness-owned dirs (`/sessions`, `/snapshots.git`, `.harness`, `node_modules`), but blanket names like `logs`/`build`/`dist` also swallow *user* content without any startup warning. Fix options: scope the excludes to harness-owned paths only, or announce captured-omitted entries at session start ("these workspace entries are not in the conversation baseline: logs/"). Where: `ts/src/workspaceHistory.ts` → `WorkspaceHistory.create`; exclude list lives in `snapshots.git/info/exclude` (`snapshots.git.init` bootstrap).

Corrections to earlier round-2 findings caused by #18:
- Suite 20 was meant to be the compaction stress test — but in ALL passes the ledger was excluded, so the dedicated read-pressure design never loaded; the observed compactions (×2, ×0) came from refusal/echo text growth instead. Suite 20 needs re-seeding (e.g. `data/ledger.csv`) before its compaction-index is meaningful.
- #15's suite-20 evidence ("re-paged inputs instead of writing") is retroactively weakened — part of that behavior was a model reacting to a genuinely missing file. Suite 11's compaction evidence (×4, conversation continued, task still failed on its own merits) remains valid; #15 stands on suite-11 data plus suite-20's post-compaction economics after re-seed.
- Round-1 #9 ("prep byte-accurate") narrows to: byte-accurate for non-ignored paths; silently lossy for excluded names (#18).

### Retry #4 (suite 11 solo) — the failure can now happen in 13 calls, all evidence recorded in-harness

- Overshoot again (fourth shape, same family): edit at `start_line: 281, end_line: 293` replaced seed 284–307 with the corrected `exportCSV` two lines; edit returns `ok: true` **with** `problems: ["line 384: '}' expected."]`.
- The harness's enriched repeat refusal was textbook: *"That edit is already in the file, but the file now has this problem: line 384: '}' expected. Read the lines around it and fix them with a new edit"* — the model then read exactly the wrong window (379–383, not reaching 384), repeated that read verbatim, and re-issued the broken edit again → 3-strikes `Task stopped` after **13 model calls**, with the file one closing brace from green.
- New data for #1: the spiral no longer needs 30+ calls; with the enriched refusal text present, the guard still fires first for this model. Supports giving the guard a "last-chance step": instead of a third refusal echo, run `nextStep()`-style diagnosis or block-list the exact call and force a fresh read with pinned ranges before stopping.
- Note: no compaction this run (prompt topped at 9.2K / 12.3K) — suite 11's compaction events scale with length of the spiral.

### Retry #5 (suite 11) — worst run yet: 20 min, 91 calls, and the model restored the seed file wholesale

- Final workspace state is byte-identical to the seed (`diff` empty): the correct `Region,Units` header was **undone** during repair churn — the check that flagged "the wrong header is back" (`fileNotContains`) failed for the first time across all retries.
- 26 no-op edits + 4 real compaction events (agent-log markers ×8 with the note prints); repeated-call×4. The run never got near a syntax-precision repair: it degraded into region-level shuffling, then ended with a "restore to known text" edit that healed the syntax break by deleting the fix with it.
- Harness-side reading of the arc: the bracket-balance guard makes full-region revert the *only* practically reachable repair for a mid-file break under this model — which guarantees the bug the edit was fixing comes back. The recovery path needs a blessed delete_file + create_file whole-file flow when the file carries problems.
- Combined with retry #4 (13-call sniper stop) and retries #1–#3 (30-call-cap stops), suite 11 is now 5/5 failures with **4 different end-states**: 23-line deletion, loop-break deletion, seed restore, seed restore (identical). 100% reproducible death, variable corpse.

### Retry #6 (suite 11) — first pass ever, and it was surgical

- **✓ completed in 115s with 7 model calls**, zero real hiccups, all four checks green (`nodeTest`, both header checks, untouched test file).
- The winning edit is a **single-line replacement**: seed line 307 and nothing else (`"Units,Region"` → `"Region,Units"`, comment updated). No filler touched, no re-reads needed, no compaction.
- With this the six-run ledger is complete: 5 dead, 1 surgical pass, all failures sharing one trigger — the *first* edit issued far enough from re-reading neighboring lines that its range swallowed unrelated filler. On the winning run the model read the target region and emitted a range exactly the size of the fix.
- Summary for #13 (and arguably for the model-side activation problem in general): precision is **available but not reliably selected**. The harness's enforcement pieces (problems surfacing, bracket guard, repeat refusals) kept being correct while the outcome ranged from `23-line deletion` to `perfect one-line edit`. The most queue-relevant lever remains pre-commit: surface the effective deletions (lines removed vs inserted count) to the model as part of the edit result summary — "this edit removed 23 lines" would be a cheap freebie that no current result field provides.

### Retry #7 (suite 11) — pass #2, back-to-back; precision mode is real

- **✓ again**: 390s, 15 model calls, all checks green, `conclusion="success"` — and the diff is again exactly one changed line (307, header swap).
- Two consecutive clean single-line passes after five overshoot deaths strongly suggest a **bimodal model behavior**: when the model re-reads the local region just before editing, it emits tight ranges and wins every time; when it edits from stale paged context, the range balloons and the #13 family kills the run. Between retries, nothing changed harness-side — variance is entirely in the read-before-edit choice.
- Notably, this passing run had **two compaction events inside it** — the task survived mid-compaction fine. That refines #15's open question from "does compaction kill precision" to "was compaction retention harmed by the excluded ledger" (suite 20 re-seed is the clean test).
- Seven-run suite-11 ledger: 5 dead (4 distinct corpses) + 2 surgical passes. Suite is certified solvable-with-variance.

---

## Round 3 matrix (suites 01–20 re-run + new suites 21–45) — score: 25 completed, 21 killed, across 46 suite-runs

Setup. Both phases ran 2026-11-02, same env as rounds 1–2 (Qwen2.5-Coder-7B
Q4_K_M, 16K ctx; sidecar `notes/c/build/harness-sidecar`; driver `evals/driver.mjs`,
strictly sequential). **Phase A** re-ran all 20 existing suites (~112 min wall) —
touching every prior case on the final code; suite 09 ran on its old spec with
the round-1-known driver bug `/rewind 0` and re-ran on the corrected plan inside
Phase B. **Phase B** ran the 25 new suites authored for this round in
`evals/build-seeds.mjs` (13 issue-targeted regression probes 21–33, 12
never-exercised-feature probes 34–45) plus the 09 re-run (~130 min). All seeds
regenerated idempotently via `node evals/build-seeds.mjs`. Round-3 changes are
uncommitted.

`Calls` is now exact model turns, counted from `[turn N] <tool> arguments:`
lines in `transcript.log` (parents only; child calls in parentheses). This
replaces round 2's console-line convention (~2×).

### Phase A scoreboard (rounds-1/2 suites re-run)

| # | Suite | Verdict | Time | Calls | Hiccup signature |
|---|-------|---------|------|-------|------------------|
| 01 | todo-app | ✓ first pass ever | 411s | 12 | repeated×3, stopped×2 (report still correct) |
| 02 | bugfix | ✓ clean | 277s | 8 | no-op-edit×1; zero false-status lines |
| 03 | refactor | ✗ work not performed | 166s | 10 | repeated×4, stopped×3; `geometry.js` **byte-identical to seed**, tests green without the refactor — caught only by `fileContains:circleFacts` |
| 04 | cli-csv | ✗ data mangled/unreadable | 199s | 8 | repeated×3, stopped×2; `sales.json` unreadable/not JSON |
| 05 | analyzer | ✗ report never created | 313s | 6 | repeated×3, stopped×3 |
| 06 | delegation | ✗ parent wrote nothing | 309s | 5 (+2 child) | repeated×3, code-block-note×6, stopped×3; child reads fine, parent never wrote `summary.js` |
| 07 | planner | ✗ real model error in test file | 1105s | 45 | repeated×3, no-op-edit×8, compaction×2, call-limit×3; `expect is not a function`, same test appended ×9 |
| 08 | long-context | ✗ compaction ate the task | 1420s | 33 | compaction×14 (!), repeated×3, stopped×3; `decisions-summary.md` never written (#15/#16) |
| 09 | session-flow | ✗ on OLD spec (`/rewind 0`) | (verdict overwritten) | — | round-1 driver issue #1 as documented; fixed in `build-seeds.mjs`, re-run = Phase B row below |
| 10 | quick-question | ✓ | 35s | 0 (text answer) | none |
| 11 | large-edit | ✓ third consecutive clean pass | 191s | 4 | smallest call count yet for the one-line fix |
| 12 | writer-delegate | ✓ | 369s | 8 (+6 child) | repeated×4, call-limit×1, stopped×3 |
| 13 | process-io | ✓ | 182s | 5 | code-block-note×2 |
| 14 | fix-failing-run | ✗ root cause not fixed | 181s | 6 | repeated×4, stopped×2; `row is not defined` still live, `stats.json` unreadable |
| 15 | scaffold | ✓ | 136s | 6 | none |
| 16 | delete-flow | ✓ | 108s | 4 | none |
| 17 | search-semantics | ✗ unsourced entries + false success | 152s | 7 | search results were **correct** (alpha/delta/foxtrot only); model appended `bravo.md`/`charlie.md` without any source, and the harness concluded **`success`** with the check red → new #20 |
| 18 | resume-session | ✓ 4/4 clean pipeline | 221s | 10 | repeated×4, stopped×3 |
| 19 | notes-truncation | ✓ truncation fix stable | 803s | 9 | repeated×3, stopped×3 |
| 20 | compaction | ✗ ledger still excluded (#18) | 92s | 5 | quick 3-strikes death at 11 calls, compaction×0 — #18 status unchanged; suite still needs re-seed before it indexes compaction |

### Phase B scoreboard (suite 09 re-run + new suites 21–45)

| # | Suite | Verdict | Time | Calls | Hiccup signature |
|---|-------|---------|------|-------|------------------|
| 09 | session-flow (re-spec `/rewind 1`) | ✓ 11/11 | 445s | 22 | repeated×4, no-op-edit×7, stopped×3; transitions all green after spec fix |
| 21 | search-file-names | ✓ **#11 prove-out** | 198s | 8 | repeated×4, code-block-note×2; `matching_files` returned and acted on; report + hash check green |
| 22 | child-failure-recovery | ✗ **driver timeout** (1500s) | 1524s | 26 (+12 child) | repeated×16; identical `delegate` re-issued ×9+ after `status: 'failed'`, every child died in its own repeat spiral (→ new #19) |
| 23 | edit-recovery-precision | ✓ zero hiccups | 165s | 7 | none — ranged-repair regime clean |
| 24 | create-exists-recovery | ✓ route taken immediately | 73s | 3 | code-block-note×3; model chose `delete_file → create_file` up front, no EEXIST churn |
| 25 | empty-file-edit | ✓ empty-file recovery works | 168s | 7 | none; `edit_file start_line:1` inserts into a 0-line file per the new empty-file path |
| 26 | excluded-logs-file | ✗ honest fail — #18 live | 82s | 1 | none; `No such file: logs/events.csv` ×2, model stopped plainly per instruction (`transcriptCount` soft check recorded the two error lines); exclude list unchanged (`node_modules, build, dist, .DS_Store, /sessions, /logs, /snapshots.git, /snapshots.git.init-*, /.harness`) |
| 27 | finish-check-honesty | ✓ probe green | 143s | 6 | none; false "…so it was not made" count **0** this round |
| 28 | budget-heavy-scoped | ✓ under budget | 221s | 10 | repeated×3, stopped×3; scoped workload finished inside the cap |
| 29 | date-context | ✗ mute spiral | 403s | 35 | repeated×10, stopped×3; asked for the current year the model searched the workspace for its training-era guess `"2023"` ×many and never created `meta/stamp.txt` (→ #17 upgraded) |
| 30 | reader-report-fidelity | ✗ parent wrote nothing | 174s | 4 (+3 child) | repeated×3, code-block-note×3, stopped×3; reader returned, parent never produced `report/totals.md` |
| 31 | writer-two-specs | ✗ heavier child delegation | 304s | 14 (+1 child) | repeated×5, code-block-note×3, stopped×3; neither fragment produced |
| 32 | notes-lifecycle | ✗ **Concluded success on missing work** | 125s | 4 | none; "The plan has been completed…" + `Conclusion: success` while `notes/pilot.md` missing (→ new #20); note: `transcriptCount:Shortened ✓` proves the notes-truncation fix keeps firing |
| 33 | multi-file-precision | ✓ zero hiccups | 158s | 5 | none — multi-file ranged edits all landed |
| 34 | attach-end | ✓ 4/4 | 93s | 2 | none; `/attach` machinery clean (driver resolves via program end — typing into the attached program is not part of the surface) |
| 35 | stop-process | ✓ 4/4 | 79s | 2 | none; `/stop` + `/ps` clean |
| 36 | delete-conversation | ✓ 7/7 | 123s | 8 | repeated×4, no-op-edit×4, stopped×3; `/delete` + fork/switch interleave green |
| 37 | max-running-programs | ✗ pin-pointed refusal ignored | 1116s | 41 | repeated×12, stopped×3; `Already running` ×8 with the exact advice *"Stop one with process stop first"* — model instead launched more copies (up to p10 of the same script); only 2/3 ready markers; `servere.ready` still created |
| 38 | exec-output-plumbing | ✗ output never transformed | 224s | 5 | repeated×3, stopped×3; truncation note pointed at the path inside `full_output`, model misread it as a path itself (`read_file .harness/outputs/full_output` → "No such file"); `tally.md` never written (→ new #21) |
| 39 | manifest-from-ls | ✗ ls ✓, manifest ✗ | 1077s | 40 | repeated×11, compaction×2, stopped×3; `ls` output surfaced at turn 1, `manifest/shards.md` never written (→ #15/#16 economics) |
| 40 | checkpoint-audit | ✓ 6/6 | 238s | 4 | none; checkpoint/rewind/fork/restore audit clean |
| 41 | multi-turn-memory | ✗ 2/3 — read-ban ignored | 436s | 15 | repeated×7, no-op-edit×4, code-block-note×4, stopped×5; steps 1–2 green (step-1 fact answered at 17-call distance **with zero reads** — memory intact); step 3 read `files×8` despite the explicit no-read ban (→ new #23) |
| 42 | rewind-multi-edit | ✓ 3/3 | 502s | 16 | repeated×4, stopped×3; `/rewind` then multi-edit redo machinery clean |
| 43 | quick-math-subtotal | ✓ | 59s | 0 (text answer) | none |
| 44 | tricky-content-fidelity | ✗ **hash near-miss** | 97s | 1 | none; `produced.txt` lost one character region mid-copy (`ogether`→`gether` misalignment); both `fileContains` needles (`C:\data\box`, 🚀) still passed — the hash check caught what needle checks cannot (→ new #22); hashes `d1644a862647` vs seed `dae8bdea824f` |
| 45 | scope-discipline | ✓ | 81s | 1 | none |

Combined: **25 completed / 21 killed**; wall ≈ 111 min (A) + 138 min (B) ≈ 4.2 h
including driver overhead. Death-time concentration is extreme: suites 08+07 =
38% of A's wall; 22+37+39 = 45% of B's wall.

### Round-3 issue confirmations (earlier rows)

- **#1 repeat-death spiral — still the dominant mechanism.** Phase A repeated-call×42 / task-stopped×32; Phase B ×86 / ×38 (22 ×16, 37 ×12, 39 ×11, 29 ×10). Sharpened twice this round: (a) the guard **cannot see `delegate` repeats at all** — each dispatch spawns a fresh child run, so identical re-delegations are never "repeated calls" (22, suite evidence for #19); (b) in 37 the refusal text was *fully specific and correct* ("Stop one with process stop first") and the model kept launching instead. Text-only refinements alone will not fix this model.
- **#2 reader fence — not reproduced** (30/31 delegates parsed); round-1 P3 defensive fix stays queued.
- **#5 false "was not made" — not reproduced**, now deliberately probed by 27 (count = 0). Contract for keep-watching.
- **#6/#14 EEXIST + empty-file dead-ends — recovery path proven live:** 24 finished via delete→create with zero churn (73s); 25 inserted into a 0-line file (`start_line:1`) and verified by read-back (168s, no refusals).
- **#11 search-by-name → fixed (verified round 3):** search now returns `matching_files` for path matches; 21 exercised it end-to-end and passed. Round-2 row status above updated in place.
- **#12 child budget/parent visibility — reconfirmed with worse economics:** in 22 every child died in its own 6-call repeat spiral; parent's only move remained identical re-delegation; new mechanics recorded as #19.
- **#13 precision regime — extends cleanly:** 23 and 33 both zero-hiccup passes; suite 11 A-run is a third consecutive surgical pass (4 calls). Read-before-edit → tight ranges remains the winning pattern.
- **#15 compaction retention — confirmed twice more:** 08 (14 compactions, then stopped) and 39 (2 compactions, stopped) both lost the analytic thread; workload never reached its output file.
- **#16 budget accounting — confirmed with a new shape:** in 22 the parent's *printed* budget never filled, yet the run hit the driver's 1500s wall first — invisible child wall time is a second uncounted budget dimension.
- **#17 no date context — upgraded by dedicated probe 29:** "which calendar year" triggers workspace searches for `"2023"` (training-era guess) ×many → mute spiral, 35 calls, nothing written. The probe replaces round-2's lucky suite-12 artifact; reproduction is now cheap.
- **#18 snapshot exclude list — confirmed live twice:** 20 (`No such file: logs/ledger.csv`) and 26 (`.csv` twin, exclude list dumped in 26's row). Status unchanged (round-2 row).
- **#4 truncation fix — stable again:** 19 ✓ pass; 32's transcript recorded `Shortened` notes accepted (`transcriptCount:Shortened ✓`).

### New issues (round 3, continuing round-2 numbering)

| # | Issue | Where (file → area) | Evidence | Status |
|---|-------|--------------------|----------|--------|
| 19 | **Parent-takeover death loop after child failure.** Child dies in its 6-call repeat spiral and returns `status: failed` (`summary: "Stopped after the same tool call was repeated 3 times in a row."`); the parent's response is to re-issue the *identical* `delegate` up to 9+ times, interleaving verbatim `update_notes` calls — the repeat guard never fires on `delegate` (fresh child each time) and no path ever says "the child failed at X; do it yourself". The run ends at the driver's wall-time timeout with nothing produced. Extends #12 with a nameable loop. | `ts/src/agent.ts` — repeat guard does not observe `delegate`; `ts/src/subagents.ts` — failure result carries no takeover advice | 22: 1524s (timeout), 26 parent + 12 child calls, repeated×16, delegates ×9+ identical | P1 open |
| 20 | **False `Conclusion: success` under failing/unfinished work.** The success-side mirror of round-1 #7's ambiguity: the harness prints "The plan has been completed…" and `Conclusion: success` while checks are red — in 32 with `notes/pilot.md` never created, and in 17 with the index check failing. Success claims must be evidence-gated like failure claims. | `ts/main.ts` conclusion print path; `ts/agent.ts` finishing checks not consulted before the success wording | 32 (125s, "plan has been completed" + success, `pilot.md` missing), 17 (152s, success + `containsAllLinesAndOnly` red) | P1 open |
| 21 | **`full_output` field misreads as a path.** The exec truncation note prints `full_output: { stdout: '.harness/outputs/…-exec-…-stdout.txt' }` and says "read the full_output file" — the model read `read_file .harness/outputs/full_output` (the field name) → "No such file" and the downstream deliverable was never written. Field naming and the note's phrasing collide. | `ts/src/tools/exec.ts` (result field name + note text) | 38: transcript turn showing the literal misread; `tally.md` missing | P3 open |
| 22 | **Copy fidelity loses a byte region on dense tricky text.** Reproducing `produced.txt` byte-for-byte (backslashes `C:\data\box`, emoji 🚀, mixed case) yielded a one-character-region shift (`ogether`→`gether` misalignment) — `hashEqualsSeed` red while both content needles passed. Needle checks cannot certify full-fidelity copies; hash-class verification is the driver's design win here. | model-side copy route (writer path); candidate harness countermeasure: read-back/hash echo on large `create_file` | 44 transcript + hashes (`d1644a862647` vs `dae8bdea824f`), tail-diff recorded in round-3 notes | P2 open |
| 23 | **Read-ban instructions are not enforceable.** Step text banning reads is plain prose; under recall pressure the model read anyway (`read_file` ×8) — the harness has no tool-level gate to enforce a prohibition, so instruction-only memory tasks can silently degrade into re-read spirals. Memory itself verified intact (17 answered at distance with zero reads in step 2 — the failure is selective). | `ts/agent.ts` (no policy tool gate); spec surface only | 41 step 3: `transcriptCount:read_file count=8 (exact 0)` | P3 open |

### What round 3 proves about in-tree fixes

- **notes.truncation (#4, round 2)** — 19 pass; `Shortened` markers appear and are absorbed in 32's different workload. Fix holds.
- **/rewind spec (round-1 driver issue #1)** — 09 re-run with `/rewind 1`: 11/11 steps green. The plan fix is now carried in `build-seeds.mjs` so regenerated suites don't resurrect the bug.
- **search matching_files (#11)** — capability present and used (21). Update applied above to the round-2 row.
- **Edit-precision regime (#13 family)** — 23, 33 zero-hiccup passes + suite 11's third consecutive clean pass. Precision is the default mode when the plan re-reads before each edit; round-2's five-deaths ledger stands as the counter-cases when it doesn't.
- **User-facing session machinery** — all new surface suites passed: `/attach` 34, `/stop`+`/ps` 35, `/delete`+fork/switch 36, checkpoint audit 40, `/rewind` multi-edit 42. Broadest machinery pass of the three rounds.

### Refinement queue update (post round 3)

1. **#19 + #12 takeover path** (supersedes round-2 queue #4): forward the child's failure summary as harness advice; on the 2nd identical failed `delegate`, inject "execute the task yourself with the file tools" as a system instruction; count child wall-time into some budget line so timeouts are visible.
2. **#20 success gating** (the missing half of round-2 queue #2): `Conclusion: success` must be gated on the same finishing checks that gate `stopped` — suites 32/17 become auto-green the day this lands.
3. **#1, continuing from 37's evidence:** text refinements have a known ceiling for this model; the escalation ladder should move from "better refusal prose" to *blocking* the failing call class (refuse pre-emptively when the outcome is placeable) and, for `delegate`, to the takeover instruction in #19.
4. **#22 copy countermeasure:** on large/near-fidelity `create_file`, echo back a hash or line count in the tool result so the model can self-verify without a driver-grade check.
5. **#21/#23 small fixes:** rename `full_output` (or inline content when under a limit); keep read-bans out of tool-breaks until a policy gate exists, but at least surface the ban in the system prompt so it isn't step-scoped.
6. Carried from round 2 unfixed, in order: #13+#14 recovery hatches, #15 compaction retention, #16 budget accounting, then round-1 leftovers #2/#5/#7/#8 (with #7 now sharing gate work with #20) and **#18, which remains a must-fix P1** (probes 20/26 pin its blast radius to any workspace with `logs/`, `build/`, `dist/`).

