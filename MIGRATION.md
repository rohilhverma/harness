# Migration plan: LangChain.js v1 agents

Status: **approved 2026-12-05; MCP dropped the same day; built and checked by
replay; the live before/after comparison is unfinished.** Sections 2–5 are the
plan as approved. Where the code ended up differently, [As built](#as-built-2026-12-12)
below is what is true.

Goal: move the harness's agent loop onto LangChain.js v1 (`createAgent`, which
runs on LangGraph.js) without making the agent worse, with minimal code
changes. The C++ sidecar in `notes/c` is not touched. `ConversationStore` +
`WorkspaceHistory` stay the source of truth.

**Decided:**
- **No MCP.** The built-in tools need the agent's read records and are worded
  for a 7B model, so serving them over MCP would cost a lot for little reuse.
  They stay in-process as LangChain tools. An MCP client (`MCPAdapter`) can be
  added when there is a real external server to connect.
- **One agent for parent and children:** `createAgent` with harness
  middleware, instead of a hand-built `StateGraph`.
- **No old-format conversations:** they are no longer resumable.
- **Testing:** replay at every phase, plus 15 live suites × 3 seeds at
  checkpoints.
- **Writer tools stay as today** (D2); approval scope per D4; stop rule per D7.

## As built (2026-12-12)

The code moved onto LangChain with fewer changes than section 2 planned, to keep
behavior byte-identical. Where this list and section 2 differ, this list is
right. The step-by-step flows are in [notes/SYSTEM_FLOWS.md](notes/SYSTEM_FLOWS.md).

- **No `createHarnessAgent` factory and no six named middleware.** The
  `Agent` class stays. `Agent.run` builds one `createAgent` per task with one
  `harness` middleware whose hooks are closures over the old loop's state:
  `wrapModelCall` → `callModel` (which calls `startTurn`), `afterModel` →
  `conclude`, `wrapToolCall` → `runCall`. The loop bodies were copied as they
  were, which is why replay shows identical requests.
- **State stays where it was.** Per-task counters live in those closures and
  `RunBudget` in the per-call tool context, not in LangGraph state. A `started`
  set keeps a call that resumes after an approval pause from being logged or
  counted twice.
- **Approval** is LangChain's `humanInTheLoopMiddleware`, one decision per call
  (edits, creates, deletes, `exec`, `process` input or stop, Writer
  delegations), listed after the harness middleware so refused calls never
  pause. `MemorySaver` exists only while approval is on.
- **Children** are `new Agent(...)` with the same middleware, through the child
  provider wrapper (sequence 1). The report is validated with a zod schema
  (`REPORT.safeParse`) after the existing fence unwrapping, not through
  `responseFormat`. Reader and Writer tools are fixed in code
  (`READ_ONLY_TOOLS`).
- **Deleted:** `ModelClient`; the `run_command`, `start_process` and
  `send_input` tools (`processes.ts`). Conversations that used them are
  refused at `selectTools`.
- **Kept:** v1 header handling in `ConversationStore` and `main.ts`, and
  `LEGACY_SYSTEM_PROMPT`, which is the base the current prompts are built from
  despite its name.
- **`recursionLimit`** is 10,000, so the harness's own budget is what stops a
  task.
- **Stage 2: LangChain owns the loop (2026-12-12).** The closures became five
  named middleware (`limits`, `prompt`, `answers`, `toolGuard`, approval);
  the task's messages live in LangGraph state, seeded from the saved
  conversation and copied back when the task ends; the tools are real
  LangChain tools run by LangChain with the task's runtime `context`. Gone:
  the tool-call queue, the "ask again" marker message, the `started` set and
  running tools by hand. LangChain gets an open tool schema (the real one is
  in metadata for the prompt) so the harness's forgiving argument checks still
  apply. Replay against the recordings matched exactly as far as stage 1 did;
  line count was about unchanged (4,739 → 4,756), the gain is structure.
- **Simplified afterwards (2026-12-12).** With the loop on LangChain, the
  guardrails that fired often but rarely changed the outcome were removed:
  resampling, the stuck ladder and next-step hints (now one repeat rule), the
  repair search (`repair.ts`), the quoted-line check, and `edit_file`'s
  automatic range moving. The old-format (v1) conversation support went too,
  and `agent.ts` was split into `agent.ts`, `src/guards.ts` and
  `src/finishing.ts`. The codebase went from 5,777 to about 4,700 lines. This
  changes behavior and has not been re-measured live.
- **Results so far:** replay of 18 recorded runs: 15 byte-identical requests,
  3 differ only by program timing (the old code differs the same way). Live,
  on the 20-suite coding bench at seed 1, the new code passes 8. A
  before/after run was cut short by the laptop sleeping; on the 8 suites with
  valid results for both, 7 match and one held-out suite (46) passed on the
  old code and failed on the new. See [notes/decisions.md](notes/decisions.md).

---

## 1. How it is wired today

```
main.ts ── owner() per conversation
  ├─ SidecarProvider (ts/src/providers/sidecar.ts) ── JSONL ──> C++ sidecar
  │     renderQwen / parseQwen / qwenGrammar (ts/src/providers/qwen.ts)
  ├─ tools built in-process, rooted in sessions/<id>/workspace
  │     read_file, search, edit_file, exec, process, create_file, delete_file,
  │     update_notes (notes.ts), delegate (subagents.ts)
  │     + legacy variants for old conversations
  ├─ Agent (ts/agent.ts) ── ModelClient ── provider.generate
  └─ ConversationStore / WorkspaceHistory
```

Facts from the code that shape the migration:

- **`Agent.run` (`agent.ts:236`) is the whole loop**, shared by the parent and
  the children. Its per-task state is about 20 local variables (`previous`,
  `settled`, `unchanged`, `failures`, `seen`, `ladder`, `paused`,
  `notesRefused`, `refusedLast`, `checked`, `noted`, `offeredEnd`, …) plus
  `ToolExecutionContext` (`budget`, `depth`, `userTask`, `turn`,
  `readRanges`, `baselines`).
- **The read ledger is shared by tools and the agent.** The file tools read and
  write `readRanges` and `baselines`. The agent also adds reads (`rangeFix`,
  `suggestFix`), prunes them at compaction, clears them after a Writer, and
  reads baselines for the finishing checks. Only `delegate` uses `budget`,
  `depth` and `userTask`.
- **The sidecar already returns `reused_tokens` and `prefilled_tokens` on
  every `generate`.** Its stderr (`reused=… prefilled=…`) already goes into
  each eval's `model.log`.
- **Tool schemas are saved in each conversation's header.** `selectTools`
  refuses to resume if the code's schemas are not byte-identical, and the same
  bytes are rendered into the system prompt.
- **Children:**
  - Reader tools: `search`, `read_file`.
  - Writer tools: those plus `create_file`, `edit_file`, `delete_file`.
  - No child runs commands.
  - The report is free text checked by `parseReport` (≤4 KiB, fence unwrapped).
- **Harness stdout is an eval contract.** Tools print to stdout, `/attach`
  streams to stdout, and suites match the transcript (`tick [1-9]`,
  `Attached to p1`, `Compacted context`, tool names).

## 2. Target design

```
main.ts ── owner() per conversation
  ├─ SidecarChatModel (BaseChatModel) ── SidecarProvider ── C++ sidecar
  ├─ tools in-process, as today (ToolDefinition), exposed to createAgent as
  │     LangChain tool descriptors: read_file, search, edit_file, create_file,
  │     delete_file, exec, process, update_notes, delegate
  ├─ createHarnessAgent(profile)  = createAgent + harness middleware
  │     profile: parent | reader | writer
  └─ ConversationStore / WorkspaceHistory (unchanged)
```

### 2.1 Model: `SidecarChatModel`

- **Interface.** Extends `BaseChatModel`; `bindTools` via `withConfig`.
- **Rendering and parsing.** Renders with `renderQwen` and parses with
  `parseQwen`; the grammar comes from `qwenGrammar`. Nothing from LangChain's
  own tool-call parsing is used.
- **Call options.** `maxTokens`, `temperature`, `seed`, `sequence`.
- **Arguments.** Tool calls become `AIMessage.tool_calls`. The raw `arguments`
  string rides along in `additional_kwargs`, so past calls re-render byte for
  byte, and non-object arguments still get "Tool arguments must be a JSON
  object."
- **Result metadata.** `conclusion`, `error`, usage, and `reused` /
  `prefilled` tokens go in the response metadata. Reused and prefilled counts
  are printed per call.
- **Retries and structured output.** `maxRetries: 0`, so a
  `ContextOverflowError` is never retried. The model profile declares
  structured output, for the children's reports.
- **Outside the chat-model interface.** `prepare` (background preparation) and
  `release` stay direct `SidecarProvider` calls.
- **Message conversion.** Harness `Message` ↔ LangChain messages at the
  boundary. A tool message without a call ID (a rejected reply) keeps a
  sentinel ID that is dropped on the way back, so `history.jsonl` is
  unchanged.

### 2.2 Tools

- The tools stay as they are (`ts/src/tools/*`, `notes.ts`, `subagents.ts`),
  with today's `ToolExecutionContext`, so the read records need no new
  plumbing.
- `createAgent` gets a LangChain tool descriptor per tool (name, description,
  today's JSON schema). The harness runs the tool itself inside its tool
  middleware, so LangChain's own argument validation and error text never
  apply; the model sees today's messages.
- `read_file` and `search` are marked read-only. The Reader gets only
  read-only tools; the Writer adds `create_file`, `edit_file`, `delete_file`
  (D2). Enforced in `subagents.ts`.

### 2.3 One agent: `createHarnessAgent(profile)`

`createAgent` already builds a LangGraph graph (model node, tools node,
middleware nodes), so the parent and both children use one factory. Each piece
of `Agent.run` moves to the hook that runs at the same point. Middleware is
listed in this order (`before*` hooks run first to last, `after*` hooks last
to first, `wrap*` hooks nest):

| Middleware | Hook | Takes over from `Agent.run` |
| --- | --- | --- |
| `taskSetup` | `beforeAgent` | Grounding read of a file the request names; per-task state reset (budget, ledger, counters); system prompt kept as the first stored message, as today, not via `systemPrompt`. |
| `turnStart` | `beforeModel` | Model-call budget check; pending ladder / offer-to-answer notes appended; compaction when the estimate passes the trigger; a recorded stop ends the run (`jumpTo: "end"`). |
| `promptView` | `wrapModelCall` | Compacted view plus notes block; tool list without `delegate` once delegations are spent; output-token room; on `ContextOverflowError`, compact once and retry; resampling up to twice when every call in a reply repeats (with a note that is not kept). |
| `replyHandling` | `afterModel` | Conclusion handling: written-out call to a withdrawn tool, code-block note once, finishing checks once, rejected replies up to two in a row, `length`. Each re-ask is a note plus `jumpTo: "model"`. Records the exact token count. |
| `toolGuard` | `wrapToolCall` | Tool budget, unknown / paused / closed tools, repeat refusal with its next step, unknown arguments, `argumentProblem`. Refused calls return a tool message without calling the handler. Otherwise it runs the call, then: `suggestFix` / `rangeFix`, the settled / seen / failure records, the stuck ladder, the offer to answer, the stop rules. Tool-message text is formatted exactly as today. |
| `humanInTheLoopMiddleware` (built-in) | per-call mode | Approval before gated calls (D4); off with `--no-approve` or `HARNESS_APPROVE=off`. |

Why this order works:

- **Refused calls never reach you.** `toolGuard` wraps the approval
  middleware, so a call the guard refuses never pauses for approval.
- **Resuming is safe.** On resume, middleware listed before the approval
  middleware runs again up to the pause, so `toolGuard` must have no side
  effects before it calls its handler. It decides purely from state and
  returns its state changes as a `Command` after the handler returns, so
  re-running it changes nothing.
- **Edited calls are checked.** An edited call goes through the guard's
  checks like any other.

Other details:

- **State.** Per-task state (budget, ledger, counters) is middleware state,
  stored as plain records so the checkpointer can serialize it. `RunBudget`
  lives there.
- **Stops.** A limit stop sets `stopped` in state and ends the run. `main.ts`
  prints the same `Task stopped:` line and saves the checkpoint. Provider
  failures still throw and stop the runner, as today.
- **Memory.** After each run (or stop, or approval pause), the new messages
  are converted and added to `ConversationMemory`. `ConversationStore`
  checkpoints from there, as today.
- **Approval pauses.** With approval on, `MemorySaver` runs with one thread
  per task, deleted when the task ends. With approval off, no checkpointer.
- **`recursionLimit`** is set explicitly (45 model calls × several nodes each).

**Children** use the same factory with profile `reader` or `writer`:

- No compaction, notes block, finishing checks or code-block note.
- The stop rules end the child at once (no ladder).
- 6 + 2 per named file (≤12) model calls, 2 kept for the parent, 20 tool
  calls, 1,024 output tokens, cache sequence 1.
- `responseFormat: providerStrategy(Report)`, where `Report` is a zod schema
  with today's limits. The reply is fence-unwrapped as `parseReport` does
  today; a spike in Phase 3 confirms this needs no change to the child prompt.
  If it would, I stop and report.
- **Budget sharing.** `delegate` reads the parent's budget from its runtime
  state, passes it into the child's input, and returns the child's remaining
  budget with its result as a `Command` update.
- **Writer completion check.** The "completed but nothing written" check stays:
  told once, then marked `failed`.

### 2.4 What gets deleted

- **`Agent` class and `ModelClient`.** Their logic moves into the middleware
  above; the helper functions (`nextStep`, `latestFailure`, `stillMissing`,
  `finishingProblems`, `quotedLines`, `rangeFix`, `suggestFix`,
  `leftProblems`, `compact`, `estimate`) move as they are.
- **Old-format conversations:**
  - v1 headers
  - `run_command` and `start_process` / `send_input` (`processes.ts`); the
    shared helpers in `runCommand.ts` that `exec` uses stay
  - the `search` variant without saved outputs
  - `LEGACY_SYSTEM_PROMPT`
  - rewind-by-branching for v1
  - the variant juggling in `owner()` / `selectTools`

  A conversation whose saved tools are not the current set gets a clear
  refusal. `ConversationStore` itself is not changed.
- **Subagent plumbing.** The child provider wrapper, `parseReport`'s field
  checks (now zod) and the hand-built child `Agent`.

### 2.5 What is deliberately not simplified now

The guardrails (repeats, resampling, ladder, repair search, finishing checks),
Qwen rendering and parsing, prefix-cache handling, compaction and
`ConversationStore` stay as they are. They exist because a 7B model on a 16K
context needs them; no framework supplies them. Pruning any of them mixed into
the migration would make a regression impossible to attribute. After the
migration matches the baseline, each can be switched off and measured on its
own, cheaply, with the testing below.

## 3. Testing

The migration should not change behavior. With fixed seeds that is exact: if
every request to the sidecar is byte-identical, every reply is identical, and
so is every outcome. So testing checks equivalence first and pass rates second.

### 3.1 Replay, every phase (minutes, no GPU)

- **Record.** `evals/migration/sidecar-recorder.mjs` is set as
  `SIDECAR_EXECUTABLE`. It starts the real sidecar and writes every request and
  reply to `sidecar-trace.jsonl` next to that run's `model.log`. The harness
  code and the driver do not change.
- **Replay.** `evals/migration/sidecar-replay.mjs` stands in for the sidecar. It
  checks each incoming request against the recording and answers with the
  recorded reply. The first mismatch is written out with the call number and a
  byte diff, and the run fails.
- **Normalised before comparing:** the conversation id and workspace path,
  today's date, timestamps and random ids in `.harness/outputs` file names,
  and durations in `npm test` output. Suites whose prompts depend on program
  timing (`13`, `34`) may not replay cleanly; those are checked live.
- **What it shows.** Identical requests also mean identical prefix reuse, call
  for call.

### 3.2 Live pass rates (updated 2026-12-10)

The evals now run on Vitest with 20 coding suites (`evals/suites.txt`, see
`evals/README.md`); the rest are archived. The before/after comparison runs
the frozen baseline code (`CODE_DIR=evals/migration/baseline-code`) and the
final code through the same Vitest tests, 20 suites × seeds 1–3 each, about
3.5 h per side.

- The earlier recorded baseline stays the replay corpus, but only `06`, `10`
  and `11` still replay: `12` is archived, `16` was rewritten, and `13`
  depends on timing.
- **Held-out suites** `45`, `46`, `48`, `49`, `52`: measured and reported;
  their transcripts are never read to look for fixes.
- **Outputs:** each side writes to its own folder under `evals/migration/`
  (`EVAL_OUT`). `evals/results/` is left alone.

### 3.3 Stop rules

- **Replay:** any unexpected mismatch → stop and report.
- **Live:** total passes drop, or any suite passes fewer runs than at the
  baseline → stop and report (D7). No prompt tuning to recover.

## 4. Risks

- **Prefix reuse.** It breaks silently if rendering changes; the run still
  passes, just slower, with a different prompt. Covered by replay (identical
  bytes), plus a render round-trip test over every saved `history.jsonl`:
  `renderQwen(original) === renderQwen(roundTrip)`.
- **Tool-call parsing.** `parseQwen` and the grammar stay the only parser.
  Invalid arguments are kept as calls (see 2.1). `toolGuard` answers unknown
  tools and bad arguments before `createAgent`'s tool node can use its own
  wording.
- **Tool calls run in parallel.** `createAgent`'s tool node may run several
  calls at once; today they run in order. The grammar allows one call per
  reply, but the fallback parser can find more. Phase 3 checks this; if
  needed, `toolGuard` runs a reply's calls in order.
- **Retries.** Model retries 0, so a context overflow is never retried.
- **Tracing.** No LangSmith tracing; prompts stay on the machine.
- **Structured output on a custom model.** Covered by the Phase 3 spike.

## 5. Phases

Every phase ends with: typecheck, replay of all recorded runs, a
`notes/decisions.md` entry, and a stop if a rule in 3.3 fires.

0. **Baseline.**
   - Freeze `ts/` to `evals/migration/baseline-code/`.
   - Build the recorder and replayer.
   - Run the core set live with recording: `rates.json`, traces, and
     `reuse.json` (per-call reused/prefilled tokens).
   - Check that the replayer reproduces every recorded run before anything
     else changes.
1. **Drop old-format conversations** (2.4). Replay.
2. **`SidecarChatModel`.** The old loop calls the model through it.
   Round-trip render test. Replay.
3. **One agent.**
   - Children first: Reader/Writer on `createAgent` with the shared
     middleware. Replay.
   - Then the parent. Replay, then the **live checkpoint**.
   - Delete `ModelClient` and the old loop once this matches the baseline.
4. **Approval.**
   - `humanInTheLoopMiddleware` per D4; the CLI asks approve / edit (JSON) /
     reject with a reason; `--no-approve` / `HARNESS_APPROVE=off`.
   - Replay with approval off, then the **live checkpoint**, then a short
     manual check with approval on.
5. **Wrap-up.**
   - Update README.md and ARCHITECTURE.md.
   - Report: what changed, what did not port cleanly, before/after pass rates
     and prefix-reuse numbers.

## 6. Decisions

| # | Decision | Status |
| --- | --- | --- |
| D1 | `MCPAdapter` for MCP | Moot: MCP dropped (2026-12-05) |
| D2 | **Writer tools stay as today** (search, read, create, edit, delete), not the run tools first requested. Run tools in a child would change prompts and the saved `delegate` description; the parent's finishing checks already run `npm test`. | Decided (you, 2026-12-05) |
| D3 | Per-call context over MCP `_meta` | Moot: MCP dropped |
| D4 | **What pauses for approval:** `edit_file`, `create_file`, `delete_file`, `exec`, `process` with `send_input` or `stop`, and `delegate` with profile `writer` (once per delegation, covering that child's edits, because an approval pause inside a child would restart the parent's whole delegation). Reader delegations and reads are not gated. | Decided (you, 2026-12-05) |
| D5 | `/ps`, `/attach`, `/stop` over MCP | Moot: MCP dropped |
| D6 | Testing per section 3, replacing 45 suites × 3 seeds per phase | Decided (you) |
| D7 | Stop if total passes drop or any suite passes fewer runs than at the baseline | Decided (you, 2026-12-05) |
| D8 | Baseline runs from a frozen copy of `ts/`; each phase writes to its own folder | Decided (me) |
| D10 | `createAgent` + middleware for parent and children, instead of a hand-built `StateGraph` | Decided (you) |
| D11 | Drop old-format conversations | Decided (you) |

## 7. Versions to pin (npm, checked 2026-12-05)

| Package | Version |
| --- | --- |
| `langchain` | 1.6.10 (per-call approval needs ≥1.5.18) |
| `@langchain/core` | 1.5.2 |
| `@langchain/langgraph` | 1.7.7 |
| `zod` | 4.6.7 |

Exact versions (no `^`) in `ts/src/dependencies/package.json`. Peer ranges
check out: langchain needs core ≥1.5.2.

Sources: docs.langchain.com/oss/javascript (MCP, MCP tools, MCP connections,
mcp-adapters 2.0 migration, structured output, custom middleware,
human-in-the-loop, interrupts); mcp-adapters source (`hooks.ts`, `tools.ts`);
MCP TypeScript SDK docs (`docs/servers/tools.md`, `docs/protocol-versions.md`).
