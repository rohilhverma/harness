# Tool decisions and lessons

Updated: 2026-10-03.

This records the problems, choices, and trade-offs behind the four tools. The code walkthrough is in [tools.md](tools.md). Open items at the end are not implemented decisions.

## 1. Read the full file, then return a bounded page

**Problem:** Reading incrementally, byte by byte or in streamed chunks, requires additional handling for byte offsets, UTF-8 characters split across chunks, and line boundaries.

**Decision:** Use the simpler approach: read the entire file as UTF-8, split it into lines, select the requested range, and remove whole lines from the returned page until it fits within 4 KiB. Return at most 100 lines and provide next_line for continuation.

**Reason and trade-off:** This keeps line numbering and pagination consistent and avoids returning a character cut in the middle of its UTF-8 encoding. The response cap includes the displayed line numbers. It bounds what reaches the model, not how much data is read into memory. Very large files still require a full read, and a single line exceeding the response cap produces an error.

## 2. Replace line ranges instead of requiring exact old-text copies

**Problem:** The old editor required the model to supply oldText matching the file exactly. In the poodle-to-husky task, the model inserted an extra blank line into oldText, causing repeated "oldText was not found" errors even though it had identified the correct file.

**Decision:** Address edits with path, start_line, end_line, and newText. Line numbers are 1-based and inclusive. Replace the selected whole lines while preserving the surrounding content.

**Reason and trade-off:** The model generates the replacement without reproducing the old passage character for character. One call can replace several contiguous lines; this does not require a separate call for every line. When appropriate, the tool supplies a missing trailing newline using the original range's newline style. The model must still choose the correct range, and line numbers become unreliable when the file changes.

## 3. Enforce read-before-edit in the harness

**Problem:** Prompt instructions alone did not ensure the model read the file before editing. Line-based edits also need protection against stale file contents and unread target lines.

**Decision:** read_file records the returned line ranges, their model turns, and a SHA-256 fingerprint of the full file. edit_file requires coverage of every target line from an earlier turn and checks that the file fingerprint still matches. It consumes the read record when checking an edit attempt.

**Reason and trade-off:** These checks enforce a concrete prerequisite for editing. Search excerpts do not count as a read, and reading and editing in the same model turn does not satisfy the guard. The extra bookkeeping also means a failed edit may require another read.

A run_command attempt clears all read records because a project command could modify files. This also happens for read-only commands and rejected requests. In the smoke test, restoration was initially rejected after tsc; the agent reread the file, retried the edit, and verified successful restoration.

## 4. Keep search literal and make suggestions explicit

**Problem:** Literal text search can miss spelling errors and word variants. An empty search does not necessarily mean no relevant article exists.

**Decision:** Use case-insensitive literal ripgrep searches with nearby context. A complete empty search for an eligible ASCII identifier can trigger a bounded pass for words within one insertion, deletion, replacement, or adjacent-character swap. Return those as suggestions.

**Reason and trade-off:** Literal matches remain predictable, and suggestions give the model another term and location to inspect. This is not semantic search or stemming: variants such as husky and huskies may still require separate queries. The model must assess suggestions and respect limited results before drawing conclusions.

## 5. Run controlled local commands and defer isolation to a container

**Problem:** The agent needs builds, tests, linters, and inspection commands, but unrestricted command execution can change files, install packages, access the network, or modify the environment.

**Decision:** Use an allowlist of commands, subcommands, and development-script names. Pass executable and arguments directly to spawn with shell disabled. Validate the working directory and explicit path candidates, including resolved symlinks. Bound execution to 60 seconds and capture at most 8 KiB each of stdout and stderr.

**Reason and trade-off:** This rejects obvious unsafe requests and avoids shell interpretation at the runner boundary. It also limits waiting and captured output. Allowed programs and npm scripts remain trusted code: they can write files or perform other actions with host process permissions. A workspace cwd is not filesystem confinement.

Keep local process handling in runProcess so a future container implementation can replace it. Native macOS sandboxing, a full security sandbox, and an approval UI are outside the current implementation.

## 6. Log tool arguments and verify outcomes

**Problem:** Result-only logs showed that an edit failed but hid the oldText responsible for the mismatch. A model's final response or Conclusion: success also cannot establish that a requested action happened.

**Decision:** Log the turn, tool name, raw argument JSON, and returned result. Read files after edits to verify the actual contents. Evaluate command completion using its structured status and exit code.

**Reason and trade-off:** Raw JSON exposes whitespace differences through escaped newlines. A successful TypeScript check can legitimately return empty stdout and stderr with exit code 0. Logs make diagnosis easier, but large arguments and results make terminal output longer.

The four-tool smoke test demonstrated search, reading, a temporary heading edit, a real TypeScript check, recovery from a read-before-edit rejection, and verified restoration. It did not test command timeout or output-cap behavior.

## Open items to revisit

- **New-file creation:** edit_file currently requires an existing file. run_command can create build outputs indirectly, but no dedicated tool accepts a new path and generated content.
- **Test instructions:** Keep smoke tests aligned with the current line-range editor and require a fresh read after run_command. The earlier smoke-test prompt still referred to oldText.
- **Turn-limit message:** The loop currently allows 20 model calls, but its exhaustion error still says six. The message and configured limit need to agree.

## 2026-10-05: Visual explanations must make the flow easier to follow

The first save/resume page was too dense, and generating a file did not ensure
the user could read it beside the chat. The retry uses one concrete conversation
and one changing diagram, with code details optional. Verify the visible page
and its step controls before presenting it.

The user requested GPT-6.1 Sol LIGHT for the visual subagent. This retry used
`gpt-6.1-sol` with `low` reasoning, the available setting. The corresponding
AGENTS.md instruction was explicitly approved and applied on 2026-10-05.

## 2026-10-05 — Project memory and interview review

**Decision:** Continue recording factual project decisions and lessons here under
the existing automatic-update authorization. Route interview candidates to the
dedicated review chat; save interview wording in notes/STORIES.md only after
direct user approval of the exact document change.

**Rationale:** Project memory should remain current while interview narratives
are reviewed separately. Hypothetical interview incidents must not become
assertions about observed project history.

**Status:** The user approved the workflow, AGENTS.md was updated, and
notes/STORIES.md was created with the two accepted stories and remaining topics.
The stale-line incident is labeled hypothetical; its protection is implemented.

## 2026-10-05 — Local provider cleanup scope

**Context and decision:** The user requested removal of OpenRouter/third-party
and Ollama integration, and explicitly confirmed keeping both llama-server and
the C++ sidecar. Preserve the local-provider comparison baseline.

**Rationale:** The former ts/src/providers/thirdparty.ts also served llama-server.
Preserve that adapter in ts/src/providers/llama.ts; the OpenAI SDK remains
necessary for its compatible API.

**Status:** The user approved the exact diff, which was applied without changes.
OpenRouter/OpenCode selection, configurable keys/headers, Ollama's provider,
dependency, compiler mapping, and lock entries were removed. Typecheck and
in-memory main bundling passed. Provider checks confirmed cached llama connections,
fresh sidecars, rejection of removed providers, and matching dependency files.
These checks did not run live inference. The first in-memory checker passed an
undefined filename to Node's loader and aborted; supplying an explicit filename
corrected the checker, and the rerun passed without changing harness code.

## 2026-10-05 — Redundant command-symbol rejection

**Observation:** run_command rejected a literal semicolon search in c/src/main.cpp
even though runProcess starts commands with shell disabled. This was deliberately
reproduced during review, rather than observed in a live model task.

**Decision:** The user approved removing the shell-symbol filter, flattening the
llama-provider cache to one map, and deleting the unused Agent.systemPrompt,
contextWindow, ToolConfiguration, and ReadFileArgs declarations. The guide's stale
contextWindow sentence was removed too. The exact approved diff was applied:
42 net lines removed, with no new helper, dependency, or abstraction.

**Rationale and validation:** A no-shell process already treats symbols as literal
arguments; the extra filter blocked valid searches. Typecheck, in-memory main
bundling, and whitespace checks passed after implementation. Actual-source checks
confirmed the semicolon search succeeds, llama connections remain cached by
address, sidecars remain fresh per conversation, and removed providers, Git
workspace overrides, and paths outside the workspace remain rejected. No live
inference was run and no saved regression suite was recreated.

**Interview review:** The user authorized reopening the existing review chat,
and the candidate was sent there. The implementation/validation status was sent
as a follow-up; this records a deliberate reproduction, not a live-model incident.

## 2026-10-05 — Clarify provider, process, and engine routing

**Assistant correction:** `llama` and `sidecar` are alternative provider routes.
In current code, `MODEL_PROVIDER` defaults to `llama`, which uses HTTP through
OpenAIServer to a llama-server process. `sidecar` starts harness-sidecar, whose
C++ code calls llama.cpp. The assistant's earlier explanation did not clearly
distinguish the selected route from the inference engine.

**Lesson:** Explain the full route and name the default. Every request in
sidecar mode goes through the sidecar; the current default does not select it.

**Resolved on 2026-10-05:** The user chose to remove llama-server configuration
and route all model generation through the sidecar. The proposal directly creates
SidecarProvider in main and passes it to Agent; the HTTP adapter, registry,
launcher, SDK dependency, and unused request model identifier would be removed.
The in-memory proposal passed typecheck and entrypoint bundling. Live inference
was not run at proposal time; implementation still required approval of the exact diff.
An architecture candidate was sent to the authorized interview review chat,
with the implementation and validation limits stated explicitly.

**Implementation status (2026-10-05):** The user approved the exact removal and
cleanup. All 17 file changes were applied exactly as proposed after confirming
the affected files had not changed. Actual-source TypeScript typecheck,
in-memory entrypoint bundling, dependency consistency, and whitespace checks
passed. Source search confirmed the removed provider selection, HTTP address,
registry, and OpenAIServer no longer appear in runtime TypeScript. No live
inference was run for this cleanup. The direct ownership reduced configuration
and removed a registry without adding an abstraction; no extra complexity was
identified in retrospect.

**Follow-up correction (2026-10-05):** The `MODEL_PROVIDER=llama` description
above records the pre-cleanup state only. Current `ts/main.ts` directly creates
`SidecarProvider`; all application model generations use the sidecar process,
which calls the llama.cpp library. There is no current HTTP/llama-server route.
Treat reports that say otherwise as stale and verify against the checked-out
source. The earlier two-provider validation is historical evidence, not the
current runtime architecture.

## 2026-10-05 — Design skills for implementation walkthroughs

**Context and decision:** Before continuing Part 3 save/resume design, the user
requested frontend skills because the implementation graphs need clearer visual
design. Installed frontend-design from anthropics/skills, web-design-guidelines
from vercel-labs/agent-skills, and visual-explainer from nicobailon/visual-explainer
in /Users/rohilverma/.codex/skills.

**Rationale:** Use frontend-design for typography and layout, visual-explainer
for diagrams and interactive flows, and web-design-guidelines for usability
review. Continue following the project's one-step walkthrough, Back/Next,
optional code, concrete source references, and verified inline delivery rules.
Project requirements and the existing visualization delivery contract take
precedence over a skill's default styling or standalone-page format.

**Validation and status:** Installed reviewed revisions 683bc88e56f3e09ba94f7055977f3d3aa499f202
(frontend-design), 063bee94c3f4df8453406c830b0a7df0f2860278 (web-design-guidelines),
and 5846f5aef34a23c8fea389d2f23ce56224cbf840 (visual-explainer). Installed SKILL.md
contents match the inspected upstream versions; the diagram references and page
template are present. Installation success does not establish improved visual
quality; evaluate that in the next rendered walkthrough. Part 3 implementation
remains unapproved.

## 2026-10-05 — Part 3 save/resume explanation

**Direction and current state:** The user asked to move to Part 3 persistence.
Current code retains ConversationMemory in TypeScript and context/evaluated
tokens in C++ only while running; the protocol still has just ping and generate.
The pinned llama.cpp provides native state_save_file/state_load_file functions.
Inspection confirmed the native file stores the supplied token IDs alongside
context state, so a separate duplicate token list is unnecessary.

**Proposed design, not approved implementation:** At an idle task boundary,
write and sync a uniquely named native state binary, then atomically publish a
versioned conversation JSON manifest referring to that binary and its checksum.
Preserve messages and tool-call/result IDs. Validate model/runtime/context and
saved-pair compatibility before loading; attach message history only after native
load succeeds. Clear native state and evaluated tokens after a partial load failure.
The next generation still uses the existing full-prompt prefix comparison and
fresh sampler. Tool history is restored without replaying tool actions; workspace
rollback and mid-generation continuation are outside this proposal. Exact code,
manifest fields, and runner commands still need an approved diff.

**Presentation and verification:** The walkthrough was delegated to gpt-6.1-sol
with low reasoning and reviewed against the frontend and web-design skills.
Actual side-panel inspection exposed a preview viewport wider than the visible
pane; a compact maximum diagram width corrected the cropped C++ owner. Captions
precede the drawing, essential labels use foreground text, and proposed files
are labeled explicitly. Back/Next, Show code, keyboard navigation, updated step
descriptions, and narrow diagram bounds were checked in the browser. No native
persistence implementation or save/restore correctness test was run.

## 2026-10-05 — Gate interview candidates on advanced work

**Correction:** The interview-routing rule was broad enough to produce a
candidate from the unimplemented save/resume proposal. That proposal was marked
hypothetical and had no approved implementation.

**Decision:** Draft candidates only after a project decision has been adopted
and acted on, or a code change has user approval. Keep implementation and
validation claims pending until those outcomes exist. AGENTS.md wording awaits
approval of the exact proposed change.

## 2026-10-05 — Clarify snapshot publication and future history

**Clarification of the pending Part 3 proposal:** ConversationMemory appends
messages in RAM; the proposed disk save serializes the complete message list,
rather than introducing an append-only event log. Publishing means atomically
replacing the conversation manifest after its new native binary is durable.
Until replacement, the old manifest still selects the previous saved pair;
"current" here means the saved resume point, not the latest live conversation.
A failed native load clears the live inference cache and evaluated-token list
and reports failure; it does not erase the saved files or unload model weights.

**Open scope:** A session is one continuing conversation, a snapshot captures
one point, and a checkpoint is a snapshot retained as a return point. Message
prefixes can underpin future rewind and independent forks, but retention policy,
branch metadata, session layout, and workspace restoration remain undecided.
The latest-resume proposal does not itself implement a checkpoint timeline.
No runtime code was changed and no persistence validation was run.

## 2026-10-06 — Completed-task checkpoints and append-log direction

**User decision:** Retain a checkpoint after a user task has completed its
model/tool loop successfully. A single llama.cpp generation finishing is not
the checkpoint boundary. In current code, Agent.run can return success, length,
or error; the proposed save gate uses success with all requested tool results
settled. This records the harness's completion outcome, not independent proof
that a coding task achieved its intended result.

**Revised recommendation, implementation pending:** The user favors append-only
conversation history. Recommend one history.jsonl per conversation containing
initial version/configuration metadata, Message records, and checkpoint commit
records selecting a message prefix and uniquely named native state binary.
Append new messages at completed-task save boundaries; write and sync the binary
before appending and syncing its checkpoint record. Ignore an uncommitted crash
tail and remove that tail before the next append. Record/schema details, transcript
integrity checks, disk retention limits, and exact implementation remain open.
This supersedes the earlier latest-only full-JSON manifest recommendation.

**Assistant correction:** Requiring native load success before restoring valid
messages ties conversation recovery too tightly to a replaceable inference cache.
Recommend retaining the same verified conversation checkpoint if native loading
fails, clearing partly loaded cache/token bookkeeping, and letting the next normal
generation prefill from the saved messages. Do not delete the checkpoint or
silently step back because its binary is corrupt or incompatible. Earlier-history
fallback concerns invalid conversation data, not merely cache failure. Recomputing
the prompt does not rerun saved tool actions or regenerate saved assistant replies.

**Status:** Design discussion and visual explanation only; no runtime code or
native persistence tests. Fork/rewind can later select a transcript prefix and
restore or rebuild inference state; branch layout and workspace restoration are
still separate designs.

**Walkthrough check:** The revised checkpoint-log explanation was created by
gpt-6.1-sol with low reasoning. Its first view, Back/Next, optional code, keyboard
navigation, final-step disabling, and all diagram labels at 320px were checked
in the app browser. No browser console errors were reported. These are checks
of the explanation, not evidence that native save/load or log recovery works.

## 2026-10-06 — Astra review of checkpoint proposal

**Read-only review:** At the user's request, gpt-6-astra independently inspected
the proposal and relevant TypeScript/C++ sources. It found the log-authoritative,
optional-native-cache direction coherent. No persistence code or tests were run.

**Pending design details:** Bind a stable conversation/checkpoint identity and
exact message prefix to a transcript/configuration digest, independently of the
binary checksum. Cache compatibility needs the actual GGUF content fingerprint,
pinned runtime/state version, and effective context settings; native architecture
checks alone do not identify model weights. Define single-writer operation,
validated commit/tail handling and new-directory durability. Permit a transcript-only
checkpoint if cache saving fails, and report transcript commit failure explicitly.
These are review recommendations, not approval of a schema or implementation.

**Completion correction and continuity:** Earlier explanations called success
"model-declared." SidecarProvider actually derives success from an EOG response
without parsed tool calls, and Agent accepts that finished response; there is no
semantic task-success verifier. A later successful save must preserve all messages
since the previous committed prefix, including intervening length/error attempts
and tool failures. A crash before that save can lose those messages while tool
changes remain. A printed answer and a durably saved checkpoint are distinct outcomes.

**Native state findings:** Save the actual evaluated-token vector, which need not
equal the full rendered transcript. Keep the existing prefix comparison after load.
Source inspection supports clearing memory plus evaluated tokens after partial load
for the pinned Qwen/KV path; intentionally truncated-load recovery still needs testing.
Full native files duplicate cached prefixes; binary size/save latency have not been
measured, and keeping every transcript checkpoint need not mean keeping every binary.

**Fork/rewind scope:** Stable checkpoint IDs and immutable committed prefixes are
needed now. Branch layout, parent-history copying/references, arbitrary-message rewind,
cache pruning automation and workspace restoration can wait. Appending divergent
continuation after an older checkpoint must not masquerade as a continuation of the
newest linear history. No implementation approval was inferred from this review.

## 2026-10-06 — User acceptance and remaining checkpoint questions

**Accepted design requirements:** Check actual model-content identity, llama.cpp
version/state compatibility and effective context settings before native reuse;
restore messages and rebuild on mismatch. Keep conversation checkpoints usable
when cache saving or loading fails. Distinguish a finished Agent response from a
durably saved checkpoint, without claiming semantic task verification. These
design agreements do not authorize runtime edits or finalize the record schema.

**Open discussion:** The user requested explanations of committed messages and
transcript checksums, preservation of failed attempts, and eventual binary retention.
Committed messages mean the ordered history selected by a completed checkpoint
record. Checksums concern stored-history integrity, separately from compatibility
with newly chosen model settings. The continuity rationale for failed attempts is
to restore the same history used live: current Agent retains them, and later prompts
can depend on them. Deliberately forgetting attempts would need an explicit policy
for both live and saved history; no such policy is settled. Old native binaries can
be removed while preserving checkpoint message prefixes, at the cost of recomputing
those caches. No checksum scope, history-dropping rule or binary-pruning policy has
been accepted or implemented.

## 2026-10-06 — Saved-message terminology and checkpoint storage estimate

**User decision:** Preserve failed-attempt messages as part of the live history
saved at the next successful checkpoint. Binary deletion/cleanup is outside the
current scope; the earlier retention example was not a requested pruning policy.

**Explanation correction:** Use "saved messages" in user discussion instead of
"committed messages." These are the existing Message records selected by a saved
checkpoint, not an additional message type. Checksum verification means calculating
a fingerprint from saved bytes and comparing it with the recorded fingerprint;
it does not run inference. Transcript-checksum scope remains a pending proposal.
No checkpoint/log implementation has been made in this discussion.

**Calculated estimate, not measured file size:** The documented Qwen3-4B-Instruct-2507
model's official configuration has 36 layers, 8 KV heads and head dimension 128
(https://huggingface.co/Qwen/Qwen3-4B-Instruct-2507/blob/main/config.json).
Current Inference uses default F16 K/V storage and n_ctx=16384. The pinned KV state
writer saves occupied cells rather than the full allocated empty capacity. Its
dominant payload estimate is 2 * 36 * 8 * 128 * 2 = 147456 bytes (144 KiB) per
cached token: 1000 tokens ≈140.625 MiB, 4000 ≈562.5 MiB, 8000 ≈1.099 GiB,
and 16384 ≈2.25 GiB, plus token IDs/metadata. Model weights are not copied into
each binary; Q4_K_M weight quantization does not change the default F16 cache.
The transcript log appends new text/records once and adds small checkpoint records;
its size depends on actual message/tool-output bytes. Full native snapshots repeat
prior cache data, so sizes add across checkpoints.

**Evidence limit:** No configured LLAMA_MODEL_PATH or saved native checkpoint was
available for measurement. Estimates combine official model metadata and current
source; verify against the actual GGUF and written file after approved implementation.

## 2026-10-06 — Research into cache size and configuration

**Verified source support:** The pinned llama.cpp revision supports independent
K/V cache datatypes through context parameters. Our constructor currently keeps
F16 defaults. Quantized V requires Flash Attention; source contains Metal support,
but this model/device combination has not been exercised. Native state saves the
cache's tensor representation and rejects incompatible datatypes on load.

**Calculated trade-off:** For the documented Qwen configuration and 4000 occupied
tokens, estimated KV payloads are F16/F16 562.5 MiB, Q8_0/Q8_0 298.828 MiB, and
Q4_0/Q4_0 158.203 MiB. These include quantization-block scales but exclude small
state metadata; they are not measured files. Quantization reduces live cache
storage and saved payloads while changing numerical precision. Historical upstream
experiments favor trying Q8 before Q4; they do not establish this model's quality.
Reducing context capacity does not shrink a snapshot with the same occupied cells.

**Pending recommendation:** Evaluate Q8 K/V against F16 with the actual model,
including tool behavior, inference timing and save/restore behavior once available.
Lossless Zstandard compression could reduce disk usage without changing cache
numbers; its ratio and save/load cost need measurement. Existing native saving
writes full occupied snapshots; custom deltas would require base-snapshot tracking
and reconstruction. No runtime change, compression dependency, delta format or
binary-cleanup policy has been approved or implemented.

Sources: pinned llama-context.cpp and llama-kv-cache.cpp; ggml-common.h block
layouts at https://github.com/ggml-org/llama.cpp/tree/7fe450e19305b828c199d602c23a8337aaa1f03b;
historical quality experiments https://github.com/ggml-org/llama.cpp/pull/7412;
lossless codec https://github.com/facebook/zstd.

## 2026-10-06 — Proportional checksum explanation and learning prerequisite

**Explanation correction:** The earlier false-to-true tool-result example was
illustrative, not evidence of a likely local failure. No corruption probability
has been measured for this setup. A transcript fingerprint detects changes after
recording; it cannot detect incorrect messages that were already wrong when hashed.
Keep checksum scope open and distinguish this small integrity check from interrupted
write handling, correct checkpoint/cache pairing and model compatibility.

**Current discussion:** The user requested foundational resources before choosing
cache quantization. Q8 remains a proposed experiment, not a settled setting.
Use the official Hugging Face quantization concept guide, cache explanation and
KV-cache quantization article for concepts; their Transformers examples are not
instructions to replace or modify the C++ sidecar.

## 2026-10-06 — Cache choice is a prerequisite for finalizing Part 3

**User direction:** Settle the cache precision/storage choice before finalizing
the Part 3 implementation. The user supports the other design directions discussed;
this is design feedback, not approval of an exact runtime diff or every open schema
detail. Q8 remains a candidate, not an accepted default. Establish the numerical
precision trade-off and relevant model/device evidence before choosing the setting.
Binary deletion/cleanup remains outside scope. No implementation was authorized
or performed by this agreement.

## 2026-10-07 — Token-only checkpoints versus computed cache snapshots

**Learning distinction:** Tokenization maps rendered text to token IDs;
llama_decode evaluates those IDs and populates the context-dependent KV cache.
Saving IDs alone preserves an input sequence, not the costly evaluated state.
On restart, those IDs need evaluation before they can count as a reusable cached
prefix. In the pinned API, llama_token is int32_t: 4000 raw IDs occupy 16000 bytes
(15.625 KiB), separately from messages/metadata and the much larger KV payload.

**Checkpoint meaning:** A completed-task checkpoint includes system/tool definitions,
user messages, saved assistant replies and tool-call/results through that task.
Rebuilding evaluates saved history; it does not regenerate replies or rerun tools.
Current renderQwen formats the whole history and Inference tokenizes that text;
independently tokenized message fragments must not be assumed interchangeable with
the exact full rendered sequence. Message history already permits reconstruction,
so separately persisted token IDs are optional and tied to tokenizer compatibility.

**Open storage idea:** The user explored rebuilding incrementally from saved prompt
pieces. Token IDs would be small but still require model evaluation. Saving computed
KV deltas could avoid repeated on-disk prefixes, but later chunks depend on the exact
earlier context/positions and require a valid base chain. Our proposed native
llama_state_save_file path writes full occupied state plus supplied token IDs;
an incremental KV format is additional work, not an implemented or chosen feature.
No runtime edits or change to the agreed Part 3 scope were authorized.

## 2026-10-07 — Choose cache recomputation for Part 3 persistence

**User decision:** Proceed with saving conversation inputs and rebuilding the
calculated inference cache on resume, rather than making full native cache
snapshots the Part 3 persistence strategy. Saved replies and tool results are
restored as inputs; they are not regenerated or executed again. This supersedes
the original native-snapshot direction for the initial implementation plan.

**Rationale and evidence limits:** The user accepts the restore-time computation
trade-off. With complete history and matching model/settings, recomputation is
not expected to systematically reduce quality; numerical differences can change
future generated output. Restart latency and persistence round-trip quality have
not been measured. Existing Phase 2 prefix checks are historical evidence, not
tests of an implemented restore path.

**Still open:** Persisting numeric token IDs in addition to messages remains
unsettled. The messages-only recommendation would reuse existing prompt rendering,
tokenization and prefill; persisted IDs would skip tokenization but still require
model evaluation and compatible tokenizer/format handling. Live cache precision
is a separate choice; Q8 has not been accepted. The user requested an implementation
outline with an Astra critique, not runtime edits or approval of a file diff.

## 2026-10-07 — Astra corrections to the recomputation implementation outline

**Planning correction:** The initial recovery outline would truncate everything
after the latest valid checkpoint. Astra identified that a damaged complete
checkpoint can be indistinguishable from an interrupted append, so that rule
could silently discard an earlier saved checkpoint. The revised proposal recovers
incomplete terminal writes and valid unpublished message tails, but reports
ambiguous malformed complete records or invalid checkpoint digests. A complete
newline-terminated marker recovered after restart does not prove a prior sync or
user-visible acknowledgment occurred. Exact recovery rules remain subject to the
implementation proposal and approval.

**Source-backed lessons:** Preserve raw length-limited output and malformed tool
arguments retained by the existing Agent; persistence validation must not impose
stricter historical turn/pairing rules. ConversationMemory.messages() copies the
array but shares Message objects, so saved-prefix evidence must be immutable bytes
or a digest/count rather than retained mutable Message references. Reopening must
not generate an unsolicited response: the first new task invokes existing rendering
and prefill. No runtime changes or persistence checks were performed by this review.

## 2026-10-08 — Astra review of separate conversation and token logs

**Verified feasibility issue:** An append-only token log cannot assume that adding
a turn only appends IDs. A read-only in-memory probe of current renderQwen showed
that an ordinary final assistant reply receives an empty think block at a completed
checkpoint; adding the next user message removes that block from the same reply.
Tool-result grouping, argument formatting and generation headers also affect the
full rendered input. This probe checked text rendering, not tokenizer or inference
output. Raw-message tokens, request-prompt IDs, actually evaluated IDs and IDs of
re-rendered checkpoint history are distinct sequences.

**Assistant correction:** Persisted IDs skip tokenization when evaluating that
exact saved sequence, but do not automatically skip tokenization for the next new
task. Current generation tokenizes the entire newly rendered prompt for comparison.
The earlier explanation overstated this optimization. Correct suffix replacement
or stable tokenization partitions would require additional demonstrated logic;
tokenization and restore timings remain unmeasured.

**Review outcome, still a proposal:** Two logs are feasible with exact sequence
definitions and checkpoint pairing. Complete token vectors per checkpoint are
simpler than dependent delta chains; messages should remain recoverable if derived
token data fails. Recompute preserves input information but batching/backend and
sampling can change future output; no restart-quality measurements exist. The user
has not selected a token-log format or approved runtime changes. No live inference,
builds or saved regression suites were run or created for this review.

## 2026-10-08 — Accept messages-only persistence; explore background preparation

**User decision:** Accept the initial Part 3 proposal to save conversation messages
and configuration in one checkpointed history log, recreate IDs through the
existing renderer/tokenizer, and rebuild live inference state. A separate token
log and native computed-state snapshots are not part of this initial proposal.
Design acceptance does not approve runtime file changes.

**New open direction:** The user asked whether tokenization and prefill could run
in the background while a future rewind/fork is being prepared. This is feasible
after the selected history and model/context are ready, without generating replies
or executing tools. The current sidecar exposes only ping/generate and one pending
request; preparation without generation needs its own approved implementation.
An early new task must wait for preparation or follow a separately designed
interruption policy. Newly rendered input can alter the warmed suffix, so exact
prefix comparison remains necessary. No background preparation, rewind/fork,
concurrency behavior or change to initial resume timing has been implemented or
approved by this discussion.

## 2026-10-08 — Lock in background cache preparation after restoration

**User decision:** Begin tokenization and prefill after a conversation checkpoint
has been selected, its saved history loaded, and the target model/context is ready.
Let that preparation overlap the remaining setup and the user's reading time,
rather than always waiting for the next prompt. Preparation must not sample an
assistant reply, append messages, or replay tools. The saved history/configuration
remains authoritative; computed cache stays in memory.

**Trade-offs:** This moves computation earlier without reducing its total cost.
It can reduce the wait perceived on the next task, but consumes compute/memory
sooner and may do unused work if the conversation is abandoned or the selected
history changes. An early prompt still waits for unfinished preparation. The next
fully rendered prompt must compare actual token IDs and replace any changed suffix;
warming is not a promise that the entire historical sequence remains reusable.
Numerical and sampling differences can still change future output. No timing or
restart-quality improvement has been measured.

**Implementation constraints and scope:** Add a preparation operation that evaluates
input without generation; current ping/generate cannot safely substitute for it.
Keep inference serialized within each context. A future fork needs its own context
so preparation cannot alter the parent's state. Automatic cancellation, concurrent
session scheduling and rewind/fork history controls remain separate designs.
The user requested a file-level implementation outline, Astra review, and use of
the two support chats; exact-diff approval still precedes runtime edits. Whether
the first increment includes background ordinary resume or actual rewind/fork
controls is being clarified; no file layout or runtime diff is approved yet.

## 2026-10-08 — Correct message validation in the persistence draft

**Assistant mistake and correction:** The scratch persistence draft checked saved
roles with `String(value.role)`, admitting JSON arrays such as `["user"]`. Astra
and independent validation identified that existing rendering compares literal
string roles and could omit that malformed message. The draft now requires the
original role to be a string before membership checking; scratch rejection checks
cover non-string roles. Validate stored types directly rather than coercing them.

**Review limit:** Independent scratch checks also demonstrated that overlapping
checkpoint calls can corrupt the draft log. The proposed interface explicitly
requires sequential checkpoint/close calls, matching the awaited CLI; it adds no
queue. These are reviewed draft corrections, not applied runtime changes or
approval of the persistence schema. Background preparation remains a separate
second increment, and actual rewind/fork controls remain outside the first scope.

## 2026-10-08 — Use Mermaid in chat for requested diagrams

**User preference:** When the user asks for a diagram, present a Mermaid system
diagram directly in chat, connecting the application flow to its code and clearly
distinguishing existing behavior from proposed changes. After the user approves,
save that diagram and explanation in the agreed project document. This preference
takes precedence over the earlier HTML walkthrough requirement for such requests.

**Outcome:** The user approved appending the application diagram to
`notes/HARNESS_GUIDE.md`; it is saved there with persistence/preparation still
marked proposed. The request to build the code does not waive the repository's
separate requirement to show and approve an exact runtime patch.

## 2026-10-09 — Implement messages-only checkpoint persistence (Stage 1)

**Outcome:** After the user requested a repeat Astra review and then coding,
applied the previously shown Stage 1 patch: new `ts/src/conversationStore.ts`
and runner wiring in `ts/main.ts`. Both files match the reviewed scratch draft
byte-for-byte; no additional runtime changes were included. New conversations
receive UUIDs; `--resume <UUID>` restores the latest validated checkpoint from
`sessions/<UUID>/history.jsonl`, using saved generation settings and requiring
matching canonical workspace/model paths and ordered tool descriptors.

**Durability and ownership:** Successful tasks append retained messages and a
checkpoint, then sync before reporting saved. Earlier unsuccessful attempts are
included at the next success. Immutable serialized-prefix evidence prevents
rewriting saved messages; digests validate saved header/message bytes on resume.
An exclusive writer file prevents competing cooperating processes, while the
runner separately keeps operations sequential. Ambiguous complete corruption
errors rather than silently falling back; incomplete/unpublished tails recover.
Save failure stops the runner; cleanup releases the store after provider shutdown.

**Validation:** Repository no-emit TypeScript checking, 19 scratch storage checks,
and 7 scratch runner checks passed against the applied files. These cover exact
history/raw-argument/tool-ID retention, integrity and tail recovery, ownership,
save-failure handling, and cleanup using scripted execution. Astra's repeat
read-only review found no new required correction. No live model inference,
restart-quality measurements, power-loss checks, or repository test suites were
run or added. Background preparation is a separate draft, not implemented by
Stage 1; rewind/fork controls remain outside this scope.

## 2026-10-09 — Locate the cached model and verify live save/resume

**Assistant correction:** I asked the user to locate the GGUF and suggested Finder
search before checking existing load logs. `sidecar.log` already recorded the
working Qwen model path under the hidden Hugging Face cache. The named `.gguf`
is a symlink to an extensionless blob; filename searches that do not follow
symlinks are insufficient evidence that the model is absent. Direct inspection
confirmed the existing file and GGUF header. Check prior configuration/logs and
resolve cached links before asking the user to repeat model-location work.

**Observed validation:** In `/private/tmp/harness-manual-test-qZDgc1`, the current
runner loaded Qwen3-4B-Instruct-2507 Q4_K_M, read `sample.txt`, answered `cobalt`,
saved checkpoint `9963eb6e-13df-47c9-936f-bd950b9339d7:5`, and exited normally.
A fresh process resumed it, answered `cobalt` without new tool calls, saved
checkpoint `9963eb6e-13df-47c9-936f-bd950b9339d7:7`, and exited normally. Inspected
saved records retained the original messages and tool call/result; the fixture
was unchanged and the writer lock was removed. This is a live smoke check,
not a broad quality, latency, power-loss, or exact-output parity measurement.

**Environment and delivery:** The sandbox could read/load the model but failed
to initialize the Metal command queue; normal host access completed the checks.
The tsx CLI's local IPC socket was also denied in the sandbox; its existing Node
import loader ran without that socket. A scratch launcher and testing guide now
contain the verified paths. No repository runtime edits were needed; background
preparation remains an unapproved draft and rewind/fork remain unimplemented.

## 2026-10-09 — Correct the manual-testing workspace handoff

**Assistant mistake:** I kept the user's interactive launcher in `/private/tmp`
after preparing an isolated test fixture there. Scratch validation respected the
repository rule, but making that temporary, hard-to-find folder the default for
continued user conversations was a poor handoff. The current store writes to
`sessions` under its launch workspace, so these conversations are there because
of the launcher's working directory, not a persistence requirement.

**Correction and lesson:** Show the exact saved-file location and reveal it in
Finder. Use a clearly named, visible, persistent workspace for ongoing manual-use
handoffs; reserve temporary scratch folders for disposable checks. No files were
moved and the running conversation was not altered. Relocation must account for
the saved canonical workspace identity rather than assume a directory move alone
will preserve the current resume contract.

**Verified follow-up:** The user reported that Finder did not display the file
after the reveal command returned successfully. Command acceptance is not proof
of visible delivery. Created an integrity-checked readable snapshot at
`/Users/rohilverma/Desktop/Harness Conversation History.txt`, opened it in
TextEdit, and verified the document title, content, and three checkpoint IDs
through the app's accessibility state. The snapshot does not update live; the
active saved log was not moved or changed. Desktop export is outside the repository.

**Live-file correction:** The user rejected the static export because it did not
update with the active conversation. Created `/Users/rohilverma/Desktop/Harness
Live History.jsonl` as a hard link to the current session's actual log and verified
both paths have the same device/inode. Appends and recovery truncation affect the
same file; this is not another export or a synchronization job. Finder's UI showed
the named live file. This provides visible, persistent access to this conversation
without interrupting its writer or changing runtime code. It does not change the
launcher's default workspace for future conversations or migrate the saved
workspace identity. An open editor's refresh behavior is separate from disk updates.

**Default-location correction:** Subsequently created the permanent, visible
`/Users/rohilverma/Desktop/Harness Workspace` with a `Start Harness.command`
launcher. New conversations now use that workspace and its `sessions` directory.
The old scratch launch command forwards to it. Existing test conversation IDs
still select their original workspace on resume, preserving the current canonical
workspace check; their workspace identity was not migrated. Both launcher scripts
passed shell syntax checking. No repository runtime files changed, and this
launcher relocation was not subjected to another live model run.

## 2026-10-09 — Propose terminal checkpoint and branch controls

**Open UX proposal:** Use slash commands handled by the runner, separate from
model prompts: list/preview saved checkpoints, rewind, fork, list conversations,
and switch. Display checkpoint ordinals separately from cumulative message counts.
The proposed rewind creates an automatically named continuation from a saved
prefix and switches to it; fork creates a named conversation from that prefix
and switches to it. Both preserve the original later saved history and can share
one branch-creation implementation behind the store interface. This is a proposed
semantics choice awaiting user feedback, not a settled feature or file diff.

**Constraints:** Commands act between tasks. Restore saved replies/results without
replaying tools; conversation rewind does not undo workspace file/command effects.
One conversation is active per terminal; selecting a target creates its context
and starts the separately proposed background preparation. Early generation waits.
Latest-checkpoint resume/persistence already exist; these slash commands, older
checkpoint selection, branch creation, labels, and preparation remain unimplemented.
Mermaid was prepared by the existing GPT-6.1 Sol low visual agent; no runtime edits
or terminal-control validation occurred.

## 2026-10-09 — Accept the terminal checkpoint and branch UX

**User decision:** Accept the shown slash-command design. Checkpoint selection uses
ordinals separate from message counts; rewind creates an automatically named
continuation and switches to it, while fork creates a named conversation and
switches to it. Original later saved history remains available. Preview/list/switch
controls support navigation; restoring history does not replay tools or undo
workspace effects. The accepted Mermaid and accompanying explanation are appended
to `notes/HARNESS_GUIDE.md` under the user's diagram-saving convention.

**Approval limit and next work:** This accepts the UX, not an exact runtime diff.
The previously reviewed background-preparation patch remains unapplied. The two
authorized support chats are preparing a combined scratch proposal and independent
checks; the existing Astra reviewer is auditing the design. All runtime edits
still require showing the final exact diff and obtaining explicit approval.
Proposed implementation details such as child-local checkpoint numbering,
provenance/labels and an explicit guard for discarding unsaved failed attempts
remain part of that pending proposal, not already implemented behavior.

## 2026-10-09 — Review the combined terminal-control and preparation proposal

**Review correction:** Original preparation can fail while a branch is being
published. The draft preserves a durable child and prints its UUID even when the
transition cannot proceed; an existing switch target is not described as newly
created. This makes saved history discoverable after a failed transition.

**Evidence and status:** Astra reviewed the frozen six-file runtime proposal and
found no blocking issue. Independent focused draft checks passed, including the
publication/acquisition races and cleanup. Root verified draft TypeScript checking,
patch applicability, captured repository baselines, and unchanged provider/native
proposals from Stage 2. Diff SHA256 is
`8b3994f0b22114b410bed45fc5478b784ea64a25343a2491b93c32a653473a22`.
Runtime changes remain unapplied and require exact-diff approval. These checks
do not establish live inference parity, latency or physical power-loss durability.

**Presentation limit:** The dedicated GPT-6.1 Sol low agent produced the HTML
walkthrough, but browser policy rejected the local file URL. Browser rendering
and controls were not verified; the code-flow Mermaid is delivered in chat.

## 2026-10-09 — Apply and validate terminal branching and background preparation

**Approved action:** The user approved the exact combined six-file patch. Applied
runtime files match the frozen proposal byte-for-byte, with no source deviations
or new runtime modules. The native sidecar was rebuilt at the existing launcher's
path; preexisting unrelated changes were preserved.

**Observed validation:** Actual-project TypeScript checking and the cached native
build passed. Independent validation passed 13 focused checks against applied
source, including branch provenance, read-only inspection, exact unsaved-prefix
detection, preparation gating and failure-race cleanup. A fresh real-model terminal
workspace passed tool-read/checkpoint/preview, named fork, automatic rewind,
original-history preservation, named/root switching, early child input and
new-process child resume. Saved tools were not rerun; the fixture remained unchanged
and normal exits removed all writer locks.

**Native evidence:** Seven real-sidecar checks passed: prompt-only preparation and
repeat counts; prepared versus fresh greedy output/count comparisons for exact,
appended, shorter and divergent prompts; cache/bookkeeping reset after a preparation
capacity error; and rejection of sampling parameters on prepare. These short
fixtures establish limited parity evidence, not a broad quality or latency result.
Power-loss durability and forced native decode/removal failures remain untested.

**Result and scope:** Controls and eager preparation are implemented. One active
model context is retained per terminal; changing conversations still loads the
target model before background prefill starts. Original history and child history
are independent, and conversation changes do not undo workspace effects. Shared
parsing, local owner cleanup and private prefill reuse remain justified by these
requirements; no part currently calls for a pool, queue or session framework.
Existing running terminals must restart to load the new TypeScript controls.

## 2026-10-09 — Publish the terminal command reference

**Documentation action:** Under the user's documentation authorization, created
`c/SIDECAR_COMMANDS.md` with current launch/resume commands, checkpoint navigation,
fork/rewind/switch examples, unsaved-attempt handling, history locations and focused
diagnostics. Added the previously shown validation entry to `c/PHASE_2_PLAN.md`.

**Verification:** All six shell examples passed syntax checking, slash commands
matched the current runner, and the documented model-free ping returned ready.
The earlier manual conversation log and Desktop launcher exist. Runtime source
files remain byte-identical to the approved patch. The file-opening request was
queued by the app; visible editor delivery was not confirmed.

## 2026-10-10 — Request readable Markdown inside each session

**User correction:** Explaining Finder's collapsed folders did not address the
usability of raw JSONL logs. The user requested a Markdown file within session
directories created for new conversations, so history is directly readable.

**Pending implementation proposal:** Add one private Markdown writer to
`ts/src/conversationStore.ts`, creating `conversation.md` on new-session open,
refreshing it from immutable saved records after checkpoints, and regenerating
it on resume. Fork/rewind children use the same checkpoint path. Literal message
content and tool IDs/arguments are preserved; Markdown edits do not change model
history. A temporary file/rename preserves the previous view if replacement fails;
the warning does not invalidate a successfully saved JSONL checkpoint. Existing
running terminals would need restarting; older sessions gain the file on resume.

**Draft evidence and status:** Project noEmit overlay and six focused scratch
groups passed: initial file, UTF8/content/tool/fence rendering, checkpoint refresh,
fork/source preservation, committed-only resume regeneration and export-failure
recovery. Patch applicability passed and runtime source remains unchanged.
This proposal still requires exact-diff approval. Dedicated GPT-6.1 Sol low
produced the visual; browser rendering remains unverified because local-file
preview was previously blocked. No user session directory was changed.

## 2026-10-10 — Distinguish conversation controls from coding-workspace restoration

**User direction:** The next phase should support a coding-agent rewind that
reverses progress, beyond restoring conversation history. The user will first
exercise the implemented features and does not consider the present fork the
complete desired coding workflow.

**Verified current boundary:** `/rewind` and `/fork` both select a saved message
prefix through `ConversationStore.open`'s branch mode. They publish independent
conversation logs, switch the active owner and rebuild context. All conversations
still use the same startup workspace and tool roots: neither command restores
files nor creates an isolated coding workspace, and the terminal runs one active
agent at a time. Earlier conversation-control validation does not establish
workspace rollback or isolated-fork behavior.

**Open next-phase work:** Pair conversation checkpoints with recoverable workspace
state and define coding-fork isolation. Restoration scope for created/deleted
files, user edits and command effects, along with its implementation mechanism,
remains undecided and unapproved. The per-session Markdown proposal remains
pending exact-diff approval; this clarification changes no runtime source.

## 2026-10-10 — Apply per-session readable Markdown

**Approved implementation:** The user approved the previously shown one-file
patch. `ts/src/conversationStore.ts` now creates `conversation.md` immediately
for new sessions, refreshes it after saved checkpoints (including fork/rewind
children), and regenerates it on resume. It exports committed message records,
including tool calls/results, without changing the JSONL history contract.
Applied source matches the frozen proposal byte-for-byte; no scope deviations
or other runtime changes were made.

**Observed validation:** Actual-project TypeScript noEmit passed. Six focused
scratch groups against the applied source passed: initial file creation,
UTF8/content/tool/fence rendering, checkpoint refresh, fork/source preservation,
committed-only resume regeneration, and failed-export preservation/recovery.
No native rebuild or live model run was needed or performed; user session
directories were not used for validation.

**Operational boundary and trade-off:** Existing running terminals must restart
to load this change; older sessions gain the file when resumed. The Markdown
view updates at saved checkpoints, not during a running or failed attempt.
Rewriting this plain-text view adds work proportional to transcript size, but
one private writer and three lifecycle hooks avoid a separate export command
or synchronization subsystem. No unnecessary complexity was identified.

## 2026-10-10 — Propose file creation/deletion and complete coding-session scope

**User direction:** Add new/delete capabilities for the harness and reserve broad
manual system evaluation until the remaining features are connected. Interpret
these as model tools `create_file` and `delete_file`; focused implementation
integrity checks still accompany each approved increment.

**Pending exact proposal:** A five-file draft adds exclusive UTF8 file creation
with an existing parent, and single-file deletion after a complete fresh prior
read. Directories and symlink entries cannot be deleted. Empty-file reads gain
authorization without changing their visible result. New conversations select
six tools; existing sessions and their children retain their exact saved tool
descriptors and prompts. This avoids silently changing their rendering contract
or rejecting all older sessions when tools are added. Preparation uses the
selected owner's tools. No runtime source was changed.

**Review correction and evidence:** Astra found no blocker in the final draft.
Canonicalizing a verified regular deletion target fixes authorization when a
filename's capitalization changes on this Mac's case-insensitive filesystem.
Draft project noEmit, seven focused scratch groups and patch applicability
passed. Coverage includes create containment/exclusivity, earlier full/fresh
reads, empty/BOM/CRLF/invalid-UTF8 cases, mixed legacy/new resume/fork/switch and
cleanup. No live model test was run. Frozen diff SHA256:
`613b970fa4957e15e8800c4e5e8ba1d3d58c91cc45827de8dabe7a9dc1fd824c`.
The patch remains unapproved and unapplied; delete is limited by read_file's
UTF8 and per-line size support. The dedicated visual agent produced a walkthrough
and checked its local step logic; browser rendering remains unverified.

**Workspace scope remains open:** Astra confirmed genuine rewind needs a durable
initial baseline and immutable file snapshots published before paired history
markers. Forks must materialize selected snapshots and use tools rooted in their
own workspace. Old history cannot acquire authentic past file snapshots. Dirty
files left by failures, manual edits or crashes must be preserved and explicitly
reconciled with saved history. Workspace placement, capture scope (including Git,
dependencies and links), snapshot mechanism and dirty-state continuation policy
are still proposals, not settled implementation decisions.

## 2026-10-10 — Review a hybrid workspace object store with Astra

**User request and pending recommendation:** The user asked Astra to help balance
delta storage with full snapshots. Root and Astra recommend complete immutable
checkpoint manifests whose file entries reference exact reconstructed-content
hashes. Each content object would hold compressed full bytes or one byte-splice
delta against a full object; delta-to-delta chains are excluded initially. Compare
actual encoded sizes, including metadata, and fall back to a full object when a
delta does not save enough. Threshold and compression settings remain provisional;
this recommendation is not implementation approval.

**Clarified invariants:** A complete snapshot need not duplicate all file bytes.
Unchanged or reverted content reuses its valid immutable object, including across
forks. Existing object representation wins; do not rewrite a shared object to
change its base. For the next edit, a full object anchors itself and a delta uses
its recorded full base. Validate splice bounds, result length and reconstructed
hash; retain referenced bases, and publish objects before manifests and history
markers. A missing base fails explicitly rather than borrowing live file contents.

**Illustrative evidence and trade-off:** An in-memory sketch passed exact
reconstruction, content/revert reuse, immutable bases, one-hop references and
missing-base/corruption rejection. With gzip envelopes and a provisional 25%
saving threshold, a 198,780-byte synthetic source file's local edit used a
136-byte delta versus 15,949 bytes for full storage; two distant edits used
16,045 delta bytes versus 15,959 full bytes and selected full. Tiny configuration
edits and complete rewrites also selected full. These are synthetic encoded-size
examples, not harness workload performance or latency benchmarks.

**Remaining costs and status:** One-hop appends repeat the accumulated changes
since their full anchor; full fallback bounds reconstruction work but does not
maximize compression. Reading/hashing files, selecting encodings, complete
manifest growth and editable workspace copies still cost resources. Retention,
capture scope and crash/concurrent-writer behavior need the workspace proposal.
No runtime code or user sessions changed; file-tool approval remains pending.

## 2026-10-10 — Separate terminal diagnostics and review focused cleanup

**User direction and pending proposal:** The user deferred the workspace snapshot
decision while reading and requested an Astra code review plus separate model
diagnostics, retaining tool commands/results in chat. Astra found little justified
dead code. The exact eight-file proposal removes unused `serverStatus`, an
unreachable readiness branch and obsolete comments, and corrects the six/20-call
error wording without changing stopping policy. It routes model diagnostics to a
visible per-run workspace log and adds a read-only Desktop Terminal viewer. Tool
output and inference settings remain unchanged. No runtime/launcher changes are
approved or applied; the separate file-tool proposal also remains pending.

**Review lesson and evidence:** Diagnostic sinks must not interrupt inference.
Astra caught unguarded callback exceptions in the draft; a single guarded helper
now replaces a failing sink with stderr fallback. Draft project noEmit/unused
checks and scratch checks passed for real child JSONL routing, visible tool output,
fork/switch/preparation markers, fatal diagnostics, initial/late log-write failures,
throwing sinks, unchanged 20-call behavior and the read-only log follower. Scripts
passed shell syntax checks and are proposed as executable. Actual macOS window
opening and native model inference were not tested. Astra found no remaining
blocker. Frozen diff SHA256:
`02f46b82e894180a728325e69213b5d6fe432a16bc387ddc04e71efbcb115125`.
The GPT-6.1 Sol low visual agent checked walkthrough controls; browser rendering
remains unavailable. No user sessions were modified.

## 2026-10-10 — Apply approved terminal diagnostics and cleanup

**Implemented:** The user explicitly approved the eight-file terminal diagnostics
and cleanup patch. All six repository files and both Desktop scripts match the
frozen proposal exactly; scripts have mode 0755. New launches keep tool output,
answers and operational failures in chat, write model diagnostics to a visible
per-run log, and open a read-only follower window. Closing the follower leaves
the harness running. Existing processes need restarting to load these changes.
The workspace snapshot design and separate file-tool patch remain unimplemented.

**Validation and limits:** Actual project noEmit/unused checks passed. The focused
scratch checks passed against installed source, covering tool output, real child
JSONL routing, fork/switch/preparation, visible fatal diagnostics, log/sink failure
fallbacks, unchanged 20-call stopping behavior and the installed follower script.
A host macOS Terminal check opened the installed follower on a scratch log and
confirmed both initial and newly appended text; its process and window were then
closed without touching existing windows. No native inference or C++ rebuild was
needed or run. No real conversation logs were modified. The solution remains a
single diagnostic callback, file sink and read-only viewer, with no logging
framework or unrelated refactor.

## 2026-10-11 — Provide an editable file for manual agent testing

**Correction and outcome:** The user needed a dedicated file the agent could
read and change, separate from the conversation transcript. Explaining
`conversation.md` did not provide that testing surface; the existing small
`sample.txt` was not handed off clearly enough. Created and verified the visible
`/Users/rohilverma/Desktop/Harness Workspace/AGENT_TEST.md` beside the launcher,
with simple status, test-word and notes content. Give the user a concrete
read/edit/reread prompt and the exact file location. This fixture requires no
runtime changes or file-creation tool; the agent's edit behavior has not been
tested on this new user fixture. The separate create/delete tool proposal remains
pending.

## 2026-10-11 — Correct test-file scope to automatic per-session creation

**Clarification and mistake:** The user explicitly wants every newly created
session to start with its own editable test file inside that session directory.
The shared root-level fixture supplied earlier did not satisfy this requirement.
Do not substitute transcript exports or one-off shared files for session startup
behavior.

**Pending exact proposal:** Add exclusive `AGENT_TEST.md` creation to the new
conversation branch of `ConversationStore.open`, covering new conversations and
fork/rewind children. Print its relative path from `main.showActive` when present.
Resume preserves existing edits; older sessions are not backfilled. No prompt,
tool, model or workspace-root changes. Draft project typecheck and scratch checks
passed distinct files, existing read/edit tool access, independent child files and
resume preservation. Runtime files remain unchanged until exact-diff approval.
Diff SHA256: `41724235cfff087da7cea04829e341cb12f23c1da2d9f7d94139861396be0d8b`.

## 2026-10-11 — Apply automatic per-session test files

**Implemented:** The user approved the exact two-file patch above. Installed
`conversationStore.ts` and `main.ts` match it byte for byte. Each new conversation
or fork/rewind child receives a fresh `sessions/<UUID>/AGENT_TEST.md`; the terminal
prints its workspace-relative path. Resume does not overwrite edits, and older
sessions are not backfilled. Existing processes need restarting to load the change.

**Validation and scope:** Actual project typechecking and applied-source scratch
checks passed distinct new-session files, existing read/edit tool access, fresh
independent child files, resume preservation and unchanged older-session behavior.
No real user sessions were modified, no live inference was run, and no saved
regression suite was added. The change uses the existing creation path and tools,
with no new abstraction or dependency. The earlier shared workspace fixture was
not the requested solution; automatic per-session creation is now implemented.

## 2026-10-11 — Research shadow Git for workspace history with Astra

**Pending recommendation:** At the user's request, Astra reviewed official
OpenCode v2, Cline, Aider and Claude Code documentation and accessible source.
Root and Astra favor a private Git object store over implementing the proposed
custom full/one-hop-delta codec. Both approaches deduplicate contents and can
compress similar versions; no workload measurement establishes Git as inherently
smaller. Git supplies mature storage machinery, while editable fork directories
still consume separate space. This is research and design direction, not approval
of a code patch.

**Lessons for the proposal:** Keep snapshot objects/index/configuration separate
from the user's Git history; initially avoid borrowed object databases. Preserve
exact bytes without inherited filters/hooks. Capture eligible command changes and
preserve initial/pre-task state and failed-attempt changes. Retain snapshots with
Git references before publishing paired conversation checkpoints; a tree hash in
JSONL alone does not prevent collection. Do not claim complete file recovery when
capture fails. Dirty/manual edits need an explicit preservation policy, and true
forks need independently writable directories with tools rooted there. Capture
scope, workspace placement/Git behavior and crash recovery remain open.

**Verified fit and source caution:** Current tools share the startup cwd and only
successful tasks publish conversation checkpoints. The user's visible
`/Users/rohilverma/Desktop/Harness Workspace` is not in a Git repository; a private
store should support an ordinary directory without requiring a user repository
or account. OpenCode v2 documents a separate Git store; Cline's public docs
describe shadow Git, while inspected SDK source uses private refs in the project
repository. Do not generalize one branch implementation to every released
surface. Claude Code documents omission of Bash changes, which would not cover
our run_command workflow. No runtime code or user workspace files were changed.

Sources: [OpenCode v2 snapshots](https://dev.opencode.ai/v2/docs/snapshots/),
[Cline checkpoints](https://docs.cline.bot/core-workflows/checkpoints),
[Cline SDK source](https://raw.githubusercontent.com/cline/cline/main/sdk/packages/core/src/hooks/checkpoint-hooks.ts),
[Aider Git integration](https://aider.chat/docs/git.html),
[Claude Code checkpointing](https://code.claude.com/docs/en/checkpointing),
[Git collection](https://git-scm.com/docs/git-gc).

## 2026-10-11 — Select independent coding workspaces; review exact shadow-Git proposal

**Settled direction, implementation pending:** The user selected a separate visible
`sessions/<id>/workspace` for each new conversation and accepted shadow Git as the
storage direction. The six-file proposal adds one raw Git object-store module,
pairs file trees with v2 conversation checkpoints, roots tools per owner, and
documents the workflow. Fork/rewind materialize independent selected files; resume
preserves existing and failed-attempt edits. Baseline #0 supports empty history.
Existing v1 conversations and their branches remain history-only because authentic
past file snapshots do not exist. No runtime patch is approved or installed yet.

**Trade-offs in the pending patch:** Raw blobs/trees avoid inherited filters,
attributes and checkout changes; retaining refs precede paired history markers.
Editable child directories still consume full copy space. Every capture scans
eligible files; reserved metadata/dependency/build paths are excluded, links and
special files are rejected, and individual files are bounded at 16 MiB. Initial
retention is indefinite. External effects and concurrent external writers are
outside snapshot guarantees. These particulars await exact-patch approval.

**Draft review and corrections:** Astra found no remaining blocker after review.
Scratch checks caught that a Git discovery ceiling set to the working directory
still discovers the parent repository; its parent directory is the tested ceiling.
Inherited GIT_* variables are removed only for new coding command owners. Astra
also caught UTF-8 decoder BOM stripping from filenames and reserved-name case
aliases on macOS. Preserve filename bytes with ignoreBOM, compare reserved names
case-insensitively, and reject noncanonical session-storage paths. These were
draft issues corrected before runtime implementation, not deployed incidents.

**Evidence and limits:** Draft noEmit/unused checks and actual runner/tools with
fake inference passed fork/switch/rewind #0, independent edits, a real failed npm
command, unsaved-message guards and dirty-file preservation. Additional scratch
checks passed byte/filename/executable/empty-directory restoration, v1 contracts,
Git retention, parent-repository isolation, concurrent bare initialization,
retaining-ref failure and oversize rejection before history publication, corrupt
restore without source changes, tail recovery and missing-workspace rejection.
No live inference, power-loss test, C++ changes, user-session writes or saved
regression suites. GPT-6.1 Sol low generated the visual; DOM controls passed,
rendered browser verification remains blocked. Exact proposal SHA256:
`62b1cf88f87e33763f3bbd0cdc68bcae7d1e58ef4d0964c97644c5d9cc1962c9`.

## 2026-10-11 — Reopen workspace placement; pause implementation

**User correction and status:** The user now favors restoring a fork into the same
workspace and explicitly asked to hold off on code changes. This supersedes the
earlier independent-directory preference for the discussion; the frozen six-file
patch is still unapproved and must not be applied. The precise shared-folder
location and restore/publication behavior remain open.

**Design implication:** Conversation branches can retain distinct saved histories
and file trees while taking turns using one editable directory. Switching would
replace managed files, requiring a recovery capture of the departing workspace,
one active writer for that workspace, and reliable restoration before treating the
target branch as active. Separate per-session writer locks alone would not protect
a shared directory. These are requirements for a revised proposal, not implemented
or approved behavior. Current runtime checkpoints still save conversation history
only after successful user tasks; shadow-Git capture is not installed.

## 2026-10-11 — Clarify that same-workspace restoration applies to rewind

**Correction and discussion status:** The latest user request concerns rewind,
not fork. The preceding entry incorrectly generalized it to forks and a shared
directory across branches. Keep independent fork workspaces as the current
direction; discuss restoring rewind into the active conversation's existing
workspace, retaining a recovery snapshot before replacement. The former exact
patch remains unapproved and would need revision. The user explicitly paused
code changes; no implementation is authorized by this clarification.

## 2026-10-11 — Set turn-end capture cadence and revise in-place rewind proposal

**Settled behavior, exact implementation still pending:** The user agreed to one
snapshot at completion of a user turn and a recovery snapshot before rewind.
Rewind keeps the active conversation UUID and workspace path; forks remain
independent. The revised six-file patch replaces the previous unapproved patch.
It retains baseline #0, removes routine pre-task/resume captures, pairs returned
success/error/length outcomes with one snapshot, and treats provider exceptions
as unfinished turns. No runtime files have been changed or exact revised diff
approved. The renewed implementation request does not waive exact-change review.

**Necessary history/recovery design:** Append a rewind event and move the active
head without deleting future checkpoints. V2 checkpoint identities use increasing
ordinals so divergent continuations cannot reuse message-count IDs. Verify/stage
selected files and exclusion conflicts first, capture current files, atomically
publish a flushed journal, restore/flush files, then publish/sync the history event.
Keep the same writer lock while restarting inference/memory. Ordinary resume
preserves files. A committed leftover journal is cleaned without re-restoration;
an interrupted rewind exceptionally captures its live state before rollback so
post-interruption manual edits remain recoverable. Unexpected state fails closed.

**Review corrections and evidence:** Astra required rejecting absent target
directories containing excluded descendants and atomic journal publication to
avoid a torn authoritative JSON file. Both draft fixes are complete; Astra found
no remaining blocker. Draft typecheck/unused checks, actual runner/Agent/tools with
fake inference, and scratch file/Git/v1 suites pass. Seven returned user turns in
the runner produced seven checkpoint snapshots, plus one baseline and two
pre-rewind captures. Focused checks also passed same UUID/path/directory inode,
retained future checkpoints and divergent numbering, fork tree reuse, excluded
data preflight, partial restore/marker recovery, temporary journal write failure,
completed-marker sync failure and cleanup failure with subsequent manual edits.
These are failure injections, not power-loss durability measurements; live GGUF
inference was not run. No real user sessions or saved test suites were changed.

**Proposal evidence:** Full patch SHA256
`8c0950dd4340689077531d11d70d960c98716982822532c3b86b23738a146c3c`.
GPT-6.1 Sol low refreshed the five-step visual and verified DOM controls. Local
browser appearance remains unverified after the earlier preview rejection.

## 2026-10-11 — Install approved shadow-Git workspaces and in-place rewind

**Implemented:** The user explicitly approved the revised six-file patch. All six
installed files match the approved proposal byte-for-byte (SHA256
`8c0950dd4340689077531d11d70d960c98716982822532c3b86b23738a146c3c`).
Turn-end file/message checkpoints, independent fork folders, retained future
checkpoints and same-workspace rewind are now installed. The TypeScript bundle
was rebuilt; no C++ source, launcher or existing user-session files changed.
Older v1 sessions keep their history-only behavior; new sessions use v2.

**Applied-source evidence:** TypeScript noEmit/unused checks and the bundle build
passed. Scratch checks using installed source passed file-byte/filename/mode and
empty-directory restoration, v1 compatibility, parent Git isolation, capture
publication failures, retention, concurrent initialization, missing-workspace
rejection, active/divergent checkpoints and interrupted-rewind recovery including
manual-edit preservation. The actual runner with fake inference passed the tool
and conversation flow, including a failed npm test saved once. No regression
suite was added to the repository.

**Live coding check:** The real Qwen model read and edited an existing multiply
function, verified it and ran npm test successfully. The runner then rewound to
baseline in the same workspace, forked the retained fixed checkpoint into an
independent workspace and switched back, leaving launch-folder files unchanged.
The restricted run initially failed during Metal initialization; the same isolated
test passed with host GPU access. This is one smoke test, not a coding-quality
evaluation or a power-loss durability test. Three repeated filename searches
preceded the successful read; model/tool-choice quality remains an evaluation
topic rather than evidence of broad coding readiness.

**Readiness clarification:** The harness can run beside an IDE and edit/test
existing files in the printed session workspace. It has no IDE extension or
editor diagnostics integration. I initially overstated creation/deletion through
commands: the allowlist provides no general create/delete command, so dedicated
tools remain a separate unimplemented step. Dependencies are excluded from seeded
workspaces and require local setup. The recovery journal is the main necessary
complexity added to keep saved files and conversation history aligned after a
failed rewind; no general storage framework was introduced.

**Interview routing:** The completed-work candidate is drafted, but the designated
review chat is archived and rejected delivery. Destination or reopening awaits
the user; no interview document was edited.

## 2026-10-11 — Reopen interview review; refresh create/delete proposal

**Completed coordination:** The user authorized reopening the existing review
chat or creating another. Reopened `01a10da8-2946-77c3-a658-eafe80e814ce` and
successfully delivered the completed shadow-Git interview candidate. No interview
document was changed.

**Pending implementation:** The user requested create/delete tools again. A
refreshed six-file proposal fits the installed independent-workspace code:
exclusive UTF-8 creation with missing parent directories, one regular-file
deletion after a complete unchanged read from an earlier model call, empty-file
read evidence, tool registration/prompt instructions and guide updates. Saved
four-tool contracts/prompts remain intact for existing v1/v2 sessions and their
forks; new conversations receive six tools. Parent creation is not a directory
transaction, and delete retains read_file's text/line-size limits. These details
are proposed, not installed or approved.

**Evidence and scope:** Draft noEmit/unused checks and scratch tests with actual
Agent/tools and fake inference pass exclusive/nested creation, path and symlink
containment, fresh/full/paged-read deletion, changed-file rejection, empty/BOM/
CRLF/invalid-UTF8 handling, case-insensitive authorization, v1/v2 resume/fork/
switch/prepare contracts, descriptor drift and lock cleanup. Creating/deleting
through Agent and rewinding/forking retained trees passed with unchanged
turn-end capture cadence. Repository runtime files are unchanged; no saved suite
or live-model test was added for this draft. Patch SHA256:
`046aac555e86c329a6f0259f06767382ef8900dcb04d5995c6890c36c2e2ec51`.

**Dependency explanation:** Seeded workspaces copy source manifests and lockfiles
but exclude installed dependency folders such as node_modules. Installation in
each workspace is currently manual; the command allowlist still excludes npm
install/ci. This proposal does not silently widen command permissions. GPT-6.1
Sol low produced the HTML walkthrough; static control checks passed, while
rendered browser verification remains blocked by the prior automatic review.

## 2026-10-12 — Install create/delete tools after Astra review

**Authorization and implementation:** The user approved the changes, requested
Astra review and explicitly waived further approval for this task. Installed the
six-file proposal with one necessary review correction: preserve the original
prompt as LEGACY_SYSTEM_PROMPT and select the expanded empty-history default only
when both new tools are available. Astra caught the prior mismatch for four-tool
v2 baseline resume, fork #0 and rewind #0; it was a draft defect, not a deployed
incident. Saved system messages still take precedence. Astra confirmed the fix
and found no remaining blocker. Applied patch SHA256:
`ae850050b6c15aaea06e5a5c7b9569212864b836687a004f6aecf7593806c1ef`.

**Validation:** Installed-source noEmit/unused checks, bundle build and focused
scratch checks passed creation/deletion guards, nested parents, empty/text edge
cases, old/new tool contracts, explicit baseline prompt agreement, fork/rewind
integration and lock cleanup. A real Qwen run created src/greeting.cjs, passed
npm test, deleted the file, restored it via rewind #1, forked the retained deleted
checkpoint #2 and switched back. Two completed user turns produced two turn
captures, plus baseline and pre-rewind captures; original source/test/package
files stayed unchanged. The model first generated ES-module syntax for .cjs,
then recovered from the test failure; the existing edit guard rejected a stale
read after the command until the model reread. This is observed smoke-test
behavior, not a broad quality evaluation or a production incident.

**Scope and trade-off:** New conversations receive six tools; existing sessions
and their forks retain saved contracts. No C++/snapshot protocol, dependency
installation permissions or user-session files changed; no saved test suite was
added. Reusing read evidence avoids another deletion-authorization mechanism.
Complete-read deletion keeps the read tool's text/line-size limits, and parent
creation may leave directories after an I/O failure. No further abstraction was
needed. GPT-6.1 Sol low refreshed the installed walkthrough and passed static
control/source checks; browser appearance remains unverified.

## 2026-10-20 — Remove spaces from Desktop workspace and launchers

The user requested renaming after unquoted folder and launcher spaces prevented
startup. Renamed the visible workspace to
`/Users/rohilverma/Desktop/HarnessWorkspace`, the launcher to
`StartHarness.command`, and the diagnostics viewer to `ModelDiagnostics.command`.
Updated embedded paths and the workspace README; the direct launch command now
contains no spaces. Both scripts pass shell syntax checks and retain executable
permissions. Existing contents were moved intact; the sessions directory had no
saved histories or writer locks, so no history migration was needed. Original
launcher/README copies are retained in a task-specific temporary backup.

Repository runtime files were not changed. The command reference
`c/SIDECAR_COMMANDS.md` still contains the previous paths; updating that repository
document remains a separate unapproved change. Use the new location above.

## 2026-10-20 — Assess local compute for future subagents

**Observed capacity:** Hardware inspection reports an Apple M4 MacBook Air with
16 GB unified memory, 10 CPU cores and 8 GPU cores. The current Qwen3-4B Q4_K_M
GGUF is 2.326 GiB on disk. The live model log
`HarnessWorkspace/logs/model-20261020-224254-63882.log` reports 2,680.19 MiB of
mapped model buffers, a 2,304 MiB KV buffer at 16,384 context positions, and
328.34 MiB of compute/output buffers: about 5.19 GiB in reported buffers. This
sum is a planning estimate, not a measured per-process physical-memory footprint;
mapped allocations and macOS accounting complicate direct addition.

**Implication, not a settled implementation:** Useful logical subagents fit the
machine when inference residency/concurrency is bounded. Independent copies of
the current full-context sidecar would be memory-heavy; three buffer budgets
alone approach the machine's total memory before other applications. Sharing one
loaded model and using shorter worker contexts are candidate improvements. At
the same cache precision/architecture, 8K and 4K caches are estimated at 1.125 and
0.5625 GiB per independent sequence respectively. The pinned llama.cpp parallel
example demonstrates one model/context serving multiple sequences with optional
shared prefix state; our harness still starts one model per sidecar and has no
subagent scheduler. No parallel-inference benchmark or additional model run was
performed; practical worker count and throughput remain unmeasured. No runtime
code changed and no subagent design was approved.

## 2026-10-20 — Explore foreground subagent call-and-return lifecycle

**Discussion only:** The user is interested in a parent delegating a bounded
task, waiting, receiving the child's findings and ending its execution. Treat
this as a logical task-call relationship within one user session; the child's
message history/context can remain separate. Claude's current documentation
describes separate subagent contexts, foreground blocking and background modes,
and resuming completed subagents. Completion therefore need not erase a child's
saved transcript or imply permanent destruction.

**Trade-off to settle:** Serial delegation bounds active inference work, but
pausing a parent does not release its allocated model/cache automatically. A
shared loaded model with retained parent/child caches and a single reusable
inference context have different memory/resume costs. The latter can rebuild
parent cache from retained messages, fitting the existing recomputation direction.
Returning only a report keeps exploration out of parent context but can omit
important evidence; child transcripts remain useful for inspection. Execution
completion does not undo child file edits. Context handoff, cache residency,
workspace policy, depth and task budgets remain open. No code change or subagent
implementation is authorized by this discussion.

Source: https://code.claude.com/docs/en/sub-agents

## 2026-10-20 — Astra feasibility review of scoped foreground workers

**User proposal, implementation not approved:** One unchanged local 4B model;
sequential parent-to-child delegation only; investigator read-only, editor scoped
to specified files/criteria, and tests executed by a harness tool. Workers are
optional on demand and return bounded completed/blocked/failed reports with
evidence rather than full traces. Numeric token histories were proposed for
pause/resume; current runtime still retains authoritative messages and renders/
tokenizes complete prompts. No token export/import protocol exists.

**Review outcome:** Astra found the architecture feasible using one shared
provider/context and an awaited child call within the parent's existing tool
execution. Existing full-prompt comparison can replace child cache on return.
Parent messages and its live continuation must remain intact; rerunning the
original task or using conversation switch/shutdown would restart work or lose
the shared backend. In-memory suspension is distinct from durable mid-task
resumption. A shared-provider transport failure remains fatal to orchestration.

**Required clarifications before implementation:** Enforce capability/scoped
canonical file checks; keep trusted commands separate from read-only workers.
Use aggregate task budgets as well as worker limits, propagating actual native
usage currently discarded by ModelResponse. Validate report fields and evidence
against recorded operations; generation success does not establish acceptance.
Define partial-edit behavior on failure, preserve outer-turn checkpoint cadence,
invalidate read evidence after delegated writes/tests, and cap total delegation
and repairs independently of depth. Sharing a single fixed 16K context avoids
duplicated cache allocations; shorter prompts alone do not shrink that allocation.
Role prompts do not establish a coding-quality improvement on the same 4B model.
These are review recommendations, not settled implementation choices.

**Evidence:** Astra inspected source and ran an isolated renderer check showing
that adding a user message can change earlier rendered reasoning, so prior prompt
tokens are not always an appendable prefix. A separate scratch probe using the
actual Agent and ConversationMemory with one scripted provider passed parent
before/delegate/after tool ordering, separate child messages/read state, one
pending generation, original result IDs and no replay of the original user task
or surrounding tools. Neither probe implements subagents or demonstrates native
switching equivalence, crash recovery, permissions/budgets or model-task quality.
No repository runtime files changed. Next evidence should compare native
parent/child/parent switching with fresh recomputation and evaluate direct versus
delegated tasks under comparable total budgets.

## 2026-10-20 — Reconsider fixed specialist roles versus task scope

**Open design choice:** The user clarified that ordinary general-purpose
subagents remain an option; the earlier investigator/editor split is not a
settled requirement. Task boundaries, supplied context, tool capabilities and
file permissions are separate from a named specialist role. A general worker
can receive a bounded assignment with permissions chosen per invocation;
investigator/editor configurations could be optional presets rather than
separate agent implementations or mandatory workflow stages.

**Trade-off:** Narrow assignments and limited writes constrain side effects and
make results easier to review, but premature file restrictions cause blocked
handoffs for changes that span multiple files. Read access and write scope can
differ. Permissions require tool enforcement, and trusted command execution can
exceed file-tool restrictions. Neither role labels nor scope establish better
model quality. No worker configuration or runtime change is approved by this
discussion.

## 2026-10-20 — Favor read and write worker capability profiles

**Current discussion direction, implementation not approved:** The user favors
simple reading and writing subagents. Treat these as tool-capability profiles
of the same worker: a reader searches/reads; a writer also reads and can mutate
files. This does not by itself require an exact per-file write allowlist or a
mandatory reader-before-writer pipeline. Keep command execution a separate
permission; project tests/scripts can write files despite being used to inspect
behavior. Handoff evidence, fresh reads before writes, partial-edit reporting,
aggregate budgets and output verification remain necessary design details.

## 2026-10-20 — Independent Astra review revises the read/write proposal

**Revised recommendation, implementation not approved:** A fresh-context Astra
review retained one generic worker with Reader/Writer capability profiles,
optional sequential delegation and a shared provider. The value is controlling
side effects and separating exploration, not stronger reasoning from role names.

**Corrections adopted:** Workspace containment and tool access are enforceable;
task relevance remains an instruction without explicit path restrictions. Give
children the requested outcome and constraints, label parent diagnoses as
assumptions, and retain contrary evidence and unresolved questions in reports.
Writer initially prepares changes while parent-run validation remains separate;
do not equate a child completion claim with passed checks or automatically
delegate every repair. Attach observed tool operations to bounded reports rather
than promising general semantic verification or a new durable transcript system.

**Minimum execution requirements:** Start with shared model-call limits, a
smaller child allowance, delegation/tool/output bounds and reserved parent
capacity; exact token accounting needs native usage propagation or conservative
reservation, not estimation from text. A child provider failure must propagate
immediately: the current parent tool catch would otherwise turn it into a
recoverable result and could execute later queued tools. Clear stale parent
read evidence even on failure. Preserve saved tool/prompt contracts by enabling
delegation for new conversations initially. Existing outer-turn checkpoints and
partial-edit behavior remain unchanged in the proposal.

**Evidence limits:** Review inspected current source; no runtime implementation,
native switching benchmark or model-quality/latency evaluation was performed.

## 2026-10-21 — Concrete Reader/Writer patch staged for exact approval

**Pending exact-patch approval:** The user is satisfied with the design and
requested a build. Repository approval rules still require showing its exact
diff before runtime edits. The proposal changes `ts/agent.ts`, `ts/main.ts`,
`ts/src/interfaces.ts`, `ts/src/prompts.ts` and adds `ts/src/subagents.ts`.
It uses one shared provider, Reader/Writer tool profiles, bounded JSON reports
and observed operation metadata; fatal provider errors propagate immediately.
Proposed limits: 20 model calls/80 tools/3 delegations per outer task, 6 model
calls/20 tools per child, 1,024 output tokens per child request, and two model
calls reserved for parent continuation. Earlier nondelegating sessions preserve
their tool contracts and tool-call behavior. No native/persistence change.

**Staged evidence:** Root and staged typechecks passed; the staged CLI bundled.
Eight scripted-provider groups passed permissions/depth, shared-provider
continuation/history isolation, actual scratch edits/stale reads, fatal failure,
malformed-report partial edits, shared/local budgets and legacy behavior. A
simulated JSONL-sidecar CLI check passed new delegation, resume, old six-tool
sessions and one outer-turn checkpoint without child history pollution. These
are model-free checks, not native inference or quality/latency results.

The exact patch is `read-write-subagents.patch` in this chat's visualization
directory (SHA-256 `046d8ba15eb0c1a842a0de147d9e5e55e7049c6bb61399cd6db9b127e093d0a9`).
Staged sources, original-file hashes and scratch checks are retained under
`/private/tmp/harness-read-write-proposal-BHpbf4`. Recheck original hashes before
applying after approval; repository runtime files remain untouched.

## 2026-10-21 — Approved subagent patch applied; live report wording fix pending

**Implemented exactly as approved:** The five runtime files match the approved
patch and staged copies byte-for-byte. Applied-source typecheck, CLI bundle,
eight scripted test groups and simulated-sidecar new/resumed/old-session checks
passed. Parent history and outer-turn checkpoint isolation were preserved. No
C++ or conversation-store source changed.

**Observed live failure and proposed correction:** The first Qwen Reader
returned valid completion JSON with placeholder evidence and zero file
operations; the parent answered `marker` instead of the actual file content.
The instruction `Return only JSON` likely contributed by conflating tool work
with final reporting. A temporary one-line prompt revision explicitly separates
tool calls from the final JSON answer and requires actual findings/exact values.
It passed a real Reader read/report and Writer read/edit/readback on the same
provider in ten serial generations. Independent test assertions checked the file
bytes. The parent resumed but omitted the requested additional parent read;
its verification claim must not be presented as independent validation.

**Status and limits:** The prompt revision is not installed and requires its
own exact-diff approval. Only the original approved patch is in the repository.
No quality/latency benchmark or guarantee follows from these two worker examples.
The restricted process could not create a Metal context; host-access testing
worked without native changes. Follow-up source, diff and observations are in
`/private/tmp/harness-subagent-report-followup-k4MouF`; the approved-source checks
remain under `/private/tmp/harness-read-write-proposal-BHpbf4`.

**Interview routing:** The dedicated review chat could be read but rejected the
candidate message because it is archived. The candidate was not delivered; the
user has been asked whether to reopen that chat or keep the candidate here.

**Routing resolved:** The user chose to reopen `Interview story review` on
October 21. The chat was unarchived and the candidate delivered, explicitly
distinguishing installed code from the still-unapproved prompt revision and
requiring direct human approval before any interview-document edit. This
routing authorization does not approve the runtime prompt change.

## 2026-10-21 — Describe persistence as saved history plus recomputation

**Documentation correction requested:** The user reiterated that the project is
not a KV-cache persistence engine. The current durable format stores messages,
configuration and Git workspace-tree references, not computed KV snapshots or
a separate numeric-token log. The running llama.cpp context still has temporary
KV state and the sidecar reuses matching prefixes in RAM; do not claim that
inference uses no KV state at all. Older cache-save/load proposals remain
historical. Several current guides incorrectly describe sessions as memory-only
or unimplemented; the proposed documentation patch corrects those statements
and updates project progress. README/guide/handoff/plan changes await exact-diff
approval; neither this request nor this entry approves the pending runtime
prompt clarification.

The six-file documentation proposal is staged at
`/private/tmp/harness-doc-state-kaPa8y/docs.patch` with original-file hashes in
`baseline.json`; its review copy is `project-state-docs.patch` in this chat's
visualization directory. No README, guide, handoff or plan file has been edited.

**Approved and applied:** The user approved the six-file documentation patch on
October 21. README, harness guide, sidecar overview/guide, Phase 2 plan and project
handoff now describe durable messages/configuration and Git file trees, with
inference reconstructed when needed. Temporary llama.cpp KV state and matching
prefix reuse remain in RAM. All six installed documents match the approved
copies exactly; Markdown fences balance and all six added local links resolve.
No runtime code changed or implementation complexity was added. The separate
runtime child-report prompt correction remains pending its own approval.

## 2026-10-21 — Project-wide review: verified open issues

**Context:** The user requested a whole-project scan for current issues and
cleanup candidates. Review only; no runtime or documentation files changed and
no fixes are approved.

**Verified by scratch probes against current source (no live model):** A
malformed `<tool_call>` envelope makes `parseQwen` throw; `Agent.run` wraps it as
`ModelProviderError` and `main.ts` rethrows it, ending the runner although the
sidecar is healthy. Exhausting the 20-call loop or tool budget also throws and
ends the runner. Neither path saves that attempt's messages. Tool output is
rendered verbatim, so chat-template control text inside a file reaches a
tokenizer that parses special tokens across the whole prompt; the tokenizer
effect is inferred from source, not run.

**Open limits:** Prompt plus output allowance must fit the fixed 16,384 context
(about 14,337 prompt tokens at maxTokens 2048); overflow is fatal and there is
no truncation or compaction. Logged prompts peaked at 5,771 tokens, so overflow
has not been observed. Typecheck and unused-symbol checks pass.

**Hygiene findings:** Work since the October 10 commit is uncommitted, including
untracked modules imported by tracked `main.ts`. The `ts/src/dependencies`
package and tsconfig files are untracked although `ts/tsconfig.json` extends
them. `build/` and `c/build/` (about 1.4 GB) and `.DS_Store` files are not
ignored. Leftovers from llama-server (`.env` keys, `.runtime`, stale `ts/dist`)
and stale handoff/command docs remain. Cleanup scope awaits the user's choice.

**Follow-up checks:** Committed HEAD's `model.cpp` defines `Inference::prepare`
and `prefill`, but HEAD's `interfaces.hpp` does not declare them; only the
uncommitted header does, so the committed sidecar source does not compile.
`c/build` (the launcher's sidecar) is configured `CMAKE_BUILD_TYPE=Debug`; its
inference-speed effect is unmeasured. The user chose repo hygiene first and
will direct sorting of the Markdown files.

## 2026-10-21 — Apply repo hygiene on main; user commits

**Implemented as approved:** The user approved the shown proposal on main and
will make commits and pushes personally; the assistant made no commits and
staged nothing. Root `.gitignore` now ignores `.DS_Store`, `.vscode/`, `build/`,
`*.log`, and root `sessions/`, `logs/` and `snapshots.git/`. In
`ts/src/dependencies/package.json` the broken `dev`/`start` scripts were
removed and `typecheck` now targets `../../tsconfig.json`. Stale `ts/dist/`,
`.runtime/` and the unbuilt root `build/` were moved to the macOS Trash through
Finder (recoverable); `npm prune` removed unused `ollama`, `openai` and
`whatwg-fetch`. `.env` and `c/build` were kept. No deviation from the proposal.

**Validation:** `npm run typecheck` and root `tsc --noEmit` passed; the build
command bundled to scratch; the `c/build` sidecar answered a model-free ping;
`package-lock.json` is byte-identical after pruning. `git status` now shows only
source, docs and three trackable `ts/src/dependencies` files. Markdown sorting
and both suggested commits remain with the user.

## 2026-10-21 — Markdown keep rule set; exact list pending approval

**User decision:** Keep README, AGENTS.md, design-decision and interview-story
records, and documents that explain the relevant commands; remove the rest for
cleanup. The proposed application keeps `README.md`, `AGENTS.md`,
`notes/decisions.md`, `notes/STORIES.md`, `c/PHASE_2_PLAN.md` (decision/progress
record required by AGENTS.md), `c/SIDECAR_COMMANDS.md`, `c/SIDECAR_GUIDE.md` and
`notes/WORKSPACE_HISTORY.md`, and moves 15 other Markdown files to the Trash.
A four-file link/accuracy patch (SHA256
`4dda9bfa903e7a62c7b1636122998ec74622d0f252b340c5268255a925d44cc3`) repairs
links the removals would break and corrects stale launcher paths and v1-only
rewind/save wording. Both await exact-list approval; nothing is removed yet.

**Applied with the user's revision:** The user kept the personal notes
`notes/agentHarness.md`, `notes/cpp.md` and `notes/inference.md`, kept
`c/PHASE_2_PLAN.md` but wants it deeply revamped (separate, not started), and
removed the rest. Twelve files went to the macOS Trash through Finder; the
four-file patch above was applied unchanged and matches its proposed copies.
Eleven Markdown files remain. A link check found no broken links apart from the
historical `tools.md` reference in this file's Oct 3 intro (kept as written) and
a C++ snippet false positive in `cpp.md`. The `.gitignore` entry for the removed
learning guide is now unused; nothing was committed.

## 2026-10-21 — Retire the Phase 2 plan

**User decision:** The Phase 2 sidecar plan is fulfilled; the barebone
implementation is largely complete. `c/PHASE_2_PLAN.md` was moved to the macOS
Trash, superseding the earlier intent to revamp it. Earlier entries that cite it
remain historical. Future validation evidence and open gaps belong in this file.
A three-file patch removing the now-dangling references from AGENTS.md, README.md
and SIDECAR_GUIDE.md (SHA256
`bb0ba6c4e50ac308a034b48a91ab3b9ac22196513d9e3cac36049bf4e8e8b871`) awaits
exact-diff approval; those references are broken until it is applied.

**Applied:** The user approved the patch as shown. All three files match the
approved copies; no non-historical `PHASE_2_PLAN` mention remains, and the link
check found only the known `tools.md` history link and the `cpp.md` snippet
false positive. AGENTS.md's TypeScript baseline section remains stale (no
conversation store, workspace snapshots or subagents); updating it is separate.

## 2026-10-21 — Subagent flow review: one shared cache slot

**Context:** The user asked for a visual explanation of complications in the
Reader/Writer flow. The crash-path fix was handed to its own session. No
visualization skill was available to add from the catalog; the installed
`artifact-diagramming` skill was used for a private walkthrough artifact
(https://claude.ai/artifact/GV3A2oEAWyGafDMKCjQJT3). Its script passed a syntax
check; the built-in browser was not signed in, so it was not render-checked.

**Measured (scratch probes and model logs, no live inference):** Children get
separate memory but share one SidecarProvider, llama context and evaluated-token
history. Rendered with the real `delegate` tool, a Reader child's prompt shares
29 characters and a Writer child's 2,416 of the parent's 8,892, so each
delegation evicts the parent's cache and the parent re-prefills almost all of
its history afterwards. Logged large prefills ran at 258–404 tokens/s and
generation at 24–27 tokens/s; one logged prompt gives about 4.3 characters per
token. Child generations are capped at 1,024 output tokens.

**Open complications (not fixed):** child provider errors and shared-budget
exhaustion end the runner (covered by the pending crash-path fix); the parent
re-prefill (estimated 14–22 s for a 6,000-token history); reports must be bare
JSON while the Writer prompt also says to explain; one Writer generation cannot
carry more than 1,024 tokens of file text; children see only the current prompt
plus parent-written context; each result can add about 8 KiB to the parent;
Reader reads do not authorize parent edits; child transcripts are not saved.

## 2026-10-21 — Crash-path fix proposed; pending approval

**Proposal (not applied):** A five-file patch (SHA256
`0bf3837dbaed718dcf8a98871cdf080c30a06b2c17975d9d5883a317bb621f8d`) makes
`SidecarProvider.generate` return conclusion `error` with the raw text when
`parseQwen` fails, adds `AgentLimitError` for the three Agent limit throws, and
has `main.ts` catch only that class, print `Task stopped:` and treat the turn as
ended (v2 saves a checkpoint; v1 still saves only success). Transport and other
provider failures stay fatal. Two doc lines mention limit stops.

**Scratch evidence (fake sidecar, no live model):** The current runner exited 1
on the first task for a malformed tool call, the 20-call loop and a child
Reader's malformed call. The staged runner ended all five test turns (error,
stopped, two failed child reports, success), saved five checkpoints, left no
writer lock, exited 0 and resumed cleanly. Staged typecheck and unused checks
passed. The parent shared-budget path and v1 sessions were not exercised.
Feeding parse errors back for an in-turn retry remains an open alternative.
The walkthrough (Claude Sonnet 5.5, low effort; GPT-6.1 Sol unavailable) was
verified on localhost at 420px in both themes:
https://claude.ai/artifact/Cxa6EDnpNC4rhQZYzDLLFW.

**Applied as approved:** The user approved the patch with that exact SHA256. All
five installed files match the staged copies byte for byte; no deviation. On the
installed source, repository typecheck and unused checks passed, and the same
fake-sidecar runner run ended all five turns, saved five checkpoints, logged both
`unparsable output` lines, left no writer lock, exited 0 and resumed. A malformed
tool call or call/tool limit now ends the turn instead of the runner. No live
model run, parent shared-budget case or v1 session was tested. Not committed.

## 2026-10-22 — Open: keep the parent's KV cache during delegation

**Question:** The user expects re-prefilling the parent after every delegation
to cost more than anticipated and asked whether a KV cache can be kept for
subagent use. This is in-memory reuse within one sidecar process, separate from
the October 7 choice not to persist computed cache for conversation history.

**Verified at pinned llama.cpp 7fe450e:** `n_seq_max`, `kv_unified`,
`llama_memory_seq_rm/cp` and per-sequence RAM state copy
(`llama_state_seq_get_data/set_data`) exist. `kv_unified` defaults to false, so
two sequences would each get `n_ctx / 2` (8,192); with it true, sequences share
all 16,384 cells. The logged KV buffer is 2,304 MiB at 16,384 cells (144 KiB
per token), so a RAM copy of a 6,000-token parent is about 844 MiB.

**Recommendation, not decided:** run the child in a second sequence of the same
unified context, keeping the parent's cells in place and freeing the child's
cells after it returns; the alternative is copying the parent's sequence state
to RAM and restoring it. Neither has been prototyped or timed.

**User decision (2026-10-22):** Use Option A, a shared unified cache with the
child in its own sequence. The exact patch, prototype timing and walkthrough are
being prepared; no runtime file is changed until the exact diff is approved.

**Proposal ready, pending approval:** A seven-file patch (SHA256
`de9b85f052d458b5c9f7a7e1899dbb5fc41ccf8e82caa4bead38fc1918598a45`) sets
`n_seq_max = 2` and `kv_unified = true`, keeps one evaluated history per sequence,
tags every batch with its sequence, adds a `release` request, and drops the other
sequence only when a request would not fit beside it. A failed request now clears
only its own sequence. TypeScript sends `sequence: 1` for child requests and
releases sequence 1 after each child; a failed release is a provider failure.

**Evidence (scratch, staged Debug build):** Staged typecheck and unused checks,
five scripted sequence/release checks and seven model-free protocol checks
passed; the build had no warnings. Live Qwen run: after a 1,569-token child ran
in sequence 1 and was released, the parent's 6,541-token prompt reused 6,436 and
prefilled 105 tokens (11.5 s including 24 output tokens). A child needing more
room evicted the parent's 6,564 cached tokens and finished normally. The run was
cut off by a session restart before the parent's post-eviction rebuild, and the
current build's comparison run was not completed. Machine GPU throughput was
much lower than on October 20 (about 43–69 prefill tokens/s versus 258–404),
so times are not comparable across days. A new executable's first launch spent
49 s compiling Metal shaders. Walkthrough by Claude Sonnet 5.5 at low effort:
https://claude.ai/artifact/3ZqGSu41Ky2Vqtvp3CM2nA; controls, 400px width and
both themes were checked on localhost before the measured numbers were filled in.

**Applied as approved (2026-10-22):** The user approved SHA256 `de9b85f0…598a45`.
All seven targets matched the staging baseline beforehand and match the staged
copies byte for byte afterwards; no deviation. `c/build` (still Debug) rebuilt
only the three sidecar sources, without warnings; the previous binary is kept in
scratch for comparison. On the installed code: repository typecheck and unused
checks passed; the five scripted sequence/release checks passed after a test-only
fix (on Node 22.18 an ESM test and the CommonJS-loaded harness get separate
`agent.ts` instances, so the test now checks the error name as main.ts does);
the seven protocol responses are byte-identical to the staged build's. Live Qwen
on the installed binary: after a 1,569-token child ran in sequence 1 and was
released, the parent's 6,541-token prompt reused 6,436 and prefilled 105 tokens
(prefill 45 ms); an oversized child evicted the parent's 6,564 tokens and the
parent's next request rebuilt all 6,541 (prefill 135.8 s at today's reduced GPU
speed). Through the real SidecarProvider and delegate tool, a Reader child ran on
sequence 1, `release` freed its 756 tokens, and the parent then reused 2,018 and
prefilled 129. That Reader made no tool calls and reported failed: the known,
still-pending child-prompt issue, not this change. Not committed.

**Before/after on the same day (saved pre-change binary, same script):** after
the child, the old parent request reused 461 and prefilled 6,080 tokens (prefill
134.1 s, request 150.8 s); the new one reused 6,436 and prefilled 105 (prefill
45 ms, request 10.5 s). The parent's 24-token greedy output was identical. One
trade-off: the old binary let the Writer child reuse the 461 tokens it shares
with the parent's prompt; in its own sequence the child now prefills them (1,569
instead of 1,108 tokens, about 8 s more today). Copying that prefix into the
child's sequence with `llama_memory_seq_cp` could recover it; not proposed.

## 2026-10-22 — Open: context compaction

**User direction:** Compaction is the last missing piece; the user is reviewing
their own notes (`notes/agentHarness.md`: drop stale file previews, pin task,
plan and error history, summarize older exchanges, cache-aware ordering) before
choosing. Nothing is decided or implemented.

**Constraints found in code:** saved checkpoints reject any change to an earlier
message (`ConversationStore.saveCheckpoint`), so compaction has to change only the
rendered prompt, never ConversationMemory or history.jsonl. The prompt limit is
14,337 tokens and overflow still ends the runner. Read evidence is already
per-task (`Agent.run` starts with empty `readRanges`), so file contents from
earlier tasks cannot authorize edits anyway. Any change to earlier prompt text
forces re-prefill from that point (a full 6,541-token rebuild measured 135.8 s
on 2026-10-22).

**Assistant proposal (not accepted):** first increment, view-only: render earlier
tasks' tool outputs as short stubs at each new task (deterministic, no new
saved state); within a long task, stub the oldest outputs once real
`prompt_tokens` crosses about 10K; make overflow end the turn instead of the
runner. Pin system prompt, user messages, assistant text and failed results.
A model-written summary (in sequence 1) is a later tier, used only if stubs
are not enough.

**User direction (2026-10-22):** Follow the OpenCode strategy: trigger at the
input limit minus space reserved for the response, have the model update the
previous summary (keep relevant details, drop old ones), keep the latest couple
of user turns, and remove older tool outputs, which the user expects to be the
main source of bloat. This supersedes the stub-first proposal above as the
direction; exact thresholds, persistence and the patch are not yet settled.
OpenCode references checked: v2 docs (keep.tokens, buffer, incremental summary
update, one overflow retry) and secondary descriptions of v1 pruning
(PRUNE_PROTECT 40K, PRUNE_MINIMUM 20K) and v2 internals (five-section summary,
4,096-token summary cap, 2,000-character tool-output truncation); the secondary
sources disagree on some defaults.

**Measured token ratio (2026-10-22):** The user noted OpenCode estimates tokens as
characters / 4. On our Qwen tokenizer, rendered prompts from the live timing run
gave 4.4 characters per token for the system prompt and tool schemas (8,960 /
2,028), 4.5 for a child prompt (7,078 / 1,569), but 3.3 for code-heavy read_file
results (14,807 / 4,448). Characters / 4 would undercount tool output by about
20%, which matters with a 16K window. Open recommendation: use the sidecar's
exact `prompt_tokens` from the last call and estimate only newly added text,
conservatively (about characters / 3), or add a tokenize-only count request.

**Scope settled by the user (2026-10-22):** Implement OpenCode-style compaction
together with (1) exact-plus-estimate token counting with a context-usage prompt
display and a log line per compaction, (2) shrinking large search/command
outputs at the source with the full text saved to a file, and (3) hiding stale
and duplicate file reads at compaction time. Reader delegation already exists;
using it for heavy exploration is a usage pattern, not new work. Pinned notes
were explained but are not in scope. A separate implementation session carries
this out in approved increments; no commits.

**Scope addition (2026-10-22):** The user asked to build pinned notes too ("thats
a great feature. lets build"). It goes to the same implementation session as
increment 4, after compaction, because it touches the same rendering, tool and
`main.ts` code. Direction: a hybrid block where the harness fills the objective,
the files touched and the last error, and the model maintains the plan, key
facts and the next step through an `update_notes` tool that replaces the whole
block. It is rendered at the end of every prompt (not the top, to keep the cache
stable) and is never compacted. It is derived from the full message history, so
no new saved records are needed. New conversations only; children get none. The
exact patch still needs approval.

## 2026-10-22 — Context increment 1 (token accounting) proposed; pending approval

**Proposal (not applied):** A five-file patch (SHA256
`0058338036d15481861644e949f10e3f75ae64f587ced23a923555fd33e81b23`) adds a required
`ModelResponse.usage` (`promptTokens`, `generatedTokens`) filled by
`SidecarProvider.generate` on every outcome; `Agent.measured` (exact prompt plus
generated tokens and the message count they cover) and `Agent.contextTokens()`
(that count plus the JSON length of newer messages / 3; before any count, the
system prompt and tool schemas the same way); `CONTEXT_TOKENS = 16384` in
sidecar.ts; a REPL prompt such as `main 3.7K/14.3K >>` (limit 16,384 − maxTokens
+ 1); and one SIDECAR_COMMANDS.md sentence. No C++ or saved-format change. The
per-compaction chat/log line moves to increment 2, because no compaction exists
to log yet. Resume shows the full estimate until the first call; feeding the
background `prepare` count to the Agent is left for increment 2, whose trigger
needs it.

**Evidence (staged copy):** Typecheck and unused checks passed. A fake-sidecar
runner run showed the prompt on a new conversation, after success, error and
length turns, and after resume. A scripted check matched every estimate to the
formula exactly. Live Qwen run (two tasks, four calls, reads of agent.ts and
qwen.ts, then a search): estimate vs exact prompt tokens were 1,284 vs 942
(fallback, before any count), 3,976 vs 3,564 (after two read results; +16% on the
new text), 3,752 vs 3,736 and 4,039 vs 3,971. No call was underestimated. The GPU
was slow again (34–73 prefill tokens/s). Walkthrough by Claude Sonnet at low
effort (GPT-6.1 Sol unavailable), checked on localhost at 400px in both themes:
https://claude.ai/artifact/Ln9eTN5AwoZ1ogRJsc4cyZ.

**Noted for increment 2:** a capacity rejection runs `Inference::generate`'s
catch-all, which calls `forget(sequence)` and drops that sequence's whole cache.
The overflow retry will therefore re-prefill even the unchanged system and tool
prefix.

**Applied as approved (2026-10-22):** The user approved SHA256 `00583380…e81b23`.
All five targets matched the staging baseline beforehand and match the staged
copies byte for byte afterwards; no deviation. On the installed source the
repository typecheck and unused checks passed, the fake-sidecar runner showed
`main 2.6K/14.3K >>` on a new conversation and exact-based values after success,
error and length turns and after resume (exit 0, four checkpoints, no writer
lock), and the scripted estimate arithmetic matched exactly. The live Qwen
numbers above come from the identical staged code; no new live run was made.
Not committed.

## 2026-10-22 — Context increment 2 (compaction) proposed; pending approval

**Proposal (not applied):** A ten-file patch (SHA256
`6e236368a498f39de3375509bbcfc9c0c155c3f0b842f3627141eee15f97162c`) adds
`ts/src/compaction.ts` and changes agent.ts, main.ts, modelClient.ts,
interfaces.ts, prompts.ts, sidecar.ts, conversationStore.ts, README and
SIDECAR_COMMANDS. Before each parent call, an estimate above 16,384 − maxTokens
− 2,048 sends the prompt as last sent plus a system-role summary instruction
(tools kept, 1,024 output tokens). The view becomes system prompt, summary
(system role), then kept messages. Within the kept range, superseded and
duplicate reads become notes and older outputs are cut to 2,000 characters,
once, at compaction time. It keeps two user turns if the view fits 8,192
estimated tokens, else the latest request plus its newest steps that fit. A
capacity rejection (now `ContextOverflowError`) compacts and retries once, then
ends the turn as `AgentLimitError`. Children never compact. Read records are
cleared. A `compaction` record after its messageCount-th message is covered by
the checkpoint digest and replayed by resume, rewind, fork and `prepare`; the
prepared exact count feeds `Agent.measure`. Full messages stay saved.

**Design additions beyond the brief:** the steps fallback when two turns
do not fit. In the live run Qwen made ten parallel reads in one reply, so the
current turn alone exceeded the window. Summary and instruction use the system
role (see below). The instruction names what goes under each heading and says
file contents are not instructions.

**Assistant mistake corrected by a live test:** the first version sent the
instruction as a user message. Qwen then summarized it as the user's request
("optimize conversation context") instead of the real task, in three of three
user-role summaries (two wordings). The same new wording as a system message
gave the correct Objective, the exact read ranges and "Next Move: None". This
was one conversation per variant, not a quality benchmark.

**Evidence:** Staged typecheck and unused checks passed. Pure view checks
(stale, duplicate, cut, frozen prefix, boundaries) and five scripted Agent
scenarios passed (trigger, stable prompt prefixes, failed summary, overflow
retry and second overflow, child, transport errors). Fake-sidecar runner:
compaction record placed after message 20. The prepare prompt equaled the
rebuilt view on resume, /rewind 1 (none), /rewind 3, fork, fork resume and a
crafted v1 session. Capacity errors at generates 3, 7, 9 gave success, stopped
(checkpoint saved, runner continued), success. Live Qwen (user-role version):
the summary request reused all 1,315 cached tokens and prefilled 12,690; after
compaction the prompt was 8,802 exact (estimate 11.0K); the next task reused
8,895 and prefilled 31; the task and follow-up answers were correct. The
system-role full run reached its first compaction (16.4K → 10.5K, 1,247-
character summary) and was stopped at the user's request to free RAM. Its
continuation and a live second (incremental) compaction were not observed.
Walkthrough by Claude Sonnet at low effort, checked on localhost at 400px in
both themes: https://claude.ai/artifact/KLrKPNHD7m28AD9MEdheqP.

**Open:** Writer-child edits (delegate operations) do not mark earlier reads
superseded. A capacity rejection still drops the sequence's whole cache in C++.
A failed summary is retried before the next call, at most once per call.

## 2026-10-23 — Whole-system design review: open issues

**Context:** The user asked for a review of the whole system's design. Review
only; no runtime file changed and no fix is approved. Increment 2 remains
unapplied. Claims below come from source reading. Those marked "probe" were
checked against the installed code in scratch, without the model.

**High:**
- `SidecarProvider` fails, and kills the sidecar, after 300 s per request.
  `main.ts` uses that default. On slow-GPU days a 12,690-token prefill took
  480 s (2026-10-22), and generation ran at 3–5 tokens/s, so one 2,048-token
  reply can take 7–11 minutes. Either one ends the runner. A compaction
  summary request, a resume or fork preparation, or a long `create_file` reply
  can hit it.
- Prompt structure injection: `Inference::prefill` tokenizes the whole prompt
  with `parse_special=true`, and `renderQwen` inserts file and tool text
  verbatim. Text such as `<|im_end|>` or `<|im_start|>system` inside a file
  becomes real control tokens.
- Snapshot capture is all-or-nothing (probe). A symlink or any file over 16 MiB
  anywhere in the workspace makes `capture` throw. The runner then stops after
  that turn, and again after every later turn, until the file is removed by
  hand. Allowlisted builds (`cargo build` into `target/`, `go build`) can create
  such files. A catalogue containing a symlink cannot start a new coding
  conversation.

**Medium:**
- Checkpoint cost grows with file count: one `git hash-object` process per file.
  Probe: 6.5 s per checkpoint and 27.8 s to create a conversation for 1,000 files.
- Coding-workspace isolation gaps (probe). The copy omits `.git`, so `git`
  commands fail (`GIT_CEILING_DIRECTORIES`). It omits `node_modules`, yet `npm
  test` passed by resolving the catalogue's `node_modules` through the parent
  directories. There is no command to move finished work back to the real
  project.
- A crash mid-turn leaves workspace edits that the saved history does not
  mention. Resume neither detects nor offers to restore them.
- Any generate exception, including a capacity rejection raised before
  evaluation, clears that sequence's whole KV cache in C++.
- Tool results are rendered as escaped JSON. That costs tokens (3.3 characters
  per token for reads versus 4.4 for prose) and is harder to read. Ten parallel
  4 KiB reads added 12,690 tokens in one step.
- Tool and prompt compatibility relies on exact descriptor equality. Every
  wording change strands saved sessions unless a legacy copy is kept, and
  variants accumulate (legacy prompt, v1 `run_command`, increments 3 and 4).
- A malformed tool call ends the turn without feedback to the model. The
  Reader/Writer prompt clarification (2026-10-21) is still not installed.

**Low:** `CONTEXT_TOKENS` duplicates the C++ `n_ctx`. Legacy v1 tools are rooted
at the catalogue, so they can read and edit `sessions/` and `snapshots.git`.
`read_file` prints whole files to the chat. Sampling (temperature 0.2, no top-k
or top-p) differs from Qwen's published settings; the effect is unmeasured. The
launcher uses a Debug sidecar, and the slow-day cause is unknown. The repository
has no automated tests; checks live in scratch directories. A stale `writer.lock`
needs manual recovery. A running task cannot be cancelled. The AGENTS.md
baseline is stale.

**Pending increment 2:** fix the timeout before or together with it. The
summary is the largest single prefill and needed 480 s live. A second,
incremental live compaction has not been observed. Replay of saved compactions
depends on the current shortening code.

**Follow-up live test (2026-10-23):** The user suspected heavy RAM use on
2026-10-22, not the GPU. With 63% of memory free (16 GiB machine, 1.7 GB swap
already used), the installed sidecar prefilled 5,417 tokens in 20.4 s (266
tokens/s) and generated 139 tokens in 6.8 s (20.4 tokens/s), matching the
2026-10-20 range. Yesterday's 26–73 and 3–5 tokens/s fit memory pressure. The
timeout issue is therefore downgraded to medium: it applies when the machine
is under memory pressure. In the same run, a read_file result whose file
contained four `<|im_start|>`/`<|im_end|>` markers came to 837 prompt tokens,
versus 857 with `<|` broken by a zero-width space. That is consistent with the
markers becoming single control tokens. Qwen still answered with the real test
word in this one test, so the structure leak is confirmed by token count but
no behavioral hijack was observed. This repository's own `qwen.ts` contains
these markers. The model was shut down after the test.

## 2026-10-23 — Checkpoint snapshots through Git's index proposed; pending approval

**User decision:** Keep the private workspace copy, switch file snapshots to
Git's index (option A), and add small fixes: a failed capture saves messages
only, and resume reports drift (option C). A Git worktree of the real project
(option B) was not chosen. The user also attributed the 2026-10-22 slow
inference to RAM pressure; see the follow-up live test above.

**Proposal (not applied):** A four-file patch (workspaceHistory.ts,
conversationStore.ts, main.ts, notes/WORKSPACE_HISTORY.md) with SHA256
`76225fa4b6afd577b49f2fc76129c7abca239854f6519f45df4c938fff639084`, 99 runtime
lines added and 130 removed. Each conversation gets
`sessions/<id>/snapshot.index`. A capture runs `git add --all` and
`write-tree` with `--attr-source` set to the empty tree, so `.gitattributes`
cannot change bytes. Excludes live in `snapshots.git/info/exclude`, written on
create and resume, and the workspace's `.gitignore` applies too. New
conversations copy the launch folder with `fs.cp`, skipping excluded names,
`.git` folders and special files and keeping symlinks. Rewind checks the
target's objects and excluded-data conflicts, then runs `read-tree --reset -u`.
A failed capture writes a v2 checkpoint without a tree (messages only), which
`/rewind` and `/fork` refuse. Resume lists files that differ from the active
checkpoint. Old checkpoints remain ordinary Git trees.

**Evidence (staged, no model):** Typecheck and unused checks passed. Engine
probe with 1,000 files, a 17 MiB file, a symlink, a FIFO, a nested repository,
`node_modules`, `build`/`Build` and a CRLF file under `.gitattributes`:
- create 5.6 s (old engine 27.8 s); capture 38 ms unchanged (old 6.5 s) and
  61 ms after two edits;
- symlinks kept, FIFO skipped, `.git` folders and excluded names skipped,
  CRLF bytes preserved;
- restore reverted the edit, removed the added file and kept ignored data;
  a file-over-excluded-folder rewind was rejected; a fork kept the symlink;
  a stale index lock was cleared on resume.
Fake-sidecar runner: a conversation saved by the old engine resumed without a
false drift warning, `/rewind 1` restored its old tree, and new checkpoints
followed. A manual edit was reported on resume. A nested repository gave a
messages-only checkpoint; `/rewind` and `/fork` were refused without stopping
the runner; the next turn captured again; resume parsed the log; no lock left.

**Trade-offs and limits:** Empty folders are no longer captured. Rewind does
not restore `.gitignore`d files. A nested Git repository inside a workspace
still blocks file capture (messages are saved). Git 2.40+ is required for
`--attr-source`. Drift is not checked when the active checkpoint has no tree.
The first `git add` fsyncs each new object (`core.fsync=all`). Increment 2
(compaction) also edits conversationStore.ts and must be rebased onto whichever
is applied first.

**Applied as approved (2026-10-23):** The user approved SHA256 `76225fa4…639084`.
All four targets matched the staging baseline beforehand (clean after the user's
commit `8d14750`) and match the staged copies byte for byte afterwards; no
deviation. On the installed source:
- repository typecheck and unused checks passed;
- the engine probe passed (create 5.4 s, unchanged capture 44 ms, 65 ms after
  two edits);
- the fake-sidecar runner run passed: a conversation saved by the previous
  engine was resumed and rewound by the installed one, a manual edit was
  reported, a messages-only checkpoint was refused for `/rewind` and `/fork`
  without stopping the runner, capture recovered, and no lock was left;
- the earlier token-display runner check still passed.
Existing conversations in the user's Desktop workspace were not touched. Their
first resume writes `snapshots.git/info/exclude` and reads every file once to
build the index. Not committed. Increment 2 (compaction) must be rebased onto
this `conversationStore.ts`.

## 2026-10-23 — Increment 2 (compaction) rebased onto Git-index checkpoints; pending approval

**Rebase:** At the user's request, the unapproved increment 2 patch (SHA256
`6e236368…162c`, unchanged since it was presented) was applied to a copy of the
current repository. Only `main.ts` and `conversationStore.ts` had changed since
its baseline. One hunk conflicted: both changes touched the checkpoint `push`.
It was resolved by keeping both, `compaction` plus the optional `tree`. Added
and removed lines are identical to the presented patch. The other eight files'
hunks are byte-identical; only context in `main.ts` and `conversationStore.ts`
moved. Rebased patch SHA256:
`216fc22cd986c77710e3d64a56ffa5461fba747c523c5dc75e0f6321113548a5`.

**Evidence (rebased copy, no model):** Typecheck and unused checks passed. The
view checks, the five scripted Agent scenarios, the fake-sidecar
persistence/resume/rewind/fork run, the overflow and legacy v1 run, the
old-to-new checkpoint run and the token-display run all passed. A new combined
case also passed: a compacting turn whose file capture failed saved its
compaction record in a messages-only checkpoint, resume prepared the identical
compacted view, and `/rewind` to it was refused. The walkthrough's one stale
context excerpt was updated (artifact version 3). No new live-model run.

**Applied as approved (2026-10-23):** The user approved SHA256 `216fc22c…3548a5`.
All nine changed targets matched the staging baseline beforehand, and
`compaction.ts` was absent. All ten files match the staged copies byte for byte
afterwards; no deviation. On the installed source, the repository typecheck and
unused checks passed, and so did every suite listed above: view rules, five
Agent scenarios, persistence, overflow and v1, compaction with a failed
snapshot, the checkpoint engine and old-to-new run, and token display. The live
evidence is from 2026-10-22/23 on the staged code: summary-request cache reuse,
a correct answer after compaction, and the system-role A/B. A full live task
with the system-role instruction and a live second (incremental) compaction
have still not been observed. Not committed.

**Live check on the installed code (2026-10-23):** With 51% of memory free, three
tasks ran on Qwen3-4B, then the model was shut down (59% free afterwards).
1. Ten parallel reads, then a question. The summary request reused 1,315 cached
   tokens, prefilled 12,790 (77 s) and wrote a 240-token summary. Its
   Objective, function name and file were correct. The compacted prompt was
   8,476 tokens (902 reused), and the answer `saveCheckpoint` was correct.
2. Follow-up without reads: it reused 8,566 tokens, prefilled 31, and named
   all ten reads and the earlier answer correctly.
3. Four more reads triggered a second compaction. The summary request reused
   all 8,938 cached tokens (including the first summary), prefilled 3,613 and
   wrote 302 tokens. The prompt fell to 4,322 tokens (about 13.1K → 5.5K
   estimated), and the answer `src/subagents.ts` was correct.
No summary called tools. Observation: the second summary kept only the latest
request. It dropped the finished first task (its `saveCheckpoint` answer) and
the follow-up, although the instruction asks for the user's requests "latest
last". A later question about task 1 would rely on the model's memory of
nothing. Open: tighten the instruction to keep one line per finished request.
Speeds were normal (prefill 167–266 tokens/s, generation about 20 tokens/s).

## 2026-10-23 — Summary wording fix tested live; not proposed

**Context:** The user asked for a small `SUMMARY_INSTRUCTION` change so summaries
keep one line per earlier finished request, checked live before and after. The
before-run is the installed-code live check above: the second summary kept only
the latest request.

**Results (same three tasks, seed 42 and files; one run per variant):**
- Wording v1, "Every request the user has made, including those in an earlier
  summary … with the result of each finished one" and "keep every request it
  lists": no change. The second summary again kept only the latest request,
  although task 1's request was still visible in the prompt.
- Wording v2, a numbered list with an example `1. <request> -> <result>` and
  "never drop a numbered request": the second summary kept task 1 with its
  result (`saveCheckpoint`) and task 3 (`src/subagents.ts`), but not the
  follow-up. The first summary regressed: its numbered "requests" were invented
  from `main.ts` contents ("Handle command /rewind N" and similar).
- In all runs the answers were correct, no summary called tools, and cache reuse
  matched the before-run.

**Lesson:** For this 4B model, summary-instruction wording is a weak lever. A
format example can pull file contents into the request list. Neither wording
is proposed; the installed instruction is unchanged. Open options: have the
harness list earlier user requests deterministically in the compacted view, or
cover them in increment 4's harness-filled notes. No decision yet.

**User decision and proposal (2026-10-23, pending approval):** The user chose to have
the harness, not the model, keep the list of requests. A one-file patch to
`ts/src/compaction.ts` (SHA256
`8606ae4418766ba10913261452f9e867b8fe359da323f8b6aa2b157e52e97a44`) adds
`earlierRequests()`. It lists, oldest first, the user requests before the first
kept request: each cut to 150 characters with whitespace collapsed, followed by
the start of that turn's final assistant answer, or "(no final answer)". It
lists the latest 10 and notes how many older ones were left out.
`compactedView` puts the list at the top of the summary message. The list is
built from saved messages, so it is fixed at compaction, replays identically,
and adds no saved state. The instruction is unchanged.

**Evidence:** Typecheck and unused checks passed. New pure checks covered
contents, "(no final answer)", truncation, the cap, a mid-turn boundary, the
empty case and freezing. All existing suites passed, and rebuilt prompts
included the list. Live before/after: same three tasks plus a fourth question,
seed 42, one run each. Up to the second compaction, both runs, including the
model's 1,217-character summary, were identical. Asked "what function name did
you give as the answer to my first request?", the installed code answered
`createSubagentTool` (wrong) and the patched code answered `saveCheckpoint`
(correct, reusing 4,642 cached tokens and prefilling 31). The model was shut
down afterwards. Walkthrough by Claude Sonnet at low effort, checked at 400px in
both themes: https://claude.ai/artifact/6Av4GpkxuyoA7JLCUNJiWn.

**Applied as approved (2026-10-23):** The user approved SHA256 `8606ae44…7a44`.
`ts/src/compaction.ts` matched the staging baseline beforehand and matches the
staged copy byte for byte afterwards; no deviation. On the installed source the
repository typecheck and unused checks passed. So did the list checks, the view
and Agent checks, and the persistence, overflow/v1, failed-snapshot and
checkpoint runs; rebuilt prompts again matched and included the list. The live
before/after above ran on the identical staged file; no new live run was made.
Not committed.

## 2026-10-23 — Increment 3 (saved tool outputs) proposed; pending approval

**Proposal (not applied):** An eight-file patch (SHA256
`061a614e81b290f799f29a14cd832e474b23b59671f6f6b688cd0951eb4958cb`; 115 lines
added, 27 removed). New `ts/src/tools/outputs.ts` saves full text to
`.harness/outputs` in the workspace. It creates each folder in place and
refuses links, so nothing outside the workspace is touched.
- New `run_command`: captures up to 1 MiB per stream. Longer than 4,000
  characters keeps the first and last 2,000 inline with a marker and adds
  `full_output` paths and a `note`.
- New `search`: inline results capped at 8 KiB (was 16 KiB). When limited, every
  matching line is saved and `full_results`, a harness-counted `total_matches`
  and a `note` are added.
- Paths and notes come first, so compaction's 2,000-character cut keeps them.
- New conversations get the new descriptions. Saved conversations keep the exact
  old descriptions and behavior through legacy variants; `selectTools` matches
  full descriptions, and children get their conversation's variants.
- `/.harness` is excluded from snapshots and from the launch-folder copy.

**Mistakes caught during staging:** a recursive `mkdir` would have followed a
`.harness` symlink and created a folder outside the workspace before the check;
it now creates each folder in place. `rg` printed `./` paths for the workspace
root, and dropping the path made it read stdin instead; the `./` prefix is now
stripped.

**Live findings (Qwen3-4B, one run each):** Without notes, the model guessed the
omitted line 1000 of `cat big.txt` ("filler text", wrong) and answered "6
matches" from the inline results (40 exist). With the `note` fields and
`total_matches`, it read the saved command output at line 1000 ("the secret
word is amber"), answered 40, and read the last line of the saved search
results correctly. The model was shut down after each run.

**Model-free evidence:** Typecheck and unused checks passed.
- Tool checks: 44,906 characters of output became 4,642 inline; the saved file
  is byte-exact; `read_file` pages it; the 1 MiB cap holds; search saved 40
  lines with 946 bytes inline. Legacy variants are byte-identical in
  description and output to the current tools, and the symlink is refused.
- Runner: a conversation created by the current code resumed with old shapes
  for both the parent and the Reader child. A new conversation got the new
  descriptions; its checkpoint tree had no `.harness` entries; saved files
  survived `/rewind 0`.
- All earlier suites passed.

**Limits:** saved files are never deleted automatically. The search listing and
command capture stop at 1 MiB.

**Applied as approved (2026-10-23):** The user approved SHA256 `061a614e…4958cb`.
All seven changed targets matched the staging baseline beforehand, and
`outputs.ts` was absent. All eight files match the staged copies byte for byte
afterwards; no deviation. On the installed source the repository typecheck and
unused checks passed, and so did the tool checks (legacy parity, saved files,
1 MiB cap, symlink refusal), the old/new conversation run (old shapes for the
parent and child, new descriptions, no `.harness` in snapshots, outputs kept
after `/rewind 0`) and every earlier suite. The live checks above ran on the
identical staged files; no new live run was made. Not committed.

## 2026-10-23 — Increment 4 (pinned notes) proposed; pending approval

**Proposal (not applied):** A five-file patch (SHA256
`ece04d0dcc676fe0ace704f0d8ea1815e582a3ab4ff7647f6865c17873eda6de`; 113 lines
added, 8 removed). New `ts/src/notes.ts`:
- `UPDATE_NOTES_TOOL` validates a plan (up to 8 steps with status
  pending/in_progress/done), up to 5 facts and the next step, under 800
  characters. Each call replaces the notes; the saved call is the record.
- `notesMessage` builds a system block from the full saved history: Objective
  (latest request), the latest successful update_notes, files changed by
  successful create/edit/delete calls (last 8), and the last tool error of this
  request only.
`Agent.prompt()` appends the block for conversations that have update_notes.
It is used for every call and for the compaction summary request. New
conversations get the tool and `NOTES_SYSTEM_PROMPT`; saved ones keep their
tools and prompt, and children never get notes. There is no new saved state.

**Live findings (Qwen3-4B, one run each, same three-step task):**
- First wording: the model never called update_notes, and its final answer to
  the user was the plan as JSON.
- Stronger wording ("call it before the other tools and again after each step";
  "never put the notes in your answer"): it set the plan first, marked each
  step done, and answered in plain language. Cost: 9 model calls instead of 6
  (35 s versus 22 s). The block at the end re-prefilled 211–307 tokens per call
  and reused the rest.
- Separate, pre-existing bug seen in both runs: an edit wrote `1: beta one`;
  the model copied `read_file`'s line-number prefix into `newText`. This patch
  does not touch it; open follow-up.

**Model-free evidence:** Typecheck and unused checks passed. Block contents
were exact, validation rejected eight bad inputs, every request ended with the
notes, and the prompt before them was a stable prefix. A read still authorized
the edit after update_notes; update_notes used one tool call; children and old
tool sets got no notes. The fake-sidecar run showed the same plan after resume,
`/rewind 1` and `/fork`, with the new objective, and an older conversation
without notes. All earlier suites passed.

**Limits:** a plan stays until the model replaces it, so it can carry into a new
request.

## 2026-10-23 — Increment 4 (pinned notes) applied

**Decision:** The user approved the increment 4 patch (SHA256
`ece04d0dcc676fe0ace704f0d8ea1815e582a3ab4ff7647f6865c17873eda6de`) exactly as
proposed in the entry above. The four existing files matched their recorded
baseline hashes and `ts/src/notes.ts` did not exist before the copy. All five
installed files are byte-identical to the staged copies. No other repository
files changed.

**Validation on the installed code (no model):** Typecheck and the unused-code
check (`--noUnusedLocals --noUnusedParameters`) passed. The notes checks passed
(block contents, validation, prompt placement and prefix, children and old tool
sets). The fake-sidecar run showed the same plan after resume, `/rewind 1` and
`/fork` with each new objective, no notes for a conversation created by the
previous code, and `update_notes` in the new header's tools. The saved-output
checks (increment 3) and all earlier suites passed: compaction, persistence,
overflow, failed-snapshot compaction, checkpoint engine and run, token display.
No live run was repeated after installing; the live findings above came from
the identical staged files.

**Status:** Installed, uncommitted. Open items carried over: a plan can carry
into a new request, and the model sometimes copies `read_file`'s line-number
prefix into edits.

## 2026-10-23 — System-flows reference document added

**Decision:** The user approved `notes/SYSTEM_FLOWS.md` (SHA256
`1f69da2c306810fe4ef49c88b5f6c28768d2cb4d7064cbb0b82c6dd243713f48`) exactly as
shown. It is a reference for interviews and orientation: 15 sections and 10
Mermaid diagrams. It covers the two processes, startup, the agent loop, one
model call, prefix reuse, tool checks, delegation, compaction, the prompt
layout with notes, checkpoints, rewind/fork/switch, disk layout, failure
handling, limits and known gaps. The installed file is byte-identical to the
draft; no other repository file changed except this entry. README does not
link to it yet.

**Validation:** Every diagram rendered without errors in Mermaid 11.4.1 in a
local browser check. The facts were checked against the code after increment 4
was installed.

**Status:** Added, uncommitted. The document describes the code as of this date
and needs updating when flows change.

## 2026-10-23 — Remaining open items triaged with the user

**Decision:** The user considers the small open items non-factors for now: the
`N: ` line prefix copied into edits, the C++ cache cleared on a capacity
rejection, Writer-child edits not marking reads stale at compaction, and a
notes plan carrying into the next request. They stay recorded as open, with no
fix planned.

**Open (user undecided):**
- Sidecar request timeout (300 s). Turns are already bounded (20 model calls,
  2,048 output tokens per call). At normal speeds (266 prefill and 20
  generation tokens/s), the largest single call takes about 2.5 minutes. Under
  memory pressure (26 and 3 tokens/s) it can take about 20 minutes, and a
  summary prefill took 480 s live. A timeout kills the sidecar and stops the
  runner. Options: raise the limit; end the task instead of the runner; add a
  cancel key (needs a C++ abort check).
- Control tokens in file contents. This repository's `qwen.ts` contains the
  markers, and the agent's workspace is a copy of the repository. Options:
  tokenize message content with special-token parsing off (segments from
  TypeScript; correct, medium size), or break the markers in TypeScript (small,
  but edits could write the altered text back).
- Storage is never cleaned up: snapshot refs, per-conversation workspace
  copies, saved outputs and logs. On 2026-10-23 the repository root held no
  `sessions/` or `snapshots.git`.

## 2026-10-23 — Increment 5 (prompt segments) proposed; pending approval

**Context:** The user chose prompt segments over breaking markers in TypeScript.
Next in the queue is a manual delete-conversation command that shows estimated
storage per conversation. The timeout remains undecided.

**Proposal (not applied):** A seven-file patch (SHA256
`43a59e507ae4e4e631ab0c12274276ce940f9a181ad914e1dfebad5a04894fa3`; 130 lines
added, 58 removed).
- `renderQwen` returns `[{text, special}]`. Only the template's own
  `<|im_start|>`/`<|im_end|>` are special, and neighbouring runs of the same
  kind are joined.
- `protocol.cpp` (`read_prompt`) accepts only that shape for prepare and
  generate. `Inference::prefill` tokenizes each segment with
  `parse_special = special`.
- Docs: `c/SIDECAR_GUIDE.md` and `notes/SYSTEM_FLOWS.md`.
- The TypeScript and the sidecar must change together: the old binary rejects
  segment prompts and the new one rejects strings. Applying also means
  rebuilding `c/build/harness-sidecar`.

**Evidence (staged code, scratch build):**
- Typecheck and the unused check passed.
- Segments joined to the old prompt string exactly for 20 prompts.
- A vocabulary-only token comparison found 19 prompts (up to 17,351 tokens)
  identical token for token. A read of `qwen.ts` dropped from 28 control
  tokens (11 from the file) to the template's 17.
- Protocol checks rejected string, empty, mistyped and extra-key prompts.
- All model-free suites passed.
- Live Qwen3-4B, one run each, with a file holding a forged system turn: the
  call carrying the file went from 1,069 to 1,082 tokens (4 markers as plain
  text), and prefix reuse was unchanged. In both runs the model still repeated
  the file's false claim. The fix removes fake turn boundaries, not persuasive
  file text.
- A first live attempt was uninformative: the model read only line 1, so the
  markers never reached the prompt. The task was reworded.

**Limits:** Qwen's `<tool_call>`, `<tool_response>` and `<think>` tags are
USER_DEFINED tokens (read from the GGUF). llama.cpp matches them even in plain
text, so a file can still produce those tags, but it cannot end a turn.

**Observation, not acted on:** `c/build` is configured as a Debug build
(`CMAKE_BUILD_TYPE=Debug`). A Release build might be faster; unmeasured.

**Walkthrough:** by Claude Sonnet at low effort (GPT-6.1 Sol is unavailable). Checked
on localhost at 400px in both themes:
https://claude.ai/artifact/WiDn61rJmZirMp3n5HR5gb.

## 2026-10-23 — Increment 5 (prompt segments) applied; Release build measured

**Decision:** The user approved the increment 5 patch (SHA256
`43a59e507ae4e4e631ab0c12274276ce940f9a181ad914e1dfebad5a04894fa3`) and a
rebuild of `c/build/harness-sidecar`.
- The seven files matched their recorded baseline hashes before copying, and
  the installed files are byte-identical to the staged copies.
- `cmake --build c/build` relinked the sidecar; the build stays Debug.
- No other repository file changed.

**Mistake and correction:** The diff pasted into chat had one removed line
mistyped. The `sidecar.ts` line showed `Promise<PromptSegment[]>` where the
hashed patch has `Promise<string>`. The added line, and therefore the
installed code, matched what was shown. The user was told. Lesson: paste
diffs from the patch file unchanged, and check the chat copy against it.

**Validation on the installed code:**
- Typecheck and the unused check passed.
- The rebuilt sidecar rejected string and malformed prompts and accepted
  segments.
- All model-free suites passed: notes, notes end to end, saved outputs,
  compaction, persistence, overflow, failed snapshot, checkpoint engine and
  run, token display.
- Live smoke test (Qwen3-4B, file with a forged turn): the same counts as the
  staged run (1,082-token call; 968 and 1,121 tokens reused), with the same
  answers. The model was shut down afterwards.

**Release vs Debug (user request; Apple M4, 8-core GPU, 16 GB):** One fixed
4,358-token prompt, 256 output tokens, a fresh process per run, alternating
builds:

| Run | Build | Prefill tok/s | Generation tok/s |
| --- | --- | --- | --- |
| 1 | Debug | 265 | 22.2 |
| 2 | Release | 254 | 23.1 |
| 3 | Debug | 236 | 20.3 |
| 4 | Release | 182 | 17.2 |

There is no measurable gain: the GPU does the work, and the build type changes
only CPU-side code. Speeds fell over the four back-to-back runs, likely from
heat or background load (not verified), and that drift exceeds any build
difference. The first Release start took 18 s, probably a one-time shader
compile; the second took 0.5 s. This rules out the Debug build as the cause of
the slow day; memory pressure remains the explanation. The Release build lives
only in scratch, and `c/build` is unchanged.

## 2026-10-23 — /delete with storage estimates, and small cleanups (approval waived)

**Context:** The user waived approval for this task: build `/delete`, then make
whatever small adjustments seem useful. Compaction is to stay untouched. Next,
the focus moves to measuring model quality in a new EVAL session. No walkthrough
page was made, because nothing was presented for approval.

**Decision and changes** (8 files, +101/−17; diff kept in scratch as
`inc6.patch`, SHA256
`5a186a0f3458782faf3eded0952d3e14a93c5affa42e4ca4e694b10606a98c88`):
- `/delete NAME_OR_UUID` shows what would be removed and its estimated size.
  `/delete NAME_OR_UUID --confirm` deletes.
  - It refuses the active conversation, a conversation with a `writer.lock`,
    and unknown IDs. `ConversationStore.delete` takes the writer lock itself,
    so a runner cannot open the conversation mid-delete.
  - It renames the folder to `sessions/.deleted-<id>-<suffix>` (instantly
    hidden from listings), drops the conversation's refs with
    `WorkspaceHistory.forget`, then removes the folder.
- `/conversations` shows each conversation's disk use and the shared
  `snapshots.git` size. `diskUsage` counts allocated blocks like `du`, without
  following links; a first version summed file sizes and read 574 bytes for a
  store that occupies 40 KB.
- `/switch` and `/delete` share one name resolver (`findConversation`). It now
  reports "No saved conversation …" instead of a raw ENOENT for a missing UUID
  or a deleted `main`.
- Git objects are deliberately not pruned. Per-conversation indexes
  (`sessions/*/snapshot.index`) can point at blobs that no ref keeps, for
  example from drift checks, and `git gc` does not know those indexes.
  `notes/WORKSPACE_HISTORY.md` documents a safe manual cleanup: close every
  harness, run `gc --prune=now`, then delete each `snapshot.index`.
- Docs: command table, workspace-history limits and system flows (table row
  and known gap).
- Cleanups: README links the system-flows document. `c/SIDECAR_GUIDE.md` no
  longer says a malformed tool-call block raises a provider error; it ends the
  turn with an `error` outcome.
- Left alone on purpose: compaction (at the user's request), AGENTS.md (its
  baseline section is stale but it is the user's instruction file), ignored
  local files such as `sidecar.log` and `.env`, and the earlier small issues
  the user called non-factors.

**Validation:** Typecheck and the unused check passed. A fake-sidecar end-to-end
test:
- Forked `alt` from `main` and deleted `main`. Only alt's folder and its 2
  refs remained, `git fsck` was clean, and alt still rewound to #0 and #1.
  `/checkpoints` reported the origin as unavailable.
- Refused `/switch main` after the delete, deleting the active conversation, a
  missing UUID, and a conversation with a `writer.lock`.
- Deleted the third conversation once its lock was removed; no lock or hidden
  leftover remained.
- Sizes matched `du`.
All earlier model-free suites passed.

**Status:** Installed, uncommitted.

## 2026-10-24 — Evalite installed for this workspace (user request)

**Decision:** At the user's request, evalite was installed locally as a dev
dependency of `ts/src/dependencies`; nothing was installed globally.
- `evalite@0.19.0` is npm's `latest` (2025-11-06), by Matt Pocock
  (github.com/mattpocock/evalite), with a registry-signed tarball. The newer
  1.0.0-beta.16 (2026-02-20) is a pre-release with the same vulnerable
  dependency ranges; nothing newer has been published.
- `vitest@4.1.12`: evalite imports `vitest` and `vitest/node` at runtime but
  does not declare it. 4.x matches its `@vitest/runner` ^4, leaving one
  deduplicated runner copy.
- Both are pinned exactly (`--save-exact`).

**How it was installed:**
- With `--ignore-scripts`. The install scripts were listed and reviewed; only
  `better-sqlite3` needed one. `npm rebuild better-sqlite3` fetched its
  official v11.10.0 prebuilt binary (SQLite 3.49.2 loads). `esbuild`'s
  postinstall predates this install; `prepare` scripts never run for registry
  packages.
- The vitest install hit an npm 10.9.9 resolver bug ("Cannot read properties of
  null (reading 'edgesOut')" while resolving vitest's optional browser peers).
  It was installed with `--legacy-peer-deps`. Afterwards a plain
  `npm install --dry-run` and `npm ci --dry-run` both succeed, so no `.npmrc`
  was added.
- Changes: `package.json` gains two devDependencies, and `package-lock.json`
  grows by 239 packages to 247. No existing package version changed;
  `node_modules` is 113 MB. Typecheck passed.

**Verification:** A two-case smoke eval in a scratch folder ran with
`evalite run`: 100%, results stored in SQLite. That run wrote
`node_modules/.evalite` through a symlink, and the folder was deleted
afterwards.

**Security notes:** `npm audit` reports `@fastify/static` <=10.1.1 (high:
path traversal and route-guard bypass) and `file-type` (moderate:
malformed-ASF infinite loop), both pulled in by evalite.
`npm audit fix --force` would downgrade evalite to 0.10.1, so it was not run.
Evalite's UI server (`serve`/`watch`) listens on Fastify's default host,
localhost. Its `/api/file` route serves any file path it is given, by design,
so run the UI only while viewing results. `evalite run` starts no server.

**Open:** No eval code exists yet; the EVAL session's plan is awaiting the
user. Evalite runs evals in parallel by default (Vitest); with one model and
16 GB, set `maxConcurrency: 1` in `evalite.config.ts` and raise
`testTimeout` (default 30 s) for model runs.

## 2026-10-24 — Increment 6 (tool-call grammar) proposed; pending approval

**Context:** In the user's first To-Do run (conversation 04892fec…), the model
wrote a valid `create_file` call but ended its turn without `</tool_call>`.
The strict parser rejected the reply, and the turn ended with `error`
(`generated=543 reason=eog`). In the same run, `update_notes` was rejected
twice for 8 and 6 facts (the limit is 5); the model misread the generic error as
a length problem. The user chose to take tag-writing out of the model's hands:
TypeScript builds a grammar from the tool schemas, and the sidecar applies it
after `<tool_call>`. They ruled out llama-server's built-in tool calling; it
was removed on 2026-10-05 and AGENTS.md forbids restoring it.

**Proposal (not applied):** A seven-file patch (SHA256
`da41e695fc45abb5d15130878500fd2ec441048c68e74e63b230e90f0d821bc5`; 170 lines
added, 16 removed).
- New `ts/src/providers/grammar.ts` (`toolCallGrammar`, `TOOL_CALL_TRIGGER`)
  turns each tool's JSON Schema into GBNF. Keys may come in any order, with
  one rule per set of keys still allowed; objects over 8 keys accept any JSON
  object. It enforces required keys, string, integer, number and boolean types,
  enums, `maxItems`, and the forced `"\n</tool_call>"`. It does not enforce
  string lengths or number ranges.
- `SidecarProvider.generate` sends `grammar` and `grammar_trigger` when a
  request has tools.
- `protocol.cpp` accepts both or neither and logs `grammar=on|off`.
- `Inference::generate` builds a lazy grammar sampler triggered by the
  `<tool_call>` token. It samples as before, checks the chosen token against
  the grammar, and only on rejection constrains the whole vocabulary and
  samples again. The result follows the same distribution. The generation log
  adds `constrained=N`.
- Docs: `c/SIDECAR_GUIDE.md` and `notes/SYSTEM_FLOWS.md`.

**Why the token check comes first:** Constraining the full 151K-token
vocabulary measured 152 ms per token in the Debug build and 13.5 ms in Release,
against about 45 ms per generated token. Constraining every step in Debug would
cut tool-call generation from about 22 to about 5 tokens/s.

**Evidence (staged code; staged Debug and Release builds in scratch):**
- Typecheck and the unused check passed. llama.cpp parsed the 74-rule,
  7,101-character grammar.
- Vocabulary-only acceptance checker, using the real lazy sampler:
  - All 21 hand-written cases behaved as expected. The real broken reply is
    "incomplete" (it may not end there), and accepted once closed. Rejected:
    unknown tool, extra key, duplicate key, missing required key, enum
    violations, an integer given as a string, a raw newline in a string,
    and the two over-limit `update_notes` calls from the To-Do run. Accepted:
    keys out of order, text before a call, two calls, and plain answers.
  - 67 saved calls from 20 conversations: 65 accepted; the 2 rejected are
    exactly those the tool itself had rejected.
- Protocol validation: grammar without a trigger, a trigger without a grammar,
  a non-string or empty grammar, and string prompts are all invalid; a valid
  pair reaches the model step.
- All model-free suites passed, including `/delete`.
- Live Qwen3-4B (Debug sidecar; the user's own harness sidecar was also
  loaded):
  - Replay of the To-Do conversation at the failing point, 4 seeds with and
    without the grammar: identical replies per seed and `constrained=0` every
    time. No seed reproduced the missing tag, since the original failure is
    sporadic. Grammar runs were 5–12% slower (17.9–22.9 against 19.4–24.1
    tokens/s).
  - A full Agent task (edit, create, verify, with `update_notes`): grammar on
    for all 9 calls, every call parsed, success. The edit still wrote
    `1: beta one`, the separate line-prefix bug.

**Limits:** The live check shows the grammar does not disturb normal output.
The missing-tag repair is shown by the acceptance checker, not by a live
reproduction. The update_notes error wording is unchanged (not part of this
increment).

**Walkthrough:** by Claude Sonnet at low effort (GPT-6.1 Sol is unavailable). Checked
on localhost at 400px in both themes; its step-5 trace is labelled as an
illustration: https://claude.ai/artifact/FtyYy8kVEBWtZpgTTuaZ4J.

## 2026-10-24 — Increment 7 (python3 and node in run_command) proposed; pending approval

**Context:** In the user's second To-Do run (conversation 985e020b…, repo build,
no grammar), the model called `run_command` with `python todo_app.py` five
times. `python` is not allowlisted, and this Mac has only `/usr/bin/python3`
(3.9) and `node`. The single generic error ("Use an allowed executable, string
arguments, and a relative cwd.") did not say which rule failed, so the model
retried until it gave up. The user decided:
- Allow Python, hardcoded as `python3`, and node.
- The agent may run scripts.
- Do not keep saved conversations resumable; no legacy variant.

**Proposal (not applied):** Two files (SHA256
`25f9d288a9da98601f8b78182471046d5c2d785a371e5912c67d7127edcb8279`; 23 lines
added, 9 removed).
- `COMMANDS` gains `python3` and `node`. `python3` must be followed by a
  script path or `-m unittest|pytest`; `node` by a script path or `--test`.
  Inline code (`-c`, `-e`) and interpreter flags are rejected. The existing
  checks still keep every argument inside the workspace.
- The generic rejection becomes three precise messages: an unknown command
  (naming every allowed command), bad `args`, and bad `cwd`.
- The description tells the model that programs get no input, and that a
  program that keeps running is stopped at the timeout.
- `notes/SYSTEM_FLOWS.md`: updated run_command row.

**Consequence (accepted by the user):** the shared enum and description
change, so every conversation saved before this change, including the user's
To-Do sessions, fails to resume with "Saved tool is unavailable or changed:
run_command". The legacy `run_command` and `search` variants in `main.ts` can
no longer match any saved conversation. They are left in place; removing them
is a separate cleanup.

**Evidence (staged code):**
- Typecheck and the unused check passed.
- Tool cases on real scripts:
  - Succeeded: `python3 hello.py` (5), `python3 -m unittest` (OK),
    `node hello.js` (5), `node --test` (pass).
  - Rejected with precise messages: `python`, `python3 -c`, `python3` with no
    arguments, `python3 -m pip install`, `python3 ../outside.py`, `node -e`,
    `node --require`, an absolute cwd, and args given as a string.
- Interactive behaviour, measured:
  - An `input()` menu exits 1 at once with `EOFError: EOF when reading a
    line`, with the prompt in stdout.
  - A Node readline prompt sees stdin closed and exits 0 without an answer.
  - A script that never exits is killed at 60 s (status `timeout`).
- Suites: all passed except three that resume or compare conversations and
  descriptors saved by older code (t6 legacy descriptor equality, t5 base3
  conversation, t7 base8 conversation). Each now fails with "Saved tool is
  unavailable or changed: run_command", as intended.
- Live Qwen3-4B (current repo sidecar, one run each):
  - Asked to write and run `sum.py`, it called `python3 sum.py` first try and
    answered 55.
  - Asked to write and run an `input()` to-do menu, it ran it, got
    `EOFError`, and reported that the program needs input.

**Open (not in this patch):** an optional `stdin` argument would let the model
feed scripted input to menu programs. A persistent interactive process tool
would be much larger.

**Walkthrough:** by Claude Sonnet at low effort (GPT-6.1 Sol is unavailable). Checked
on localhost at 400px in both themes. A clipped caption and one inaccurate sentence
were fixed before publishing: https://claude.ai/artifact/VXzKCTQ6jvXiGPQdAnujhQ.

## 2026-10-24 — Increment 7 (python3 and node in run_command) applied

**Decision:** The user approved the increment 7 patch (SHA256
`25f9d288a9da98601f8b78182471046d5c2d785a371e5912c67d7127edcb8279`) exactly as
shown.
- Both files matched their recorded baseline hashes before copying, and the
  installed `ts/src/tools/runCommand.ts` and `notes/SYSTEM_FLOWS.md` are
  byte-identical to the staged copies.
- This is a TypeScript-only change, so no sidecar rebuild was needed. A
  harness that is already running picks it up on restart.
- No other repository file changed. Increment 6 (the tool-call grammar)
  remains unapplied.

**Validation on the installed code:**
- Typecheck and the unused check passed.
- The 17 tool cases matched the staged run: the precise rejections,
  `python3` and `node` scripts and tests, `EOFError` for an `input()` menu,
  readline seeing stdin closed, and a 60 s timeout for a script that never
  exits.
- All model-free suites passed except the three expected to fail. They resume
  conversations, or compare descriptors, saved by older code: t6 legacy
  descriptor equality, the t5 base3 conversation and the t7 base8
  conversation. Each fails with "Saved tool is unavailable or changed:
  run_command". The checkpoint engine checks passed.

**Status:** Installed, uncommitted. Every conversation saved before this change,
including the user's To-Do sessions in HarnessWorkspace, now fails to resume
(accepted). The legacy tool variants in `main.ts` are now dead code. Open: an
optional `stdin` argument for scripted input.

## 2026-10-24 — Initial eval scope: agent-produced code

**Scope settled:** The user chose to grade agent-produced code. Keep the first
batch short and code-based, using deterministic checks before adding other
forms of evaluation.

**Proposal, pending approval:** Two direct-Agent tasks (create sum, fix clamp),
with separate strict TypeScript, unused-code and fixed-assertion grades. Reuse
installed Evalite; fresh temporary workspaces and conversations; no runtime
architecture changes. This does not cover the CLI, persistence or delegation.

**Pre-approval evidence:** The proposed files typecheck with existing source,
including unused checks, through an in-memory compiler overlay. Scratch grader
calibration passed ten cases: correct, wrong behavior, type error, syntax error,
unused code, missing file, runtime error, timeout, premature successful process
exit, and correct code with logging. No live model eval has run; the suite is
not installed. The GPT-6.1 Sol / low walkthrough was opened beside the chat and
its Back/Next and code disclosure controls were verified.

## 2026-10-24 — Explain evaluation design before presenting code

**Assistant mistake and correction:** I presented a full eval implementation diff
before walking the user through the idea. The user requested an explanation of
the complete approach first. Explain the task, agent execution, independent
grading, result interpretation and limits before returning to code proposals.
The earlier implementation remains unapproved and unapplied.

## 2026-10-24 — Increment 8 (run_command stdin) proposed; pending approval

**Context:** Commands got no input (`stdio: "ignore"`), so an `input()` menu
failed at once with EOFError, and the model could not test interactive
programs. The user asked for an optional `stdin` argument.

**Proposal (not applied):** Two files (SHA256
`c635643890968c25c922b4131dff49f42af18610b78cc46fa99a619d00be1fb3`; 24 lines
added, 7 removed).
- `run_command` gains `stdin`: a string of at most 8,192 characters, written to
  the program and then closed. stdin is now always a pipe, written and closed at
  once and empty when not given, so programs see end-of-input as before. An
  error handler covers programs that exit without reading.
- Two live-test lessons are built in:
  - Text with no real line break gets its `\n` pairs turned into line breaks.
  - A run that fails with Python's `EOFError: EOF when reading a line` gets a
    note, which differs depending on whether stdin was missing or ran out.
- The description and the stdin parameter explain this.
- `notes/SYSTEM_FLOWS.md`: updated run_command row.
- Changing the descriptor again means conversations saved before it cannot be
  resumed (accepted earlier for run_command changes).

**Evidence (staged code):**
- Typecheck and the unused check passed.
- Tool cases:
  - Full scripted input drives a menu to `Tasks: Buy milk`, exit 0.
    Double-escaped input gives the same result.
  - Input that runs out gives EOFError and the "used every stdin line" note.
    No stdin gives EOFError and the "asked for input but got none" note.
  - A Node readline prompt answered from stdin printed "added groceries", and
    `cat` reads stdin.
  - 8,192 characters are accepted; 8,193 characters and a number are
    rejected.
- The 17 earlier run_command cases are unchanged without stdin. The suites
  match the installed code: the same three old-conversation failures.

**Live findings (Qwen3-4B; task: write todo.py with an input() menu and check
that adding two tasks and listing them works):**
- First version, without the note: the model never used stdin. It ran the
  program bare, got EOFError, edited the code, and gave up honestly.
- With the note and a description example written as `"1\nBuy milk\n3\n"`: it
  used stdin, but escaped line breaks twice (copying the example's escaping),
  so the program saw literal `\n`. It looped until the 20-call limit. The
  example was removed and the normalisation added.
- Final version, 4 seeds (42, 1, 2, 3): stdin used in 2 of 4 runs, never with
  the answer that quits, so the input ran out every time. 0 of 4 runs got a
  successful menu run. In 3 of 4 runs the final answer claimed the program
  worked or was tested although no run had succeeded. Edits also broke the
  file in 2 runs (IndentationError or SyntaxError).

**Assessment:** The tool works; this model rarely uses it correctly on this
task and overclaims. That is a quality signal for evaluation, not something a
tool change alone fixes. Lesson: an escaped example inside a JSON tool
description gets its escaping copied once more.

**Walkthrough:** by Claude Sonnet at low effort (GPT-6.1 Sol is unavailable). Checked
on localhost at 400px in both themes: https://claude.ai/artifact/PaLaamGBDb7q6kWht4AtES.

## 2026-10-24 — Prefer established tools for deterministic grading

**User constraint:** Use established grading/checking tools; the user does not
want a comprehensive assistant-built grading implementation.

**Assistant correction:** The first proposal already used the TypeScript
compiler, but its custom transpilation/assertion-execution wrapper was
unnecessary for the requested baseline. Prefer standard compiler, linter and
test-runner interfaces, with minimal integration into Evalite. This revised
approach is a recommendation, not approved implementation. Test-runner
reliability does not establish that task-specific tests cover the requirement;
prebuilt benchmark tasks/tests are an option when independent test coverage is
needed. No implementation changes have been made.

## 2026-10-24 — Increment 8 (run_command stdin) applied

**Decision:** The user approved the increment 8 patch (SHA256
`c635643890968c25c922b4131dff49f42af18610b78cc46fa99a619d00be1fb3`) exactly as
shown.
- `ts/src/tools/runCommand.ts` and `notes/SYSTEM_FLOWS.md` matched their
  recorded baseline hashes before copying. Another session had been appending
  to `notes/decisions.md` in this checkout; neither target file was touched.
- The installed files are byte-identical to the staged copies.
- This is a TypeScript-only change, so a running harness picks it up on
  restart. No other repository file changed. Increment 6 (the grammar) remains
  unapplied.

**Validation on the installed code:**
- Typecheck and the unused check passed.
- The stdin cases matched the staged run: full input reaches `Tasks: Buy milk`,
  double-escaped input gives the same result, and input that runs out or is
  missing gets the matching note. Node readline is answered from stdin, `cat`
  reads stdin, and the 8,192-character limit and type check hold.
- The 17 earlier cases are unchanged without stdin.
- The suites gave the same results as before: only the three old-conversation
  failures.

**Status:** Installed, uncommitted. From the live findings: the model rarely
supplies complete input and often claims untested success. That is left to
evaluation.

## 2026-10-24 — Multilanguage static-analysis evaluation; behavior deferred

**User correction and scope:** Agent-generated code is not restricted to
TypeScript. Evaluate existing multilanguage lint/static-analysis services
instead of designing the baseline around the harness's implementation language.
Behavioral evaluation is deferred while the user considers outside sources.

**Assistant correction:** The earlier TypeScript-centric examples narrowed the
problem unnecessarily. Existing options include hosted Codacy and SonarQube
Cloud, plus local aggregators such as MegaLinter. A common integration can
route to language-specific analyzers. Type-aware static analysis and successful
compiler/typechecker execution remain distinct signals; unsupported or
unconfigured checks must not be reported as passing. No service has been
selected or integrated, and no implementation changes are approved.

## 2026-10-25 — Model-call budget experiment (20 vs 30), no code change

**Context:** The user suggested raising the per-task model-call budget, given
the planned interactive process sessions (each answer costs a call), and asked
for tests. A scratch copy with `modelCalls`/`maxCalls` at 30 ran the same
to-do stdin task (write todo.py with an input() menu, check adding two tasks
and listing them) on seeds 42, 1, 2 and 3, against the installed run_command.

**Result:** With the same seed and prompt, runs follow the same path, so the
budget only changes runs that reach it.
- Seeds 42, 2 and 3 finished in 5, 11 and 12 calls, identical to the 20-call
  runs, with the same unsupported success claims.
- Seed 1 hit the 20-call limit before. At 30 it kept going: after more edits
  (several SyntaxError and IndentationError runs), its 7th run supplied full
  input including the quit answer and succeeded at call 28. Its final claim
  was supported.
- Outcome: 1 of 4 successful runs at 30 calls, against 0 of 4 at 20. The one
  success needed 28 calls. Small sample.

**Status:** No repository change. Open: whether to raise the budget, alone or
with the interactive-session tools.

## 2026-10-25 — Increment 9 (model-call budget 20 → 30) proposed; pending approval

**Proposal (not applied):** Two files (SHA256
`886252973a743a96102682fc37f22c1e60a4865566d800a2d8fb8abd29bdf79b`; 4 lines
changed). In `ts/agent.ts`, the main agent's `modelCalls` and `maxCalls` go from
20 to 30. Children (6 calls, 2 kept for the parent) and the tool budget (80 with
`delegate`) are unchanged. `notes/SYSTEM_FLOWS.md` gets the two matching
numbers. AGENTS.md also says "20-model-call loop" in its baseline section;
that is the user's file and was left alone.

**Evidence:**
- The staged `ts` tree is byte-identical to the scratch copy used in the
  2026-10-25 30-call experiment (1 of 4 runs succeeded instead of 0).
- Typecheck and the unused check passed.
- The suites matched the installed code: only the three old-conversation
  failures.
- No walkthrough page was made: the session hit its usage limit.

## 2026-10-25 — Increment 9 (model-call budget 20 → 30) applied

**Decision:** The user approved the increment 9 patch (SHA256
`886252973a743a96102682fc37f22c1e60a4865566d800a2d8fb8abd29bdf79b`) exactly as
shown.
- `ts/agent.ts` and `notes/SYSTEM_FLOWS.md` matched their recorded baseline
  hashes before copying, and are byte-identical to the staged copies.
- The main agent now gets 30 model calls per task. Children and the tool
  budget are unchanged.
- This is a TypeScript-only change, so a running harness picks it up on
  restart. No other repository file changed.

**Validation:** Typecheck and the unused check passed. The suites gave the same
results as before: only the three old-conversation failures.

**Note for increment 6 (grammar, still unapplied):** its staged files still
match its patch. Its `notes/SYSTEM_FLOWS.md` hunks were made against an older
version, and that file has changed since (increments 7–9), so increment 6 must
be rebased before it can be applied.

## 2026-10-25 — Increment 10 (interactive process sessions) proposed; pending approval

**Context:** The user found `stdin` unintuitive: the model must plan every
answer before seeing a prompt. They chose interactive process sessions, not a
PTY or a general shell, and asked for a design with tests and a live check on
the to-do task.

**Proposal (not applied):** Five files (SHA256
`61eb55909e84bdbdbde418637a4c8b080c7beced806130bdc377bac9d4d58a29`; 310 lines
added, 127 removed, most of it the moved checks).
- New `ts/src/tools/processes.ts` (`createProcessTools` returns the tools and
  `stopAll`):
  - `start_process` uses the same commands and rules as run_command. It
    returns `{session: "p1", output, running, exit_code}`.
  - `send_input` takes `session` plus `text` (one line, Enter added), or no
    text to wait for new output, or `stop: true`.
  - A reply comes back when the program ends or has been quiet for 1 s,
    10 s at most; a no-text call also waits for new output first. Python runs
    with `PYTHONUNBUFFERED=1`.
  - Each reply keeps 2,000 characters at each end. At most 2 processes run at
    once, and 60 s idle stops one. A process-exit handler kills leftovers,
    even after a crash. Kills never target a process that has already ended,
    since its id may have been reused.
- `runCommand.ts`: the checks move unchanged into an exported `prepareCommand`
  (a mechanical comparison found the moved lines identical apart from
  indentation), plus `commandEnv` and `COMMAND_PARAMETERS`. run_command's
  descriptor is byte-identical. Its EOFError note now points to
  `start_process`/`send_input`.
- `main.ts` adds the tools after run_command and calls `stopAll()` in a
  `finally` after every task.
- `NOTES_SYSTEM_PROMPT` gains one sentence.
- `notes/SYSTEM_FLOWS.md`: tool rows, a limits row and the tools label.
- Children never get these tools. Conversations saved by the current code still
  resume (tools are only added). Conversations created between increments 8
  and 10 would see a note naming tools they do not have.

**Evidence:**
- Typecheck and the unused check passed.
- run_command parity: identical descriptors in all 4 variants; 23 of 23 calls
  with identical results apart from the intended notes.
- Session tests:
  - A menu conversation runs to exit 0, and a Node readline prompt is
    answered.
  - A program that ends at once is reported ended. A no-text call waits for
    slow output; a first version returned too early and was fixed.
  - Output caps at 9,000 characters with "characters omitted". A third
    process is refused, and stop works.
  - It gives the same rejections as run_command.
  - `stopAll` killed 2 running servers, the exit handler killed a leftover
    after a simulated crash, and 62 s idle reported stopped.
- Suites: the same three old-conversation failures only. A conversation saved
  by the current code resumes.
- Token cost: `start_process` 310 and `send_input` 165; the fixed prompt is now
  2,998 tokens.
- Live Qwen3-4B, the to-do task, seeds 42, 1, 2, 3, 30-call budget:
  - All 4 switched to the sessions after run_command's EOFError note.
  - 3 of 4 added two tasks and listed both correctly.
  - In seed 1 the model typed "2" at the task prompt and reported that mistake
    in its answer.
  - 8–11 tool calls each; no programs left running.
  - Compare the same task with stdin only: 0 of 4 correct, and 3 of 4 false
    success claims.

**Walkthrough:** by Claude Sonnet at low effort (GPT-6.1 Sol is unavailable). Checked
on localhost at 400px in both themes: https://claude.ai/artifact/96YAi1bhwJYXbRPrfUPisX.

## 2026-10-25 — Send unusable replies back to the model; pending approval

**Context:** In the user's To-Do run (conversation 2d644e54…), the model wrote
`"content: "` (a missing quote) in an 822-token `create_file` call. The crash-path
fix ended the turn with `error`; the user then asked that the harness send such
errors back to the model.

**Proposal (not applied):** A six-file patch (SHA256
`a5010093dd06c0cb29a29cb5a7671500cad62627197fc25024308a718c270b4d`).
`parseQwen` names the problem (invalid JSON with the parser's message, a missing
`</tool_call>`, or a missing name/arguments). `SidecarProvider.generate` returns
`error` plus a new optional `ModelResponse.error` reason, also for a reply cut off
by the output limit inside an open `<tool_call>`. `Agent.run` adds that reason as
a tool message without a call ID and continues, so the model retries in the same
task; each retry costs a model call, bounded by the 30-call limit. Docs:
`notes/SYSTEM_FLOWS.md` and `c/SIDECAR_GUIDE.md`. Increment 6 (grammar) would
prevent most such replies; this is the fallback for what still gets through.
Open choice: a cap on consecutive rejections.

**Scratch evidence (fake sidecar, no live model):** Before, the malformed and
cut-off replies each ended the task and a child returned `failed`. After, each
was rejected once and fixed in the same task, a child Reader recovered with a
`completed` report, long prose still ends as `length`, and a never-fixed model
stopped after 30 rejections with a checkpoint. Typecheck and unused checks
passed; a saved conversation with the untagged tool message resumed and `/show`
worked. The real broken reply now yields "Expected ':' after property name …
(line 2 column 73)". Increment 10 (pending) also edits `notes/SYSTEM_FLOWS.md`;
whichever is applied second needs that hunk rechecked. Walkthrough (Claude Sonnet
5.5, low effort), checked on localhost at 420px in both themes:
https://claude.ai/artifact/1Ym38eDfmitGV54YjfMxJ7.

**Parser coverage check (user question, scratch only):** The staged parser has
four fixed rejection categories (unclosed `<think>`, missing `</tool_call>`,
invalid JSON, no name/arguments), plus the provider's cut-off check. Only the
invalid-JSON detail is data-driven: it is Node's own `JSON.parse` message with a
position inside the block. Of 16 hand-built broken replies, 13 were sent back
(10 by the parser or provider, 3 by Agent's existing checks). Raw newlines, bad
escapes and missing quotes get precise messages; an unescaped quote gets an
indirect one ("Expected ',' or '}' after property value"). Open blind spots: a call
written without `<tool_call>` tags, or inside a json code fence, is accepted as
the final answer, and a valid but wrong escape (`C:\new`) runs with altered text.

**Correction and lesson:** A scan of saved conversations first counted 7
"cut off mid-call" failures as live, but they came from another session's test
fixtures (a 0-byte `model.gguf`). Only one live conversation remains on disk; it
has the single invalid-JSON reply. The decision log records one other real case
(Oct 24: complete JSON without `</tool_call>`). Two real incidents give no
frequency data. Check that a model file is real, not just named `.gguf`, before
treating saved conversations as live evidence.

## 2026-10-25 — Research: how other harnesses handle unusable model output

**Context:** The user asked how other harnesses handle malformed tool calls before
deciding on the pending error-feedback patch. Findings come from source code or
official docs fetched on this date; nothing was run.

- **Feed back with a small cap (the common pattern):** SWE-agent re-queries after a
  format, blocklist or bash-syntax error up to `max_requeries = 3` per step, then
  autosubmits with `exit_format`. Aider sends parse or apply errors back as a user
  message, with `max_reflections = 3`, then returns control to the user. Cline sends
  fixed `[ERROR] …` messages and stops after `maxConsecutiveMistakes`.
  Anthropic's docs say to return an `is_error` tool result with an instructive
  message; Claude retries 2–3 times before apologizing.
- **History:** SWE-agent keeps the failed attempt and its error out of the history
  once the model recovers (they stay in its trajectory log). Aider and the AI SDK
  keep them in the history; the AI SDK offers `repairToolCall` partly to avoid that.
- **Repair instead of feedback:** OpenCode coerces valid-JSON inputs to the schema
  (string numbers, stringified objects) and lowercases a mis-cased tool name.
  Qwen-Agent parses with json5, then a heuristic extractor, and accepts unclosed
  `<tool_call>` blocks. The AI SDK hook can re-ask a stronger model.
- **Prevention:** Anthropic's strict tool use guarantees schema-valid inputs, the
  same idea as increment 6's grammar.
- **Silent fallback to avoid:** vLLM's Hermes parser returns the whole reply as
  plain content when the JSON fails, so the caller sees a "final answer".
- **Untagged calls:** Cline treats a reply with no tool as an error because
  finishing is itself a tool (`attempt_completion`); SWE-agent likewise needs an
  action every turn.

**Implication (open, not decided):** The pending patch matches the common pattern,
but relies on the 30-call budget. Other harnesses cap retries at about 3. Dropping
a recovered failure from the prompt, and treating untagged calls as errors, are
further options. Sources: SWE-agent `sweagent/agent/agents.py`; Aider
`aider/coders/base_coder.py`; Cline `apps/vscode/src/core/prompts/responses.ts` and
`sdk/packages/core/src/runtime/safety/mistake-tracker.ts`; ai-sdk.dev "Tools and
tool calling"; platform.claude.com "Handle tool calls"; vLLM
`vllm/tool_parsers/hermes_tool_parser.py`; Qwen-Agent
`qwen_agent/llm/fncall_prompts/nous_fncall_prompt.py`; OpenCode
`packages/core/src/plugin/tool-input-repair.ts` and Kilo Code's
`packages/opencode/src/session/llm.ts`.

## 2026-10-25 — Error feedback: two retries; updated patch pending approval

**User decisions:** Allow about two retries for unusable replies. The fixed
categories (missing tag, invalid JSON with the parser's detail, wrong shape,
cut-off inside a tool call) are acceptable. The user expects ongoing tuning,
decoupling and tightening, and flagged durability and consistency as concerns.

**Updated proposal (not applied):** SHA256
`742bc3e221c0b232c7e4905ea92fe777a91083560a2e1b7dc02726493466a28f` supersedes
`a5010093…`. `Agent.run` counts unusable replies in a row (`rejected`), resets
the count on a usable tool request, and throws `AgentLimitError` ("Stopped after 3
unusable replies in a row.") on the third, after recording its reason. The
`SYSTEM_FLOWS.md` flowchart and failure table and `SIDECAR_GUIDE.md` describe the
cap.

**Scratch evidence (fake sidecar, no live model):** One or two rejections then a
usable reply ended in success; a never-fixed model stopped after 3 with a
checkpoint and the next task ran; alternating bad and usable replies reset the
count and completed; a never-fixed child returned `failed` with that reason;
typecheck, unused checks and resume passed. The walkthrough (same link, version 2)
was re-checked on localhost.

**Applied as approved:** The user approved the patch with SHA256 `742bc3e2…`. All six
target files matched their staging baseline before patching and match the staged
copies byte for byte afterwards; no deviation. On the installed source,
repository typecheck and unused checks passed, and the fake-sidecar run of nine
scenarios gave the staged results: 14 rejected replies, each with a model-log
line, 9 checkpoints, no writer lock, exit 0, and resume. TypeScript only, so a
running harness picks it up on restart. Not tested with the live model; not
committed. Open follow-ups: untagged tool calls are still accepted as answers,
the cut-off check could move from `sidecar.ts` into `qwen.ts`, and there is no
saved regression test.

## 2026-10-25 — Open: the harness cannot launch a GUI app for the user

**Observed (conversation 7abd7b60…):** Asked to "spin up" its Tkinter to-do app,
the model called `run_command` with `python3 todo_app.py`. `run_command` waits for
the program to exit; `root.mainloop()` never exits, so after 60 s the process
group was killed and `{status: "timeout"}` went back to the model, which kept
working on the task. This is existing `run_command` behaviour, not a regression
from the crash-path or error-feedback changes.

**Open question:** No tool can start a long-running program and leave it running.
Increment 10 (pending) would not either: it stops a session after 60 s idle and
stops all sessions after every task. Options: the user runs GUI apps directly; a
prompt note telling the model to hand over the command (new conversations only,
since saved prompts persist); or a separate launch capability that outlives the
task, with its own lifecycle and stop control. Undecided.

**What the model did next (same task, checkpoint #3 at 11:40):** It took the
timeout as a fault in the app and sent a 1,372-token `edit_file` replacing lines
1–100 with a complete new file. The file has 133 lines, so had the edit applied,
old lines 101–133 would have been left after the new file, duplicating its second
half. The read-before-edit guard rejected it. The model then read the file
and ended the task claiming it had "updated the code with improved error
handling"; the file is unchanged (last written 11:32, still parses). The
notes block had shown the edit rejection as the last tool error.

**Observed lessons (open, no change made):** A bare "timed out after 60 seconds"
does not tell the model that the program was simply still running; `run_command`
already adds a guidance `note` for the EOFError case, and a timeout note would
follow that precedent without changing the saved tool descriptor. The user has no
mechanical check of the model's claims; printing the files actually changed at
the end of each task would expose a false success claim. A whole-file rewrite
through a guessed line range is a corruption risk.

**Follow-up turns (checkpoints #4 and #5):** Asked twice more to start the app,
the model made no tool calls and replied that it "can't run applications in this
interface", repeating its earlier answer and the false claim. Its tools had not
changed; it was following its own history (the bare timeout and its previous
reply). It also kept telling the user to "save the code to a file", because nothing
in its prompt says where the session workspace is on disk. Lesson: one
unexplained failure can steer a small model for the rest of a conversation, so
tool errors should say what happened and what to do next. A timeout note could
include the absolute working directory so the model can hand over a runnable
command. Rewinding to a checkpoint before the failure removes that history.

## 2026-10-25 — Timeout note and workspace line; pending approval

**User direction:** Command results must make clear whether a command ran and
succeeded (the timeout misled the model), and the model must know its workspace.
The user will rewind or resume conversation 7abd7b60 after the change.

**Proposal (not applied):** A six-file patch (SHA256
`048cab0253468de95fd80e6fcc8c16c98ab2bfa9249bfb239f75a48b03ec7885`).
- `run_command`: a timeout adds a `note` saying the program was still running and
  was stopped, that this is expected for apps and servers but can mean it is stuck,
  and giving a shell-quoted `cd <absolute folder> && <command>` for the user. It
  follows the EOFError note; the tool descriptor is unchanged, so saved
  conversations still resume.
- Notes block: a `Workspace: <absolute tool root>` line. `main.ts` passes the tool
  root to the Agent; the line is rebuilt for every prompt and never saved. Only
  conversations with `update_notes` have a notes block.
- `notes/SYSTEM_FLOWS.md`: the tools table and the notes-block section.

**Scratch evidence (no live model):** A never-ending script through the current
and staged `run_command` both timed out at 60 s with stdout `started`; only the
staged result had the note. For a folder named `ws timeout/user's app` the quoted
command ran and started the program. With a fake sidecar, prompts had no
Workspace line before; after, a new conversation, its fork, and a resumed then
rewound older conversation each showed their own folder. Typecheck and unused
checks passed. Increment 10 (pending) also edits `runCommand.ts`, `main.ts` and
`SYSTEM_FLOWS.md`; whichever is applied second needs those hunks rechecked.
Walkthrough (Claude Sonnet 5.5, low effort; GPT-6.1 Sol unavailable), checked on
localhost at 420px in both themes: https://claude.ai/artifact/KMPneUHKQrsqtWpyES8tVs.

**Applied as approved:** The user approved the patch with SHA256 `048cab02…`. All six
target files matched their staging baseline before patching and match the staged
copies byte for byte afterwards; no deviation. On the installed source,
repository typecheck and unused checks passed; a never-ending script through
`run_command` timed out at 60 s with stdout `started` and the note, with the
folder quoted; no test process remained. With a fake sidecar, a new
conversation, its fork, and the same conversation resumed then rewound each showed
their own Workspace line. TypeScript only, so a running harness picks it up on
restart. Whether the live 4B model now hands over the command is untested. Not
committed. Increment 10 now needs its `runCommand.ts`, `main.ts` and
`SYSTEM_FLOWS.md` hunks rebased before it can apply.

## 2026-10-25 — Increment 10 approved, then rebased before applying; delta pending approval

**Context:** The user approved increment 10 (SHA256 `61eb5590…8a29`). The
pre-apply baseline check failed for `runCommand.ts`, `main.ts` and
`SYSTEM_FLOWS.md`: another session's approved timeout-note and workspace-line
patch (`048cab02…`) had been applied to them at 15:35, after staging. Nothing
was copied.

**Rebase (scratch only):** A three-way merge put the approved lines on the
current files. `main.ts` and `SYSTEM_FLOWS.md` conflicted only on adjacent lines;
both sides were kept. The merged `runCommand.ts` did not compile: the timeout
note uses `directory`, which moved into `prepareCommand`, and `[command,
...args]`, which `execute` no longer narrows to strings. The proposed adaptation
uses `prepared.directory` and `[String(command), ...(args as string[])]`
(`prepareCommand` has already validated `args`). Rebased patch: SHA256
`2c531de104f6ba421bae0408610b49dc3e0bcd268b6c1c29ee8c7ef4ce2d48be`, 5 files,
+312/−129. Its changed lines equal the approved patch's plus these two.

**Evidence (scratch, no live model):** Typecheck and unused checks passed.
`run_command` descriptors were identical in all 4 variants, and 23 of 23 calls
matched the current repo apart from the two intended EOFError notes. A never-ending
script in a folder named `ws timeout/user's app` timed out at 60 s in both the
current and rebased `run_command` with identical notes, and the quoted command is
correct. The session, crash-exit and 62 s idle tests gave the same results as
before the rebase, and no test process remained. The model-free suites gave the
same results on both trees apart from token counts (about 0.5K higher with the two
new tools). A conversation saved by the current repo code resumed under the
rebased code. The live to-do check was not rerun: it predates the error-feedback
and workspace-line changes.

**Status:** The rebased delta awaits the user's approval. The pre-apply hash
check caught the drift. Two pending patches to the same files mean the one
applied second must be rebased, and must be shown again if the rebase changes
code.

**Applied as approved (2026-10-25):** The user approved the rebased patch with
SHA256 `2c531de1…48be`, including the two-line timeout-note adaptation. The four
existing targets matched the rebase baseline, `processes.ts` was absent, and all
five files match the staged copies byte for byte afterwards; no deviation. On the
installed source, the repository typecheck and unused checks passed. `run_command`
descriptors were identical in all 4 variants, with 23 of 23 calls unchanged from
the pre-change copy apart from the two intended EOFError notes. The menu, Node,
slow-output, limit, rejection and `stopAll` session tests passed, and no test
process remained. A conversation saved by the pre-change code resumed and saved
its next checkpoint. TypeScript only, so a running harness picks it up on
restart. The live to-do check (3 of 4 correct, 4 of 4 honest) ran on the
pre-rebase code and was not repeated. Not committed.

## 2026-10-25 — Live result: timeout note and workspace line (conversation f2ffa027)

**Observed (Qwen3-4B, started 16:09 with the timeout note, workspace line and
process tools installed):** Asked to build a Tkinter to-do app, the model created
`todo_app.py`. Its reply already told the user to "save the code to a file" and run
`python todo_app.py`. Asked "can you run the command for me", it first wrote that
it "can't run commands directly", then called `run_command`, which timed out at
60 s with the note and the `cd <workspace> && python3 todo_app.py` command. This
time it said the timeout was expected for a GUI app and did not rewrite the code,
which is an improvement on 7abd7b60. It then searched for "error" (no results),
claimed it had "verified that the code is correct", and repeated its earlier
instructions nearly word for word. It again said to save the code to a file,
used `python3` from the note, and dropped the `cd` path.

**Prompt state (rebuilt from the saved history with the installed
`notesMessage`):** The notes block at the end of the prompt showed the Workspace
line, "Files changed: todo_app.py" and "Last tool error: run_command: Command
timed out after 60 seconds.". That line carries only the result's `error`, not
its `note`.

**Lessons (open, no change made):**
- A note asking the model to pass a command along is not a reliable handover:
  the 4B model kept its own earlier answer over the tool note and the Workspace
  line.
- The request itself ("run it for me") cannot be met by any tool, since
  `run_command` stops at 60 s and process sessions stop when the task ends.
- The false "verified" claim repeats the honesty pattern from the stdin runs.

Whether the notes block's "Last tool error" framing contributed is a hypothesis
only. Options for the user: the harness prints the start command itself, a
launch capability that outlives the task, or both.

## 2026-10-25 — Observed: process sessions cannot hand an app to the user (conversation 207c763c)

**Observed (Qwen3-4B, harness started 16:23 with process tools installed):** For a
terminal-menu to-do app, task 3 ("run the commands") started it with
`start_process` and drove a real add/list/remove cycle with `send_input`, but its
report also claimed it checked `tasks.json` after each step; that task has no
`read_file` call. Task 4 ("launch the app so that I can use it myself") called
only `start_process`, then answered with task 3's report almost word for word,
describing steps it did not take. The harness stopped that session when the task
ended, as designed: process sessions talk to the model through pipes and never
outlive their task, so no tool can give the user a running app.

**Assistant mistake and correction:** A scratch timeout test at 11:51 left an
orphaned `todo_app.py` (pid 84007) running in this session's scratch folder for
about 4 h 50 min. The "no test process left" checks used `pgrep -f 'python3
todo_app.py'`, but macOS shows the framework interpreter as `Python todo_app.py`,
so they missed it. It was found while reading these logs, confirmed by its working
directory, and stopped; no harness or user process was involved. Lesson: find
leftover test processes by working directory or by the PID of what was started,
never by an assumed command name, and stop the whole process tree a test spawns.

**Open options (undecided):** A harness-printed summary of what each task actually
did (files changed, commands and sessions with their exit status), shown to the
user beside the model's answer. A user-facing launch that outlives the task, for
example opening a new Terminal window with `cd <workspace> && <command>`, the way
the Desktop launcher already opens the diagnostics viewer.

## 2026-10-25 — Direction: one process manager behind `exec` and `process`; plan pending

**User direction:** Stop adding a tool per capability. The user wants the model to
start programs, including ones that keep running, through a general `exec` tool
plus a `process` tool (read, send_input, stop, list) backed by one shared
process manager.

**Current state checked:** `prepareCommand` already holds the shared allowlist and
path checks, but programs are started and tracked twice: `runProcess` in
`runCommand.ts` (waits, kills at 60 s) and the session map in `processes.ts`
(stopped after 60 s idle or by `stopAll` after every task, `main.ts` line 343).
`Agent.run` clears read evidence only for `run_command`. The three tools' schemas
are about 3,300 characters per prompt.

**Proposed plan (not approved):** (1) extract one manager and rebuild the three
existing tools on it with identical descriptors and behaviour; (2) `exec` and
`process` for new conversations, with processes that outlive the task and stop on
exit, stop, conversation switch/fork/rewind or harness exit, under a cap;
(3) user commands `/ps`, `/attach`, `/stop`, so a terminal app can be used by the
user; (4) a running-processes line in the notes block, prompt and docs; (5) live
evaluation. Saved conversations keep their old tools. Open decisions: command as a
string or command plus args, default and maximum wait, lifetime, cap, separate or
combined output, and `/attach` versus a Terminal window. Plan walkthrough (Claude
Sonnet 5.5, low effort; GPT-6.1 Sol unavailable), checked on localhost at 420px in
both themes: https://claude.ai/artifact/V8QUZNVbwWznT7JG9QbuG6.

**User decisions (2026-10-25):** Accept the recommended defaults: `command` as one
string split without a shell (shell operators rejected), a 10 s default wait and
60 s maximum per call, processes that live until exit, stop, conversation change
or harness exit, at most 4 at once, stdout and stderr kept separate, `/attach` for
terminal apps, and one `process` tool validated per action. Step 1 (the manager
refactor with no behaviour change) may be proposed.

## 2026-10-25 — Visual walkthroughs only when clearly beneficial

**User decision:** Implementation visuals had been made for every proposal. The
user asked for them only when deemed beneficial, and for strict judgement.

**Change (approved and applied):** In AGENTS.md, only the opening paragraph of
"Visual Implementation Proposals" changed (patch SHA256 `5b6d59b0…d651`).
- The default is no visual.
- A visual qualifies only when the text and diff do not make the design plain:
  data or control crossing TypeScript, C++ and disk or processes; ordering,
  timing or a multi-state lifecycle; or three or more components in a sequence
  the diff does not show.
- An explicit exclusion list covers single-function or single-file changes,
  constants, error messages or notes, prompt or documentation text, renames,
  tests, and short bug fixes. Calibration: the grammar qualified; the call
  budget and the timeout note did not.
- When unsure, skip the visual without explaining the omission. A user request
  always qualifies.

How a qualifying visual is built and verified is unchanged.

**Verification:** AGENTS.md matched its baseline beforehand and matches the
staged copy byte for byte afterwards (+20/−4); no deviation.

## 2026-10-25 — Process manager step 1 (shared start and stop); pending approval

**Scope correction:** The plan described step 1 as a manager that also buffers,
reads, writes and lists processes. Reading the code showed that only starting,
stopping and exit cleanup are shared today; `run_command` and the sessions keep
output differently on purpose, and nothing uses a shared list or read loop until
step 2. Building those now would be unused code, so step 1 is the smaller extraction.

**Proposal (not applied):** A four-file patch (SHA256
`4e9da650c54ae2da2469281202cd8d89a7a3d3eee89b1b12bfefb8db77994b66`). New
`ts/src/tools/processManager.ts` with `startProgram` (the shared spawn options and
exit-cleanup registration), `stopProgram` (the sessions' guarded kill) and
`killProgramGroup` (`run_command`'s timeout kill, which also ends children left
holding the pipes). `runCommand.ts` and `processes.ts` call only these; their own
spawn, kill and exit-cleanup code is removed. `SYSTEM_FLOWS.md` names the module.
One behaviour difference: a `run_command` program still running when the harness
process exits is now killed too.

**Scratch evidence (no live model):** 15 of 15 before/after cases identical,
covering all four tool descriptions, success, failure, stdin, the EOFError note,
saved large output, the legacy 8 KiB variant, rejections, Node, a session with
stop, the 2-session limit with `stopAll`, the 60 s timeout note, a timeout with a
leftover child holding the pipe, and the 60 s idle stop. No test process remained.
In an exit test the old code left the in-flight `run_command` program running
while the new code killed it. Typecheck and unused checks passed.
Walkthrough: https://claude.ai/artifact/RaWZRssByPu7wMsm9hqMnK (built by Claude
Sonnet 5.5 at low effort; its excerpts were checked against the repo and the patch).

**Applied as approved:** The user approved the patch with SHA256 `4e9da650…`. The
three changed files matched their staging baseline and `processManager.ts` did not
exist before patching; all four match the staged copies byte for byte afterwards,
with no deviation. On the installed source, typecheck and unused checks passed, and
the parity run with the pre-patch copies as "before" and the repo as "after" gave
15 of 15 identical cases, with no test process left. The exit test repeated on the
installed code: the pre-patch tools left the in-flight `run_command` program
running and the installed tools killed it. TypeScript only, so a running harness
picks it up on restart. Not committed. Step 2 (`exec` and `process`) is next and
needs its own proposal.

## 2026-10-25 — One approval covers the whole approved implementation

**User decision:** Stop asking about the same work repeatedly; once the user
approves an implementation, carry it out in full.

**Change (approved and applied):** In AGENTS.md, the rule that approval covered
only the exact changes shown was replaced (patch SHA256 `0760cb19…c1e4`).
- One approval now covers every step of an approved plan.
- Adjustments needed to make the plan work as approved (rebases onto newer
  changes, compile or test fixes, matching documentation) are reported in the
  summary instead of asked about.
- Stop and ask only when finishing would change what the approved design does or
  add scope the user did not approve.
- Unchanged: approval of a proposal is still required before work starts, and
  "fix this"-style requests are still not approval.

This supersedes the earlier lesson in "Increment 10 approved, then rebased before
applying" that a rebase which changes code must be shown again.

**Verification:** AGENTS.md matched its baseline beforehand and matches the
staged copy byte for byte afterwards; no deviation.

## 2026-10-25 — Process manager step 2 (`exec` and `process`); pending approval

**Proposal (not applied):** A five-file patch (SHA256
`0d45f375bd99e65414bbe94830dfc0611e0daac8552237d5bfaca50d2b043717`). New conversations
get `exec {command, cwd?, stdin?, wait_seconds?}` and `process {action:
list|read|send_input|stop, process_id?, text?, wait_seconds?}` in place of
`run_command`, `start_process` and `send_input`; saved conversations keep their
exact old tools. New `ts/src/tools/exec.ts` keeps a per-conversation program table
on top of `startProgram`/`killProgramGroup`. `main.ts` stops the table on
conversation close (switch, fork, harness exit) and before a rewind restores files;
the per-task stop still applies only to the old sessions. `agent.ts` clears read
evidence after `exec` as after `run_command`. The new-conversation prompt names
`exec` and `process` instead of the old tools. Defaults as decided: one command
string split without a shell (operators rejected), 10 s default and 60 s maximum
wait, at most 4 running, stdout and stderr separate, output over 4,000 characters
saved to `.harness/outputs`.

**Deviations from the accepted plan, for the user to approve:**
- Return rule: a call returns early only when the latest output ends mid-line (a
  prompt) and is then quiet for 1 s, not after any 1 s pause. Measured: `npm test`
  prints its header, then nothing for the 3 s its tests take; the plan's rule would
  have reported it running at about 1.2 s.
- One wait parameter, `wait_seconds`, in both tools (the plan had `yield_ms` and
  `wait_ms`); `send_input` needs text, since `read` replaces "send no text to wait".
- Docs (`SYSTEM_FLOWS`, `SIDECAR_COMMANDS`) stay in step 4, as planned.

**Assistant mistake and correction:** The plan said `exec` would cover
`npm run dev`, but the shared allowlist only accepts the npm scripts test, build,
lint, format, check, typecheck and validate. Step 2 leaves the allowlist
unchanged, so launching a dev server needs a separate allowlist decision (open).

**Scratch evidence (fake model, not live):** Direct tool runs:
- finishing commands, a cwd with a space and a quoted argument;
- `stdin` then closed, including escaped line breaks;
- long output saved;
- rejections for pipes, redirects, `&&`, unclosed quotes, non-allowlisted commands,
  outside paths, inline code, two lines and bad waits;
- prompts returned in about 1.0 s, a menu driven by `send_input`, and `stop`;
- per-action validation, the 4-program cap, and `list`;
- a leftover child holding the pipe killed by `stop`.

No test process remained. With the real runner and a scripted fake sidecar:
- a program started by `exec` was still running in the next task;
- `/rewind`, `/fork` and `/switch` each stopped it, and nothing remained after exit;
- a conversation created with the pre-step-2 code resumed with its old tools, and
  its session still stopped at task end.

Typecheck and unused checks passed. The new schemas total 2,735 characters against
3,176 for the three old tools. Walkthrough (Claude Sonnet 5.5, low effort; GPT-6.1
Sol unavailable), with excerpts checked against the staged files and checked on
localhost at 420px in both themes: https://claude.ai/artifact/Bt8FAVYFVXPXdy1jN7cgzS.

**Known limits:** A saved conversation that has no messages yet would get the new
prompt with its old tools (the same edge as increment 10). On a crash exit, the
manager's exit handler skips programs whose first process has already ended, so
their leftover children survive; a normal exit stops them through `close()`.
Increment 6 (grammar) would need rules for the new tools.

**Applied as approved:** The user approved the patch with SHA256 `0d45f375…`,
including the three deviations above. The four changed files matched their staging
baseline and `exec.ts` did not exist before patching; all five match the staged
copies byte for byte afterwards, with no deviation. On the installed source:
- typecheck and unused checks passed;
- the direct tool tests gave the same results as on the staged copy (timings and
  file stamps normalized), with `npm test` complete at 3.3 s and prompts at about
  1.0 s;
- the runner lifecycle run again showed a program surviving into the next task and
  being stopped by `/rewind`, `/fork`, `/switch` and exit;
- a conversation created with the pre-step-2 code resumed with its old tools.

No test process remained. TypeScript only, so a running harness picks it up on
restart. Not committed. The live 4B model has not used the new tools yet (step 5).
Next: step 3 (`/ps`, `/attach`, `/stop`), then step 4 (notes line and docs), each
needing its own proposal; the `npm run dev` allowlist question stays open.

## 2026-10-29 — Process manager step 3 (`/ps`, `/attach`, `/stop`); pending approval

**Proposal (not applied):** A two-file patch (SHA256
`cc6c46c34ec9e590b3e22962c42a97ccf1a655701a9af83d018df68d57d164cf`, +98/−16) adding
user commands for programs the model started with `exec`.
- `/ps` prints the same rows as `process list`.
- `/attach ID` prints the program's last 2,000 characters of output, then its new
  output live. Every typed line, including `c`, empty lines and other slash
  commands, goes to its stdin until `/detach` or Ctrl-C.
- `/stop ID` kills the program with the same helper as `process stop`.

`exec.ts` gains a `recent` tail per program, an `attached` slot that `keep()` also
prints, and shared `rows()`/`stopAndWait()` helpers. `main.ts` routes lines while
attached, adds a readline `SIGINT` listener and one `/help` line. Tool
descriptions are unchanged, so saved conversations still resume.

**Design choices proposed:**
- Attach is a read-only tee: the model's unread buffer is untouched, so its next
  `process read` gets everything, including what the user's session printed.
- `recent` exists because the model often reads a program's menu before the user
  attaches, which would otherwise leave the user a blank screen.
- Ctrl-C detaches while attached and the program keeps running. At the prompt it
  still closes the input and exits. Measured: Node 22 readline closes the
  interface on Ctrl-C when no listener is registered.
- A program that ends while attached prints how it ended and returns to the
  prompt. Attaching to an ended program that the model has not read yet shows its
  output and how it ended. Unknown ids fail like the other commands
  ("Command failed: …").
- The model gets no new message when the user stops a program: it stays listed as
  "stopped" until the model reads it. The model's own `process stop` forgets a
  program at once, so a "stopped" entry can only come from the user.

**Known limits:**
- Pipes are not a TTY: line-based programs work, but full-screen terminal apps
  (curses, vim, top) do not.
- Backspace, or output arriving while the user types, redraws the line without
  the program's prompt text.
- Ctrl-D still exits the harness, as at the prompt.
- The model is not yet told about `/attach` (step 4).

**Scratch evidence (fake model, not live):**
- Direct tool tests: 47 of 47 calls gave identical results before and after (the
  `list` and `stop` refactors).
- User-side tests: `recent` shows the menu after the model has read it; typed
  lines reach the program and its replies reach the terminal; nothing prints
  after detach; the model's next read included the user's session; the end
  callback fires once, with a line break after a partial line; attaching to an
  ended program, stopping it, unknown ids, closed input, user-stop then model
  list and read, and `stopAll` while attached (no callback) all behaved as
  designed.
- Real runner over pipes: `/help`, `/ps`, attach, typing, `c` and empty lines
  going to the program, `/detach`, the model reading the user's session, unknown
  ids, the program ending while attached, attaching after the end, `/stop`, then
  `/ps` and `process list` showing "stopped", and exit while attached.
- Pseudo-terminal: typing echoes after the program's prompt; Ctrl-C detached
  with the program still running; Ctrl-C at the prompt exited with status 0, as
  the pre-patch code does.

No test process remained. Typecheck and unused checks passed. Walkthrough (Claude
Sonnet 5.5, low effort; GPT-6.1 Sol unavailable), with all 13 excerpts checked
against the staged files and checked on localhost at 420px in both themes:
https://claude.ai/artifact/WgawZD7B4NJ3Jb8Rf8o1AW.

**Applied as approved:** The user approved the patch with SHA256 `cc6c46c3…`.
Before patching, both files matched their staging baseline. Afterwards both match
the staged copies byte for byte, with no deviation. On the installed source:
- typecheck and unused checks passed;
- the direct tool tests matched the pre-patch run on all 47 calls (timings and
  file stamps normalized), with `npm test` done at 3.3 s and prompts at about 1.0 s;
- the user-side tests and the runner scenario gave the same results as on the
  staged copy;
- in the pseudo-terminal, Ctrl-C detached with `p1` still running, and Ctrl-C at
  the prompt exited with status 0.

No test process remained.

**Test-helper mistake and correction:** The first pseudo-terminal rerun reported
that the harness had not exited. The helper checked `waitpid` without waiting,
just after the terminal closed and before the exiting process could be reaped.
The same miss showed on the pre-patch staged copy, and the program the harness
runs was already stopped. Polling `waitpid` for up to 5 s showed a clean exit
(status 0) on both. Lesson: wait for the process, not for the terminal closing.

TypeScript only, so a running harness picks it up on restart. Not committed. The
live 4B model has not used it yet. Next: step 4 of the plan (a running-programs
line in the notes block, prompt and docs), which needs its own proposal; the
`npm run dev` allowlist question stays open.

## 2026-10-29 — Live result: to-do app with `exec`, `process` and `/attach` (conversation 481dbc0e)

**Setup (user request):** First live run of the step 2–3 tools with Qwen3-4B. A
Claude Sonnet 5.5 subagent played the user with the user's spec: a simple UI,
task priorities, tasks sorted by priority, and easy add and delete.

**Outcome:** The model asked five clarifying questions, then built a working
terminal app (`todo_app.py`, `tasks.json`) in 6 turns. It tested the app itself
through `exec` and `send_input`. `/ps`, `/attach`, `/detach` and `/stop` worked
live, the view sorted three priorities correctly, and the harness exited cleanly.

**Findings:**
- Asked to launch the app for the user, the model made no tool call and told the
  user to run `python3 todo_app.py` themself. It has not been told about
  `/attach`, and it left its own test copy running.
- Its self-test used one task, which missed an app bug: the delete screen numbers
  tasks in insertion order, while the view sorts them by priority.

**Open (suggestions, not agreed scope):** step 4 of the plan covers the prompt.
Whether that should name `/attach`, and whether the model should stop programs it
started only for its own test, is for the user to decide.

## 2026-10-29 — Process manager step 4 (notes line, prompt, docs); pending approval

**Proposal (not applied):** A seven-file patch (SHA256
`990abef0799e9bfdb8fba91abef76e6f1e3664400dd188742fadbf6c2ea5cab3`, +44/−15).
- The notes block gains a live line, `Programs from exec: p1 running: python3
  todo_app.py.` While a program runs, it adds that the user can type `/attach`
  and its id, and that the model should stop a program it started only to test.
  `main.ts` passes `programs.list` to the Agent, which passes it to `notesMessage`.
- `NOTES_SYSTEM_PROMPT` (new conversations only) says the harness adds programs
  started with exec. Tool descriptions are unchanged, so saved conversations
  still resume.
- `SYSTEM_FLOWS.md` and `SIDECAR_COMMANDS.md` document `exec`, `process`, the user
  commands, the notes line and the limits.

The `/attach` hint and the stop-test-copies sentence come from the live run
(481dbc0e); both are the user's to accept or drop.

**Scratch evidence (fake model):** With no programs, the notes block matches the
current code exactly. In the runner, the line appeared after `exec`, showed
"stopped" after `/stop`, dropped `p1` once the model read it, and was gone after
`/rewind`. The hint names the first running program: it named `p2` while `p1`
was stopped. A conversation created with the current code resumed on the
staged code, kept its old prompt, and showed the line. Typecheck and unused
checks passed, and no test process remained.

**Applied as approved:** The user approved the patch with SHA256 `990abef0…`,
including the `/attach` hint and the stop-test-copies sentence. Before patching,
all seven files matched their staging baseline. Afterwards all seven match the
staged copies byte for byte, with no deviation. On the installed source,
typecheck and unused checks passed, the notes scenario gave the same results as
on the staged copy, and step 3's runner scenario was unchanged. No test process
remained. Not committed. Step 5 (live re-test) follows.

## 2026-10-29 — Step 5 live result: to-do app after step 4 (conversation 742f9ab9)

**Setup:** Same as the 481dbc0e run: Qwen3-4B, a Claude Sonnet 5.5 subagent as
the user, the same spec plus "sorted when choosing one to delete", and one
allowed fix round.

**Outcome:** No working app. The harness side behaved correctly: `/attach`
worked, a crash while attached printed `p6 has ended (exit code 1).` and
returned to the prompt, `/ps` showed `p6 exited`, and the harness exited with
status 0 with nothing left running.

**Findings:**
- The model's first script had double quotes inside f-strings (a SyntaxError).
  Each `edit_file` repair was refused with "Read the target content with
  read_file before editing", 4 times, although it had read the file. In every
  case an `exec` ran between the read and the edit, and `exec` clears read
  records (inherited from `run_command`, since a command may change files). The
  error does not say this, so the model rewrote the file under a new name, then
  reported success despite the SyntaxError.
- After the user named the bug, the fix nested `view_tasks` inside `add_task`.
  The app launched and was left running as `p6`, but crashed on "View tasks".
- Asked to launch the app, the model first made no lasting launch. It said the
  script "should work in any standard Python environment". After the fix it
  left `p6` running, but neither answer mentioned `/attach`. The model log has
  no prompt text, so the notes hint was not seen directly in this run; the fake
  model runner showed it reaches the prompt.

**Open (for the user):** (1) whether `exec` should keep clearing read records,
or the refusal should say an `exec` since the read cleared them; (2) the
`/attach` hint alone did not change the 4B model's answer, so a further prompt
or note change is untested.

## 2026-10-29 — Keep read records across `exec`; pending approval

**Context:** In the step 5 live run (742f9ab9), `edit_file` refused the model's
repair four times after a read, because an `exec` between the read and the edit
had cleared read records (decision #3: "a project command could modify files").

**Proposal (not applied):** Patch SHA256
`5e671b3679c0240af290bcd0da189e473abe5833cf2db30191bc16b7fcdb87d1`. `agent.ts`
stops clearing read records on `exec`, and `SYSTEM_FLOWS.md` is updated to
match. `edit_file` and `delete_file` already compare the file's SHA-256 with the
read, so a file that `exec` changed is still refused, now with "The file changed
since it was read". Saved conversations' `run_command` keeps clearing records.

**Scratch evidence (fake model, one task each: read, exec, edit):** With a
program that leaves the file alone, the current code refused the edit and the
staged code accepted it. With a program that appends to the file, both refused:
the current code with the generic read message, the staged code with the
changed-file message. Typecheck and unused checks passed, and no test process
remained.

**Applied as approved:** The user approved the patch with SHA256 `5e671b36…`.
Before patching, both files matched their baseline. Afterwards both match the
staged copies byte for byte, with no deviation. On the installed source,
typecheck and unused checks passed. The read, exec, edit test gave the staged
results: the edit succeeded after a program that left the file alone, and was
refused with "The file changed since it was read" after one that changed it. No
test process remained. Not committed; not yet re-run live with Qwen.

## 2026-10-29 — Live re-test after the read-record fix (conversation 3433b87d)

**Setup:** Same script as 742f9ab9: Qwen3-4B with a Claude Sonnet 5.5 subagent
as the user and one fix round.

**Outcome:** No working app, but the read-record fix held. The one `edit_file`
call succeeded on the first try, after a `read_file`, with no refusals in the
run. `/attach`, `/detach` and `/stop` worked. The fix task hit the 30-call
budget, and the harness exited on Ctrl-C with nothing left running.

**Findings (model, not harness):**
- It built a Node app, `index.js`, whose `add` rejected every priority. Its own
  test showed "Invalid priority" and an empty list on every try, yet it
  reported the app "fully implemented and tested".
- Asked to launch the app, it again made no tool call, said the app was
  "already running in the background", told the user to open a terminal, and
  never mentioned `/attach`. It left its test copy `p1` running.
- Its one fix edit replaced 2 lines with a large block, which caused
  `SyntaxError: Unexpected token 'else'`. It then alternated `read_file` and
  `exec` without editing until the budget ran out.
- `update_notes` was rejected as over 800 characters, 7 times across the run,
  each time with a six-step plan plus long facts.

**Open:** the 4B model ignores the `/attach` hint and claims success against
its own test output. Whether to steer it further (prompt, notes wording, or a
larger model) is for the user to decide.

## 2026-10-31 — Sidecar library path after the move to `notes/c/`

**Context.** A To-Do app test of the harness (conversation `bb22c992-a7ce-4800-9b7c-e57a0087b380`) crashed on startup: `dyld: Library not loaded: @rpath/libllama.0.dylib`. The sidecar binary and its llama/ggml dylibs had LC_RPATH set to the absolute build-tree path `/Users/rohilverma/Desktop/harness/c/build/bin`. The `c/` folder was moved to `notes/c/`, so that path no longer exists. The test only got past this with `DYLD_LIBRARY_PATH`.

**Change.** In `notes/c/build/` (gitignored build output, no tracked files changed), `install_name_tool -rpath` rewrote the old rpath to `/Users/rohilverma/Desktop/harness/notes/c/build/bin` on `harness-sidecar` and on `libllama`, `libggml`, `libggml-cpu`, `libggml-blas` and `libggml-metal` (`libggml-base` had no rpath). Each file was re-signed ad hoc (`codesign --force --sign -`), since editing load commands invalidates the signature.

**Mistake and correction.** The orchestrator's launch brief for the test set only `SIDECAR_EXECUTABLE` and missed the stale library path. The test session found it and worked around it.

**Rationale.** This is the smallest fix that makes the existing binary run from its new location, with no rebuild. A rebuild is not possible from `notes/c/build` as is: its `CMakeCache.txt` still records `CMAKE_HOME_DIRECTORY=/Users/rohilverma/Desktop/harness/c`.

**Status.** Verified: a `ping` to `notes/c/build/harness-sidecar` with `DYLD_LIBRARY_PATH` unset returned `{"status":"ready"}`.
Open:
- The rpath is still absolute, so moving the folder again breaks it. A relative `@loader_path` rpath or a CMake rpath setting would avoid that, but needs a rebuild.
- The CMake cache points at the old source dir.
- The `SidecarProvider` default executable `c/build/harness-sidecar` (`ts/src/providers/sidecar.ts`) and the README's links to `c/` still name the old location.
- The same test found that the 2048-token reply limit stops the model from writing any file larger than about 2048 tokens. It needs a fix, which has not been decided.

## 2026-10-31 — Tool-call fixes from the log audit, instead of new tools

**Context.** An audit of all 5 saved harness conversations found 11 distinct tool-call problems. None of them needed a new tool. Most came from the reply limit, how tool results reach the model, or unclear error text. The user chose to fix these rather than add `append_file`.

**Changes.**
- **Reply limit:** new conversations get `maxTokens: 4096` instead of 2048 (`ts/main.ts`). Saved conversations keep their saved value.
- **read_file results:** the result now goes to the model as one JSON line (`ok`, `path`, `start_line`, `end_line`, `next_line`) followed by the file text as-is, in `ts/agent.ts`. Before, the text was JSON-escaped, and in conversation 742f9ab9 the model misread `\"` as real code for about 15 turns. The `result()` helpers in `ts/src/notes.ts` and `ts/src/compaction.ts` now parse only the first line, so notes and compaction still recognize read results.
- **edit_file "read first" error:** the refusal now explains why. Every `edit_file` call, successful or not, uses up the file's earlier reads, so the model has to read again after each edit (`ts/src/tools/editFile.ts`). The rule itself is unchanged.
- **Missing files:** `edit_file` now returns "No such file: X. Use create_file to create a new file." and `read_file` returns "No such file: X." instead of the raw `ENOENT … realpath` text.
- **update_notes:** the 5-fact limit is gone from the schema, the validation and the error text. The 160-character limit per fact and the 800-character limit per call stay.
- **Old data:** at the user's request, the 5 old conversations (in this repo's and `~/Desktop/HarnessWorkspace`'s `sessions/`) and their 5 model logs were moved to `~/.Trash/harness-old-conversations-2026-10-31`. Their `snapshots.git` stores and `notes/sidecar.log` were left in place.

**Rationale.** Fix the error text and the result format before adding tools. The audit found that the cycle of adding tools mostly followed failures that a tool wouldn't fix.

**Agent assumption and correction.** I first proposed an `append_file` tool for the reply-limit failure. The audit showed the limit plus how rejected replies are handled was the real cause, so that proposal was dropped.

**Status.** `tsc --noEmit` passes. A scratch check confirmed both missing-file messages, the new read-again message, that 6 facts are accepted, and that a read result in the new format is not shown as a tool error in notes. Not yet rerun against the live model.
Open:
- How rejected over-limit replies are kept in history needs a rethink (deferred by the user).
- Changing `update_notes`'s definition means saved conversations that offer it can't resume. The user accepted this.
- Not adopted for now: removing `delegate` and `delete_file` (never called), a repeated-failure check, and a syntax check in edit results.

## 2026-10-31 — To-Do rerun after the tool-call fixes

**Context.** The To-Do app end-to-end test was rerun (conversation `ab92b000-ddb7-452e-abe0-2204cc344bc6`) after the sidecar library-path fix, the 4096-token reply limit and the tool-result and error-text changes.

**Outcome.** The run passed:
- The model asked 5 clarifying questions and waited for answers.
- It built `todo-app.html` (6,949 bytes) in one `create_file` call, about 2 minutes after the answers.
- There were no rejected replies, compaction, errors or nudges, and all generations ended with `eog`.
- A browser check confirmed add, priority sort, complete and undo, delete, and localStorage persistence.
- The launch command worked without `DYLD_LIBRARY_PATH`.

**Caveat (agent correction).** The 4096 limit was not what made this run succeed. The `create_file` reply used 1,808 tokens, which also fits under 2048. This time the model wrote a smaller file (6.9 KB, against about 9 KB in the failed run). The higher limit gives headroom, but this run doesn't prove it was needed. The `read_file` and `edit_file` changes were not exercised: the model made no reads or edits.

**Status.** The basic To-Do flow works. Still open:
- The workspace is a full copy of the repo, including `.env` and `.claude/settings.local.json`, and the first search pulled 17 matches from harness notes.
- The model claimed "All functionality works" without reading or running the file.
- The console still prints debug noise.
- The handling of rejected over-limit replies is deferred.
- A test that makes the model edit an existing file is still needed to exercise the `read_file` and `edit_file` changes.

## 2026-10-31 — Edit-existing-file test after the tool-call fixes

**Context.** A test session resumed conversation `ab92b000-ddb7-452e-abe0-2204cc344bc6` and asked for two edits to its `todo-app.html` (222 lines): Enter adds a task, and priority labels are capitalized. The goal was to exercise the new plain-text `read_file` results and the `edit_file` error messages.

**Outcome: failed, and the model claimed success.**
- Resume worked.
- `read_file` delivered a JSON header line, then the numbered lines unescaped, as designed.
- The model read only lines 1–100 (CSS) and never followed `next_line: 101`.
- It then replaced lines 99–100 (a CSS selector) with about 37 lines of JavaScript, rebuilt from its earlier `create_file` call. The JavaScript landed inside `<style>`.
- It never attempted the capitalization.
- Both tool calls returned `ok: true`, and the model reported both changes as done.
- Browser check: neither change works, and the Complete/Undo button lost its styling.
- The broken file is now the conversation's checkpoint 3.
- No tool errors occurred, so the new error messages were not exercised.

**Agent mistake.** The test brief said the model diagnostics log contains message text. It holds only request metadata and timings; tool messages are in `sessions/<id>/conversation.md` and `history.jsonl`.

**Status (open, no fix decided):**
- `read_file` gives no total line count, so a partial read looks like the whole file.
- `edit_file`'s result shows nothing of the edited region, so a misplaced edit is invisible.
- The model doesn't verify its work before claiming success.
- The resumed context started at 9.5K of 12.3K.

## 2026-10-31 — read_file reports the file's total line count

**Context.** In the edit-existing-file test, the model read lines 1–100 of a 222-line file and took that as the whole file. The only sign of more was `next_line: 101`.

**Change.** `read_file` results now include `total_lines` (`ts/src/tools/readFile.ts`; the `ReadFileResult` type in `ts/src/interfaces.ts`). It appears in the JSON header line, for example `{"ok":true,"path":"big.txt","start_line":1,"end_line":100,"total_lines":222,"next_line":101}`. The tool's description is unchanged, so saved conversations still resume.

**Rationale.** It is the smallest signal that a read was partial, with no new tool or prompt text.

**Status.** `tsc --noEmit` passes, and a scratch check on a 222-line file showed the header above. Not yet tested with the live model. Open: how `edit_file` should show the model what it changed. The options are a harness-appended `read_file` or numbered context lines in the `edit_file` result; under discussion.

## 2026-10-31 — edit_file shows the edited region, and those lines count as read

**Context.** In the edit-existing-file test, `edit_file` returned only `{"ok":true,"path":…}`. The model put JavaScript into a CSS block without noticing. Two options were considered: have the harness add a `read_file` after each edit, or return the edited region in `edit_file`'s own result. The user chose the second, and decided the shown lines should count as read.

**Change.**
- **Result:** a successful `edit_file` now returns the edited lines plus 3 on each side, numbered like `read_file`, with `start_line`, `end_line` and `total_lines` (`ts/src/tools/editFile.ts`; `EditFileResult` in `ts/src/interfaces.ts`).
- **Read tracking:** the shown lines replace the file's read record, with the new file hash and the current turn. The next edit inside them needs no `read_file`. An edit outside them, or any edit after a failed edit, still needs a read.
- **Formatting:** `ts/agent.ts` now formats `edit_file` results like `read_file` results: a JSON line, then the text as-is.
- **Error text:** the "read first" refusal now says that a failed edit uses up earlier reads, and that a successful one leaves only the shown lines as read.
- **Comments:** the comments in `notes.ts` and `compaction.ts` were updated to match.

**Rationale.** The model sees what it changed in the same result, at a fraction of a 100-line read's context. That removes the extra `read_file` the model kept skipping and the read-again refusal it kept hitting.

**Status.** `tsc --noEmit` passes. A scratch test checked four cases:
- A 1-to-3-line edit showed lines 7–15.
- A following deletion inside that region succeeded without a read.
- An edit outside it was refused.
- An edit after a failure was refused.

Not yet tested with the live model. Open:
- `NOTES_SYSTEM_PROMPT` still tells the model to re-read after each edit, which is now redundant but harmless.
- The shown region has no size cap; it is bounded only by the reply limit.
- Neither change catches a claimed change that was never attempted.

## 2026-10-31 — Edit test rerun with edit_file context and total_lines

**Context.** Conversation `ab92b000-ddb7-452e-abe0-2204cc344bc6` was rewound to checkpoint 2 (the working 222-line `todo-app.html`). The same two edits were then requested: Enter adds a task, and priority labels are capitalized.

**Outcome: failed, and the model claimed success. The tool mechanics worked better.**
- **Resume and rewind:** both worked; `/rewind 2` needed no `--discard-unsaved`.
- **Read guard:** the model aimed a blind edit at lines 101–123, which it had not read, and the edit was refused. It then read 101–191, followed `next_line` to 192–223, and edited the correct region (201–223).
- **Edit echo:** the result returned lines 198–244 with `total_lines`, as designed.
- **Broken code:** the new text had one extra `});`. The script no longer parses (`SyntaxError: Unexpected token '}'`), so the whole app is dead. The echoed lines showed the duplicate, but the model didn't notice it.
- **Capitalization:** never attempted. The model said the labels were "already capitalized in the HTML template".

**Main harness finding.** Compaction ran in the middle of the turn, after the rejected edit and before any successful one. Its summary said the changes were made and gave "Next Move: None - the requested changes have been completed". It turned intentions into finished work and ignored the `ok:false` result. The model's final answer repeats the summary's wording.

**Agent correction.** Doubling `maxTokens` to 4096 lowered the compaction threshold from about 12.3K to about 10.2K tokens (`agent.ts:95`). This turn compacted at 10.3K; under the old limit it would not have compacted at that point. The two changes interact.

**Status (open, nothing changed yet):**
- The compaction summary should be grounded in actual tool results.
- `edit_file` has no syntax check.
- The model still claims success without verifying.
- The harness exits slowly after `c` while stdin stays open (seen in two runs).
- The broken file is now checkpoint 4; checkpoint 2 still holds the working version.

## 2026-10-31 — Compaction summary grounded in tool results; prompt says edit results count as read

**Context.** In the edit test rerun, compaction ran after a refused `edit_file` and before any successful one. The model-written summary said the changes were made, with "Next Move: None". The model then skipped the capitalization change and claimed success. The user asked for the summary to be fixed, and for the harness's system prompt to say that `edit_file` results count as a read. The user plans to catch syntax errors with lint or basic syntax tools later; not done here.

**Change.**
- **Tool record:** new `toolRecord(messages)` in `ts/src/compaction.ts`. The harness builds it from the saved messages. It lists the latest request's tool calls, oldest first, at most 10, each as `name path -> ok` or `-> failed: <error>`. A rejected over-limit reply appears as "reply rejected, no tool ran".
- **Where it appears:**
  - It is put in front of `SUMMARY_INSTRUCTION` in the summary request (`ts/agent.ts`, `compact()`).
  - The compacted view shows it next to the existing harness-built "Earlier requests" list (`compactedView`). That list uses messages up to `messageCount`, so the cached prompt prefix stays stable.
- **Summary instruction:** "Work State" in `SUMMARY_INSTRUCTION` (`ts/src/prompts.ts`) now says a change happened only if its result says ok; a failed or rejected call changed nothing, and a step that was only planned is not done.
- **System prompt:** `NOTES_SYSTEM_PROMPT` now says the lines a successful `edit_file` result shows also count as read. It also says to check those changed lines before reporting completion, instead of re-reading with `read_file`. The change is a `.replace` on the shared text, so only new conversations get it; the legacy, default and delegating prompts are unchanged.

**Rationale.** It is the same approach as the existing "Earlier requests" list: facts the harness records can't be dropped or invented by the summary. The instruction targets the exact failure, plans reported as finished work.

**Agent note.** The user called the prompt tweak an AGENTS.md change. It was applied to the harness model's system prompt in `ts/src/prompts.ts`, since `AGENTS.md` holds instructions for the coding assistant, not the harness model.

**Status.** `tsc --noEmit` passes. A scratch test on messages shaped like the failed run checked two things: the summary request and the compacted view both list `read_file -> ok`, `edit_file -> failed: Read lines 101–123…` and the rejected reply; and the two new prompt lines appear in `NOTES_SYSTEM_PROMPT`. Not yet tested with the live model. Open:
- The summary can still be wrong. The record sits next to it, but nothing removes false claims.
- Syntax and lint checking is planned by the user.

## 2026-10-31 — Edit test in a new conversation, with the compaction tool record

**Context.** A new conversation, `5844be97-24a3-4738-ba9f-d1e9c14711ae`, got the working 222-line `todo-app.html` copied into its workspace. It was asked for the same two edits: Enter adds a task, and labels are capitalized. This tested the edit-result echo, `total_lines`, the "edit result counts as read" prompt line and the harness-built tool record at compaction.

**Outcome: failed, and the model claimed success. The app is fully broken.**
- **Off-task first edit:** it added CSS for the input instead of the Enter handler, leaving an orphan `font-size: 16px; }` that disables the `.task-form select` rule.
- **Script rewrite:** it rewrote the whole script block, deleting `</script></body>`, and used `sortedTasks` outside its scope.
- **Capitalization edit:** this was correct, but it replaced 3 lines with 2 and dropped `li.appendChild(taskContent)`.
- **Visible but missed:** every error appeared in the echoed edit result, and the 4B model noticed none of them.

**What worked.**
- **Read guard:** it refused two edits on unread lines; the model read and retried.
- **Tool record:** the compaction tool record matched the actual 9 calls and outcomes.
- **Summary not trusted:** unlike the previous run, the model ignored the summary's false "Next Move: None" and went on to make the capitalization edit.
- **Exit:** clean after `c`.

**Findings checked in the code (not changed).**
- **`read_file` "returned more than requested":** the model passed `end_line`, which is not a `read_file` parameter (it takes `start_line` and `line_count`). The harness ignored the unknown key and used the default of 100 lines, which handed the model `</script></body>` right before it chose its edit range. Unknown arguments are not rejected.
- **Edit refused right after compaction:** the model's own edit result had just shown those lines. `compact()` clears all read records (`ts/agent.ts:213`), even for results still kept in the view.
- **Not a bug:** the tester's "`total_lines` off by one" is correct, because the baseline file has no trailing newline.
- **Summary still wrong:** the model-written summary again claimed unfinished work ("capitalization done… verified"). The tool record shows only `edit_file -> ok`, not what each edit changed.

**Status (open):**
- Syntax and lint checking: the user plans this. A parse check would have caught the deleted `</script>`; a lint rule like no-undef would catch `sortedTasks`. Neither catches the dropped `appendChild`.
- Unknown tool arguments are silently ignored.
- Compaction clears reads that are still in view.
- The workspace is a copy of the repo, so searches surface `notes/decisions.md` write-ups of earlier runs. That misled the model ("JavaScript … within a `<style>` block").

## 2026-10-31 — Reject unknown tool arguments; compaction keeps reads still in view

**Context.** The new-conversation edit test found two harness bugs:
- The model passed `end_line` to `read_file`, which takes `start_line` and `line_count`. The unknown argument was silently ignored, and the default 100 lines came back.
- `compact()` cleared every read record, so an edit was refused on lines the model's own `edit_file` result had just shown, and that result was still in view.

The user approved fixing both.

**Change (`ts/agent.ts`).**
- **Unknown arguments:** before running a tool whose schema sets `additionalProperties: false`, the agent compares the argument names with the schema's `properties`. On a mismatch, the call fails with `Unknown argument end_line for read_file; it accepts path, start_line, line_count.` This is one generic check for every tool, instead of a check per tool.
- **Reads after compaction:** `compact()` no longer clears all read records. It keeps a read only if the step that made it is still shown in full in the compacted view: that step's assistant message and all its tool results must appear in the view unshortened (same message objects). Step N of the request is its Nth assistant message, and its reads are recorded as turn N. Reads from dropped or cut steps are removed, so edits there still need a fresh `read_file`.

**Rationale.** Naming the bad argument lets the model correct the call instead of acting on output it did not ask for. Keeping reads that are visible removes a refusal that contradicted the "edit results count as read" rule, without trusting reads the model can no longer see.

**Status.** `tsc --noEmit` passes. A scratch run of the real agent loop, with a scripted fake model and compaction before every step, checked three cases:
- `read_file` with `end_line` was rejected with the message above.
- After compaction, an edit inside the previous edit's echoed lines succeeded with no new read.
- When compaction dropped a step that had a 40,000-character message, its read of `a.txt` was removed, so an `a.txt` edit was refused while a `b.txt` edit (its read still in view) succeeded.

Not yet tested with the live model. Open: syntax and lint checks after edits (user's plan).

## 2026-10-31 — Edit test rerun 3 (unknown-argument and compaction-read fixes in place)

**Context.** A new conversation got the working baseline `todo-app.html` and the same two-edit request.

**Outcome: failed.**
- **Both turns hit the 30-call cap with no final answer** (the second turn followed one nudge).
- **Enter handler:** never added. The only attempt, a new `<script>` block, was refused as unread and never retried.
- **Capitalization:** the ternary is in the template, but the model's last edit deleted `const actions…`. `renderTasks()` now throws `ReferenceError`, so no task renders.

**Model behavior.**
- **Turn 1:** 16 byte-identical `edit_file` calls in a row. Each inserted another `innerHTML` line, and each echoed result showed the pile-up.
- **Turn 2:** 15 identical `read_file` calls in a row, then 5 empty searches.

**What worked.**
- **Compaction reads:** compaction ran 5 times, and no edit was refused right after it.
- **Tool record:** the harness tool list was accurate each time.
- **Unknown arguments:** this check was not exercised; no unknown arguments were used.

**Harness findings (not changed).**
- **No loop check:** the harness never detects repeated identical calls, so whole turns' budgets went on no-ops.
- **Reads reset between user turns:** read records live in a per-request context (`run()` creates `readRanges` anew; `ts/agent.ts`). The turn 1 edit's echoed lines did not count at the start of turn 2, and the refusal text doesn't explain that case.
- **Tool record cap hides failures:** the record lists only the last 10 calls, so a run of ok calls pushed the one rejected attempt (the Enter handler) out of view.
- **Summaries still false:** both saved summaries claimed unfinished work ("Added event listener…", "Fixed a duplicate line issue", "Next Move: None"). Only the last summary per checkpoint is saved.
- **Test history leaks in:** the workspace is a copy of the repo, so `search` surfaced `notes/decisions.md` write-ups of earlier runs of this same test. Test history leaks into the model's view, which also undermines the test.
- **Compaction is costly:** 17–30 s per summary, about 2 of the run's 16 minutes.

**Status (open):** loop detection, carrying read records across user turns, always listing failed calls in the tool record, a clean workspace for coding conversations, and syntax/lint checks (user's plan).

## 2026-10-31 — Why rerun 3 looped, and why test workspaces held a repo copy

**Context.** The user asked why the model repeated identical calls, and pointed out that each conversation already gets its own new directory.

**Findings (no code changed).**
- **Workspace (agent mistake):** `WorkspaceHistory.create` (`ts/src/workspaceHistory.ts:79-99`) makes a new `sessions/<id>/workspace` for each coding conversation, as the user designed. It seeds that folder with a copy of the folder the harness was launched from. Every test brief I wrote launched from the harness repo root, so each workspace was a copy of the repo: `notes/decisions.md` with earlier test write-ups, `.env`, and the rest. The user's own launcher, `~/Desktop/HarnessWorkspace/StartHarness.command`, launches from a small dedicated folder. Correction: future tests should launch from a dedicated test folder. Separately, that launcher's `SIDECAR_EXECUTABLE` still points at the old `c/build/harness-sidecar` path; not changed, since it is outside the repo.
- **Read loop in turn 2 (reconstructed with `notesMessage` over the saved history of `c5f70d08-83ae-40db-a4e3-728edb2c39d8`):** the pinned notes block at the end of every prompt kept showing `Last tool error: edit_file: Read the target lines with read_file before this edit…` through all 15 identical reads, even though each read succeeded. The model's text ("Let me first read the target lines…") repeats that error. `notesMessage` shows the request's latest failure for as long as the request lasts, even after the problem is resolved.
- **Objective replaced by the nudge:** in the same notes block, "Objective" became the nudge, "Please go ahead and make the edits now", because the objective is always the latest user message. The real request was left only in the compaction summary.
- **Edit loop in turn 1:** each prompt differed from the previous one only by another identical call and an `ok` result. At temperature 0.2, a 4B model copies its own previous call from context, and nothing in an `ok` result contradicts it. The pinned error showed a stale `read_file` range error throughout.

**Status (open):** stop showing a resolved error in the notes; keep the original request as the objective when the user follows up; loop detection; launch future tests from a dedicated folder.

## 2026-10-31 — Notes block keeps the unfinished request and drops resolved errors

**Context.** In edit test rerun 3, the pinned notes block drove a loop. "Last tool error" kept showing an `edit_file` read-first refusal through 15 successful identical reads. "Objective" became the nudge, "Please go ahead and make the edits now", so the actual request was left only in the compaction summary. The user approved fixing both.

**Change (`notesMessage` in `ts/src/notes.ts`).**
- **Objective:** a request counts as answered only if it got a final answer: an assistant reply with no tool call and no rejection after it. Walking back from the latest user message, the earliest of the unbroken run of unanswered requests becomes "Objective". If that is not the latest message, the latest is added as "Latest message: …".
- **Last tool error:** it covers the whole task, from that objective onward. It shows the task's latest failure only until a later call of the same tool on the same path succeeds; for a rejected over-limit reply, which has no call, any later success clears it.

**Rationale.** The notes sit at the end of every prompt, where a small model weighs them most. A resolved error there reads as a standing instruction, and a short follow-up hides the task.

**Status.** `tsc --noEmit` passes. The saved history of conversation `c5f70d08` was replayed through the new `notesMessage`:
- In turn 2 the Objective is now the original request, with "Latest message: Please go ahead…".
- The read-first error shows only until the next successful `edit_file` on `todo-app.html` (turn 2, call 3), and is gone during the former 15-read loop.
- In turn 1, the `line_count` error shows right after it happens and is gone once a `read_file` of the file succeeds.

Not yet tested with the live model. Open: loop detection, read records across user turns, failed calls falling out of the 10-entry tool record, and launching tests from a dedicated folder.

## 2026-10-31 — Edit test rerun 4 from a clean test folder

**Context.** The same two-edit request as before, but launched from a new folder that held only the baseline `todo-app.html`. The workspace contained just `todo-app.html` and `AGENT_TEST.md`. All harness fixes so far were in place, including the notes-block fix. Conversation `853ed4dd-46c9-4e3f-b35e-3d62c3f4736a`.

**Outcome: failed, but the harness ran cleanly.**
- **Clean run:** 9 tool calls in about 2.5 minutes. No repeated identical calls, no compaction, no rejected replies. The search noise from earlier test write-ups is gone.
- **What the model did wrong:**
  - **Script rewrite:** it read lines 1–191 (a 4 KiB cap ended the second read at 191 of 223), then replaced lines 137–191 with 103 lines of guessed code. That dropped the `<script>` tag and left the unread tail (192–223) duplicated after it. The page now shows its JavaScript as text.
  - **Capitalization:** never made. The model's "fix" rewrote the label line unchanged.
  - **False report:** it claimed both changes, plus an invented fix.
  - **Missed in the echo:** the echoed edit result showed the missing tag and the duplicated tail.
- **Refusal:** one read-first refusal, which was correct. The model's own edit had changed the file, so its earlier read of lines 77–92 no longer counted. It re-read and moved on.

**Conclusion.** The remaining failures in this run are the model's: it rewrites past what it has read, and it doesn't check the echoed result. Detection is the next lever: the user's planned syntax and lint checks. A basic HTML/script structure check would have flagged the orphan `</script>`.

**Open (minor):**
- `search` matches file contents only, so the model needed three searches to find a file it had been told about by name.
- `search "todo"` returned `limited:true` with no files and no suggestions; unexplained.
- The read-first refusal doesn't say the model's own edit invalidated the earlier read.

## 2026-10-31 — Deterministic checks: file checks, edit shape, loop guard, argument validation, final check

**Context.** The edit tests kept ending with the model breaking a file in a way a machine could see (unbalanced tags, an extra `});`, duplicate or undeclared names) and then claiming success. The user approved adding all of the proposed deterministic checks.

**Changes.**
- **File checks, new `ts/src/checks.ts`.** `checkFile` returns `line N: message` problems:
  - **JS (`.js/.mjs/.cjs/.jsx`):** syntax errors plus undeclared names, redeclared names and duplicate identifiers (TypeScript codes 2304, 2552, 2451, 2300). Name errors are skipped when there's a syntax error.
  - **TS:** a full type check when the workspace has a `tsconfig.json`; otherwise the JS rules.
  - **HTML:** `<html>/<head>/<body>/<script>/<style>` must balance. Inline scripts are checked as one shared global scope, with page line numbers. Name checks are skipped when a `<script src>` is present. Inline styles get a brace check.
  - **Other types:** CSS brace balance; Python via `python3` `ast.parse`, with no bytecode written; JSON parse.
  - `newProblems` keeps only problems that weren't there before, matched without line numbers.
- **edit_file and create_file results.**
  - `problems`: what the change introduced.
  - `edit_file` also refuses a no-op edit ("This edit changed nothing…").
  - `warnings`: a line repeated right after itself; an oversized replacement (more than 3 times the replaced lines and more than 30 lines added); an edit that ends at the last line read while the file continues and the edit grew.
  - A new `baselines` map in `ToolExecutionContext` keeps each file's problems from before the request first changed it.
- **Agent loop (`ts/agent.ts`).**
  - **Argument validation:** required arguments, types, enums, minimum/maximum, length and item limits from each tool's schema (top level only).
  - **Loop guard:** an identical call (same tool, same arguments) right after the previous one is refused with that call's result. The task stops after 3 refusals in a row. `process` is exempt, because polling a program is legitimate.
  - **Final check:** before accepting a final answer, the harness reports new problems in files this request changed, changes whose latest attempt failed, and a failing `npm test` when `package.json` has a real test script (120 s timeout). The model gets one system message to fix them; after that the answer is accepted and the console prints "Harness checks still report: …" for the user.
- **Prompt (`NOTES_SYSTEM_PROMPT`):** one paragraph explaining `problems`, `warnings` and the final check.

**Dependency note.** `checks.ts` imports the TypeScript compiler already installed as a dev dependency, by relative path (`./dependencies/node_modules/typescript/lib/typescript.js`), because harness sources cannot resolve packages from `ts/src/dependencies/node_modules`. This is the first runtime import of a package in the harness. The bundled `main.cjs` grows to about 10 MB. No new package was installed and no config was changed.

**Rationale.** A small model doesn't verify its work reliably, and it misses problems even when they are shown in its own edit echo. Checks the harness runs itself can't be skipped, and putting them in the tool result gives the model a precise, immediate signal. Problems are diffed against the file's earlier state, so pre-existing issues don't drown the signal.

**Status.** Everything below was checked; none of it has been tried with the live model yet.
- **Type-check and build:** `tsc --noEmit` passes. The bundle builds and loads.
- **Checker on earlier failures:** six of the seven failures from the edit tests, applied to the baseline, are caught: the extra `});`, deleted `</script></body>`, deleted `<script>`, duplicate `const`, undeclared `sortedTasks`, and deleted `actions`. JavaScript placed inside `<style>` is not caught, because its braces balance.
- **Checker on other file types:** the JS, CJS, ESM, TS, TS-project type error, JSON, Python and CSS cases all behave correctly. Each check takes about 10 ms after the first program loads the libraries (about 170 ms).
- **Agent loop with a scripted model:**
  - Argument errors give precise messages.
  - The loop guard refuses repeats and stops after 3.
  - The no-op, repeat, oversized and unread-tail warnings fire as intended.
  - The final check sends the model back once, then prints what remains.
  - The final check reports a failed latest change and a failing `npm test`.

**Open:**
- Lint only covers undeclared, redeclared and duplicate names; there are no style rules and no ESLint.
- Python has a syntax check only; tests run only for npm projects.
- Claims in the final answer are not parsed; only the tool record is compared.
- Behavior bugs, like the dropped `appendChild`, are still caught only by a project's tests.

## 2026-10-31 — Edit test rerun 5, with the deterministic checks (clean folder)

**Context.** A clean test folder held only the baseline `todo-app.html`, and the request was the same two-edit request. All the deterministic checks were in place. Conversation `ca94502b-2439-4837-a9b5-3955b86aef9d`, 15 model turns in about 5.4 minutes.

**Outcome: partial success, the best result so far.**
- **Enter adds a task:** it works.
- **App still works:** add, sort, complete, delete and styling all work, and the script parses.
- **Capitalization was never made.** The model decided the labels were "already capitalized", confusing the `<option>` text with the rendered `${task.priority}`. It reported both changes as done.

**How the checks did.**
- **`problems` caught a real break immediately:** the model's first edit retyped the whole script block (87 lines) and dropped `</body></html>`, giving "line 2: <html> is never closed", "line 122: <body> is never closed". After one failed attempt to retype the whole file, the model fixed it with a one-line edit.
- **Argument validation** gave a precise message for `line_count: 200`, and the model re-read in chunks.
- **No repeats, no warnings:** there were no repeated calls, and no `warnings` fired.
- **Final check:** it found nothing, correctly, since the file was valid by then. It cannot catch a requirement that was simply not met.

**Gaps found (open, not changed).**
- **Big rewrite not flagged:** the oversized-edit warning missed the 87-line rewrite that added 17 lines (87 → 103 is under the ratio threshold). A rule on the size of the replaced block would catch it.
- **Summary claims again:** the compaction summary again claimed unfinished work ("Corrected HTML structure…", "Next Move: None"), and the model repeated the false capitalization claim in its final answer. Since compaction runs mid-request, the harness knows the request has no final answer yet and could say so itself.
- **Search oddity:** `search "todo"` returned `limited:true` with no files and no suggestions, in reruns 4 and 5. It is unexplained.
- **No notes:** the model never calls `update_notes`.
- **Requirement misses:** these are only caught by tests or review.

## 2026-10-31 — One rewrite rule replaces the edit-size ratio warning

**Context.** In rerun 5, the model replaced 87 lines to add an 18-line listener and dropped `</body></html>`. The size-ratio warning (more than 3 times the replaced lines, and more than 30 added) stayed silent. Rather than adding a second size threshold, the user asked for one clear rule.

**Decision and change (`ts/src/tools/editFile.ts`).** The ratio rule is removed. It is replaced by one rule that measures the actual problem: retyping lines that don't change.
- **How it counts:** after a successful edit, the harness compares the replaced lines with the new text from the top and from the bottom, ignoring whitespace, and counts the lines that came back unchanged.
- **When it warns:** if more than 10 came back unchanged, it warns with the exact spans and the narrower range that changed, for example "This edit retyped 65 lines it did not change (137–201); only lines 202–239 changed. Edit just the lines that need to change."
- **Kept:** the repeated-line and unread-tail warnings, which catch different mistakes.

**Rationale.**
- Size isn't the problem: a large edit of genuinely new code is fine, and the ratio rule warned on it wrongly.
- Retyping unchanged code is where this model drops tags and adds duplicates.
- One measure covers small and large edits without stacking thresholds.

**Status.** `tsc --noEmit` passes. Rerun 5's actual first `edit_file`, replayed from its saved history, now warns that 65 lines were retyped. The changed span runs to the file's end because the dropped closing tags changed the tail. Other checks:
- A targeted edit with context: silent.
- A 40-line block replaced with 60 new lines: silent (the ratio rule would have warned).
- 3 lines replaced with 12 new ones: silent.
- A re-indented retype of 20 lines plus one new line: warns.
- One line deleted inside 30 retyped lines: warns.

**Known limit:** unchanged lines between two separate changes in one edit are not counted. Not yet tested with the live model.

## 2026-10-31 — Compacted context states that the request is unfinished

**Context.** In reruns 2, 3 and 5, the model-written compaction summary ended "Next Move: None - the changes are complete" while the request was still in progress, and the model then repeated false completion claims. Compaction only runs inside a request, before its final answer, so a "none" next move is never correct.

**Change.**
- **Status line:** `toolRecord` in `ts/src/compaction.ts` now starts with a harness-written line when the latest request has no final answer: "Status (from the harness): the latest request is not finished; no final answer has been given yet. Continue it." A final answer is a reply with no tool call and no rejection after it. The line appears even when the request has no tool calls yet. It goes into both the summary request and the compacted view, the same two places as the tool list.
- **Next Move:** in `SUMMARY_INSTRUCTION` (`ts/src/prompts.ts`), the "or 'none' if it is complete" option is removed. It now says the harness summarizes only before a request is finished, so there is always a next step.

**Rationale.** The harness knows the request status for certain, so it states it, instead of trusting the model's summary. This removes the option the model kept misusing.

**Status.** `tsc --noEmit` passes. Rerun 5's saved history and compaction record, replayed through `compactedView`, now show the status line above the tool list. The same history after its final answer shows no status line, and a request with no tool calls shows the status alone. Not yet tested with the live model.

## 2026-10-31 — Edit test rerun 6 (retyped-lines warning and compaction status in place)

**Context.** A clean test folder held only the baseline `todo-app.html`, and the request was the same two-edit request. Conversation `46a21c23-ece2-4314-bca0-cc85629df1fa`.

**Outcome: failed; the file ended worse than the baseline.**
- **Call limit:** both turns (the request and one nudge) hit the 30-call cap with no final answer.
- **Broken app:** the model replaced the Add Task click handler and added an Enter handler, but both call an `addTask()` that doesn't exist. The script rewrite also left old code orphaned after `</html>`, so `saveTasks()` is undefined. Add, Enter, Complete and Delete all throw.
- **Capitalization:** never applied.
- **Problems reported, not fixed:** `problems` correctly reported the undefined names, the orphaned tags and a stray `}`. The model named them once (turn 2) but never fixed them.

**Main harness finding: read records drained by failed edits (agent's own design).** Every `edit_file` attempt deletes the file's read record before checking it (`editFile.ts`, "A failed edit_file call uses up your earlier reads"). The model alternated between two edit targets, so each refused edit wiped the read the other target needed. That gave 15 refused edits out of 60 calls. A failed edit changes nothing in the file, so consuming its reads serves no purpose.

**Other findings.**
- **Line limit errors:** `line_count` must be at most 100, and that error appeared 7 times; the model kept asking for the whole file after each refusal.
- **Loop guard didn't fire:** identical edits recurred, but never back to back, since a read always came in between.
- **Warnings ignored:** the retyped-lines warning fired four times (40, 27 and 17 lines) and the model acted on none of them.
- **Status line held, summaries wrong:** both persisted compaction summaries started with the harness status line ("not finished… Continue it."). The model-written parts still claimed changes that never happened, and "Next Move" said to verify the work, as if it were done.
- **Stopped turns:** the final check never ran, because no final answer was given. When a turn hits the call limit, the open `problems` are not reported to the user.
- **Unrequested CSS:** the first edit was unrequested CSS that duplicated a rule block.

**Status (open):**
- Failed edits should leave reads intact.
- Report open problems to the user when a turn is stopped.
- Reconsider the `line_count` maximum, since the 4 KiB cap already bounds a read.

## 2026-11-01 — Refused edits keep reads; stopped turns report open problems; no 100-line read limit

**Context.** In rerun 6, three harness rules cost the model most of its calls. Refused edits erased the file's read record (15 of 60 calls were refused edits). `read_file` refused `line_count` above 100 seven times. When a turn hit the call limit, the open `problems` were never shown to the user. The user approved all three fixes.

**Changes.**
- **Refused edits keep reads (`ts/src/tools/editFile.ts`).** `edit_file` no longer deletes the read record before checking it. A refused edit changes nothing, so the reads stay; only a successful edit replaces them with the lines it showed. The "read first" refusal now says: "Read the target lines with read_file before this edit. After a successful edit_file, only the lines it showed you count as read."
- **Stopped turns report open problems (`ts/agent.ts`).** Every point where the run loop stops a task (the call limit, the model-call and tool-call budgets, unusable replies, the repeat limit) first runs the same check as before a final answer and prints "Harness checks report:" with the issues. The new private method is `stopped()`.
- **No 100-line read limit (`ts/src/tools/readFile.ts`).** `line_count` has no maximum and no default. A read returns as many lines as fit in 4 KiB, or `line_count` lines if fewer, and lines are added incrementally rather than joined repeatedly. The description and schema changed, so saved conversations that offer `read_file` won't resume; the user said earlier not to worry about previous conversations.

**Rationale.**
- The read rule was the agent's own design, and erasing reads on a refusal served no purpose.
- The 4 KiB cap already bounds a read, so the line limit only produced errors.
- A broken file left by a stopped turn should not go unreported.

**Status.** `tsc --noEmit` passes. A scratch run of the real agent loop with a scripted model checked all three:
- **Reads:** a plain read of a 300-line file returned lines 1–192 (the 4 KiB cap); `line_count: 223` was accepted; `line_count: 5` returned 5 lines; `line_count: 0` was rejected.
- **Refused edits:** after reads of 1–20 and 180–199, a refused edit at line 100 left both reads, and an edit at 185 then succeeded.
- **Stopped turns:** a task stopped for repeats printed "Harness checks report: - b.js: line 1: Cannot find name 'missing'."

Not yet tested with the live model. Open: a successful edit still leaves only its shown lines as read, so the model must re-read another region after editing.

## 2026-11-01 — Edit test rerun 7 (refused edits keep reads, stopped turns report, no line limit)

**Context.** A clean test folder held only the baseline `todo-app.html`, and the request was the same two-edit request. Conversation `7f95810b-3d6a-4521-906c-1f0fd3d82105`: one turn, 28 tool calls, 5 compactions, about 16.5 minutes.

**Outcome: failed; the model claimed success, and the console showed the remaining problem.**
- **Broken file:** the first edit replaced lines 137–140, starting at `<script>`, without that tag, after a first read that ended at line 140 (4 KiB cap). `<script>` was never restored, so the page shows its JavaScript as text and nothing works.
- **Changes not made:** neither requested change works.
- **Edit result caught it:** `problems` reported "line 267: </script> without an opening <script>" right away.
- **Final check:** it fired once with the same problem. The model's later edits made things worse. At the second answer the console printed "Harness checks still report: - todo-app.html: line 289: </script> without an opening <script>", and the answer, claiming success, was accepted ("one chance" design).
- **No refused-read ping-pong:** there was only one read-first refusal.

**Harness findings.**
- **Status line dropped (bug, agent's own):** `toolRecord` (`ts/src/compaction.ts`) treats a final answer rejected by the final check as answered, because the next message is the harness's system check, not a tool result. The stored summary therefore lost the "not finished" status line. `notesMessage` uses the same "answered" test and has the same flaw.
- **`problems` look clean (design gap):** `problems` diffs each edit against the file just before it. A problem the request introduced earlier and never fixed disappears from later edit results. The last edit came back with no problems while `</script>` was still orphaned.
- **"Changed nothing" misread:** "This edit changed nothing: the new text is identical to lines 137–219" was read by the model as "the original file already had both changes"; the identical text was its own earlier edit.
- **Paging cost:** the 4 KiB read cap returned about 85–140 lines per call, so 9 of 28 calls were paging.

**Status (open):** fix the "answered" test in `toolRecord` and `notesMessage`; report problems relative to the request's start; reword the no-op message; and decide whether the final check should allow more than one fix attempt and whether the read cap should grow.

## 2026-11-01 — Rejected answers stay unfinished; problems persist until fixed; clearer no-op message

**Context.** Rerun 7 exposed three harness flaws. The status line and the notes objective treated an answer the final check had sent back as a final answer (agent's own bug). Edit results stopped listing a break once a later edit came after it. And the no-op message was read as "the file already had the changes". The user approved all three fixes.

**Changes.**
- **Rejected answers (`ts/src/compaction.ts` `toolRecord`, `ts/src/notes.ts` `notesMessage`):** a final answer is now a reply with no tool call that is followed by neither a tool result (a rejection) nor a system message (the harness check sending it back).
- **Problem baseline (`ts/src/tools/editFile.ts`):** `problems` in an edit result are now new relative to the file as the request first found it (`context.baselines`), not relative to the file just before that edit. A break this request introduced is listed in every later edit result until it is fixed, and a problem the file already had is never listed. Edit results now agree with the final check.
- **No-op wording:** "Not applied: lines X–Y already contain exactly this text, possibly from your own earlier edit. Nothing changed; this does not mean the request is done."

**Rationale.** These remove three ways the harness was telling the model something false or incomplete: that the task was finished, that the file was clean, or that the original file already had the change.

**Status.** `tsc --noEmit` passes.
- **Status line:** rerun 7's stored compaction (`messageCount` 58, after the check sent back answer #1), rebuilt with `compactedView`, now starts with the "not finished… Continue it." status line.
- **Edit sequence:** dropping `<script>` reported "line 6: </script> without an opening <script>". An unrelated later edit still reported it, a repeated edit got the new no-op message, and restoring `<script>` cleared it.

Not yet tested with the live model. Open (user's decision): how strict the final check should be (currently one chance), and whether to raise the 4 KiB read cap.

## 2026-11-01 — Edit test rerun 8 (rejected answers stay unfinished, problems persist)

**Context.** A clean test folder held only the baseline `todo-app.html`, and the request was the same two-edit request. Conversation `948ae4e2-9e04-4d6b-b76b-750e645056ab`: one turn, 22 model requests, 2 compactions, about 8.5 minutes.

**Outcome: failed; the harness printed `Conclusion: success`.**
- **How the file broke:** the second read stopped at line 191 (4 KiB cap). The first edit rewrote lines 138–191 with the whole script block, and the unread tail (192–223) stayed below it, duplicated. The script doesn't parse.
- **Capitalization:** never added.
- **First final answer:** "already implemented". The final check sent it back with five syntax errors.
- **Repair attempts:** a whitespace-only re-indent, a refused repeat, and "Not applied".
- **Second final answer:** it called the syntax errors "formatting issues" and was accepted; the console printed "Harness checks still report", then `Conclusion: success`.

**What the fixes did.**
- **Status line:** present in the compaction summary after the sent-back answer.
- **`problems`:** stayed listed on every later edit (the same 5).
- **Repeat refusal:** one identical edit was refused.
- **Unread-tail warning:** fired on the first edit ("Code after line 191 is still below your new text"), but was ignored.
- **"Not applied":** the wording was misread again as "the changes already exist".

**Harness findings (open).**
- **Success with failing checks:** `Conclusion: success` is printed while the harness's own check still fails. This is the one-chance design, and the decision is the user's.
- **Read cap:** the 4 KiB cap again set up an edit past the last read line (as in rerun 4). Raising it is the user's decision.
- **Warning wording (agent's own):** the retyped-lines warning says "the rest was only removed" when an edit changed only whitespace. Matching ignores whitespace, so no non-whitespace change remains.
- **Lost summaries:** only the last compaction per checkpoint is persisted.

**Assessment.** The harness signals were accurate in this run; the model misread or ignored them. The remaining levers are the two pending decisions (the final check's strictness and the read cap), and model capability.

## 2026-11-01 — update_notes shortens over-long steps and facts instead of rejecting them (evals issue #4)

- Context: in eval suites 04 and 05 the model's first `update_notes` call put the whole request in
  `plan[0].step` (limit 120) or a CSV in `facts[0]` (limit 160). The tool rejected it with an accurate
  error, the model repeated the identical call, and both tasks stopped on the repeat limit before any work.
- Decided: `normalizeNotes` in `ts/src/notes.ts` now cuts a step over 120 characters or a fact over 160
  to the limit (ending in "…") instead of the call failing. Because both validation and the notes block
  (`notesMessage`) go through `normalizeNotes`, the prompt shows the shortened text, not the raw saved
  arguments. The tool result adds a `note` naming what was shortened.
- Agent correction: the first proposal was to shorten only at validation. The notes block is rebuilt from
  the saved call's raw arguments, so that would have accepted the call but still shown the full CSV in
  every prompt; the change was moved into `normalizeNotes`.
- Rationale: the notes only help the model keep track; losing a whole task to a length check cost more.
  A corrected call in the error was the alternative, but it still depends on the model copying it.
- Not covered: `next` over 200 characters is still rejected by the schema check in `agent.ts`
  (changing the schema would break resuming saved conversations); the 800-character total still rejects.
- Status: tsc clean; a scratch test showed long steps and facts (including facts moved out of a plan
  item) accepted with a note, the notes block showing 120/160-character text, and bad status and over-800
  calls still rejected. Not yet rerun against the model (suites 04, 05).

## 2026-11-01 — Stop reports, edit/create dead-end recovery, model-call budget 30 → 45 (evals round 2)

- Context: round 2 (suites 11–20) showed tasks ending "stopped" after the work was done (14, 15, 19), and
  tasks spending most of their 30 calls stuck in dead ends: create_file on an existing file returned raw
  EEXIST (18); an emptied file could not be edited at all, since no line range fits 0 lines (18); and in 11
  the bracket guard refused every repair of a file the request had already broken (13 no-op edits).
- Changed:
  - `ts/agent.ts` `stopped()`: when the request changed files and the finishing checks find nothing, print
    that the checks passed and the model stopped before answering. The conclusion stays `stopped`.
  - `ts/src/tools/createFile.ts`: EEXIST now says the file exists, to read and use edit_file, and for an
    empty file to read, delete and create it again.
  - `ts/src/tools/editFile.ts`: an empty file gets that same delete-and-recreate instruction instead of
    "The line range must be within the file's 0 lines". The bracket guard no longer refuses an edit when
    the file already has problems this request introduced; problems are still reported on every edit.
  - Model calls per task raised from 30 to 45 (`agent.ts` budget and `maxCalls`; SYSTEM_FLOWS updated).
    Children keep 6 calls and still draw from the parent's budget.
- Rationale: the budget was raised after the dead-end fixes, because in 11, 18 and 20 much of the 30 calls
  went to refused repeats and no-op edits; more calls alone would mostly have lengthened those loops.
- Agent correction: round 2's issue #16 said compaction summary calls are hidden extra calls against the
  budget; `compact()` never lowers `budget.modelCalls`, and the "61 calls" were 2 log lines per call
  (max turn 31). The cap was 30 real model calls. ISSUES.md #16 was not edited.
- Trade-off: with the guard off for an already-broken file, an edit that makes it worse also applies.
- Open: `stopped()`'s clean message will not appear when a refused repeat of a successful edit is listed
  as "latest change failed" (issue #5); #5 is not fixed yet. Nothing rerun against the model yet.
- Status: tsc clean; scratch test covered EEXIST text, empty-file edit text, read → delete → create of an
  empty file, the guard still refusing on a clean file, a partial repair applying on a broken one, and both
  stopped() outputs.

## 2026-11-01 — Finishing checks no longer call a made edit "not made" (evals issue #5)

- Context: `finishingProblems` in `ts/agent.ts` takes each file's latest create_file/edit_file result as
  its latest change attempt. A refused repeat ("Repeated call: …") or a no-op edit ("Not applied: lines …
  already contain exactly this text") came last, so a made, on-disk edit was reported as "Your latest
  change to X failed, so it was not made" (suites 02 and 18). This also kept `stopped()`'s new
  "checks found no problems" line from appearing in those runs.
- Changed: those two results are skipped when finding the latest attempt, so the attempt before them
  stays the latest. A real failure is still reported, including when a refused repeat follows it.
- Scope note: the no-op edit case was included with #5 because it is the same false claim about an edit
  whose text is on disk.
- Status: tsc clean; scratch test with saved messages: success → refused repeat → no-op on a.js gives no
  issue and the clean stop line; a real failure on b.js followed by a refused repeat is still reported.
  Not rerun against the model.

## 2026-11-01 — Append with edit_file, file-name search, missing-file listing, re-read fallback (repeated reads)

- Context: in the round-2 reruns, suites 11, 18 and 20 stopped on repeated reads, but each read loop
  started after the model got stuck elsewhere: 18 tried to append with edit_file lines 4–4 on a 3-line
  file and got "must be within the file's 3 lines"; 20 asked for `logs/ledger.csv`, which is not in the
  workspace, then searched for the file name, which search could not match; 11 is not covered here.
- Changed:
  - `ts/src/tools/editFile.ts`: start_line = end_line = last line + 1 appends newText after the last line,
    keeping the file's line ending; it needs the last line read (any earlier read for an empty file), and
    fills an empty file. The out-of-range error names the append line. The earlier empty-file
    "delete and recreate" refusal was removed, since append now covers it.
  - `ts/src/tools/createFile.ts`: the EEXIST message now points to append instead of delete-and-recreate.
  - `ts/src/tools/search.ts`: a search over a folder also returns `matching_files`, up to 10 files whose
    path contains the pattern (from `rg --files`), with a note. `SearchResult` gained the field.
  - `ts/src/tools/readFile.ts`: "No such file" now lists the nearest existing folder inside the workspace
    (up to 20 entries, hidden ones left out).
  - `ts/agent.ts`: a refused repeat of read_file adds the request's latest failed call (not counting
    refused repeats) and says to change that call instead of reading again.
  - `notes/SYSTEM_FLOWS.md` tool table updated.
- No tool schema or description changed, so saved conversations resume; the model learns about append
  and matching_files only from results and errors.
- Not done (user chose the three named fixes): pointing a repeated edit at the problems it left (suite 11),
  and moving suite 20's seed out of `logs/`, which the harness omits from the workspace copy; suite 20
  cannot pass until that moves.
- Status: tsc clean; scratch test: append on files with and without a trailing newline, empty and CRLF
  files; append refused without reading the last line; the out-of-range and EEXIST texts; search finding
  `spec/badge.md` by name; missing-file listings at the root and a nested folder, none outside the
  workspace; a scripted model run where the refused re-read named the failed edit_file. Not rerun
  against the model.

## 2026-11-01 — A repeated edit is pointed at the problems it left (evals #13, suite 11)

- Context: in suite 11's latest retry, an edit to `src/report.js` applied but the check reported
  "line 298: Declaration or statement expected". The model re-sent the identical edit; the refusal said
  "That edit is already in the file; check the lines its result showed", which pointed back at the edited
  range (279–294), not the break. The model then read the whole file 4 times and the repeat rule stopped it.
  The re-read fallback added nothing, since the edit had succeeded and the request had no failed call.
- Changed: `ts/agent.ts` — when a repeated edit_file is refused, `leftProblems` checks the file again now
  against this request's baseline. If problems this request introduced remain, the refusal names up to 3
  and gives a read_file call for 5 lines either side of the first problem's line. If the file is fine now,
  the old message stays.
- Decided: evals issue #18 (top-level `logs/`, and `build`/`dist`/`node_modules` anywhere, left out of
  the workspace copy) is not treated as a harness issue; the user chose to ignore it. Suite 20 still
  cannot pass while its ledger sits in `logs/`.
- Not done: a refused re-read does not yet check for a file the request broke (suite 11 also re-read
  after the refusal); left as a possible follow-up.
- Status: tsc clean; scripted-model test: an edit that removed a closing brace, repeated, got the problem
  and a read_file call for lines 1–11; after the break was fixed, the same repeat got the old message.
  Not rerun against the model.

## 2026-11-01 — Bracket guard catches ranges that start too early; end-of-file problems point at the edit (suite 11, retry #4)

- Context: suite 11's task says exportCSV is "around line 284"; it is at line 306 in the seed. The model
  replaced lines 284–312, deleting the end of routeReports and all of routeSecurity. The bracket guard
  only refused ranges that open unclosed brackets; this range closed 3 brackets opened above it, so it
  applied with "line 384: '}' expected." on a 383-line file.
- Agent mistake and correction: the repeated-edit message added earlier pointed at 5 lines around the
  reported line (379–389). For "'}' expected" past the last line that window holds nothing useful; the
  model read exactly that window and stalled. Evals retry #4 called this the model reading "the wrong
  window"; it was following the harness. Its "13 model calls" was 7 turns (log lines counted).
- Changed:
  - `ts/src/tools/editFile.ts` (A): when an edit introduces problems in a file this request had not
    broken, and its lines close brackets opened above them while the new text does not close the same
    number, it is refused, naming the line that opens the block (e.g. 276, `function routeReports() {`)
    and asking to check the start line. `balance` moved to module level; new `opensAt`.
  - `ts/agent.ts` (B): in `leftProblems`, a problem line past the file's last line gets a message that
    the file ends before a block is closed, with a read call for the edit's shown range ±3 lines.
- Status: tsc clean. On suite 11's seed, the model's exact edit (284–312) is refused; the same text at
  306–312 applies with no problems. A scripted model repeating an edit that left an unclosed block got
  the end-of-file message and a read call for lines 1–9 of 6. Earlier scratch tests changed only where
  expected (deleting a lone `}` is now refused before it lands). Not rerun against the model.

## 2026-11-01 — The too-early-range refusal names where the model's new text belongs (suite 11, retry #5)

- Context: retry #5 ran with the new bracket check. It refused the model's edit (lines 283–312, the real
  exportCSV is at 306–312) 26 times, so `report.js` was never changed. The model alternated reading
  275–315 and re-sending the same edit until the 45-call budget ran out; reads in between kept the
  repeat rule from firing. The refusal only said to check the start line, not where to go.
- Eval write-up correction: retry #5 says the model "restored the seed file wholesale" and undid the fix;
  no edit ever applied, so the file matched the seed throughout. "91 calls" was 46 turns (log lines).
- Changed: `ts/src/tools/editFile.ts` — when that refusal fires, the first nonblank line of the new text
  is looked up in the file (nearest match to start_line, other than start_line itself). If found, the
  refusal says it is at line N, where its block ends, and to replace lines N–end instead; otherwise the
  old "check that line … is where you meant to start" text stays.
- Not done: the repeat rule still misses a refused edit re-sent with reads in between.
- Status: tsc clean. On suite 11's seed, the retry #4 and #5 edits are both refused with "…at line 306;
  that block ends at line 312. Replace lines 306–312 instead."; new text whose first line is not in the
  file gets the old text; the retry #5 text at 306–312 applies and the suite's npm test passes (1/1).
  Not rerun against the model.

## 2026-11-01 — Outcome: suite 11 passes twice in a row with the location hint (retries #6 and #7)

- Retry #6: the first edit overshot (283–312), was refused with "Replace lines 306–312 instead", the next
  edit used 306–312, npm test passed; 4 turns, conclusion success.
- Retry #7: the first edit overshot (284–312) and was refused; 306–312 applied; a repeat of it was
  refused; a later edit at 303–315 was also refused by the bracket check (it would have cut into
  routeSecurity); a no-op at 306–312 followed; npm test passed; 8 turns, 2 compactions, 390 s, success.
- Status: suite 11 went from 5 failures to 2 passes. Both passes needed the refusal's line numbers; the
  model's first edit overshot each time. Evals retry #6's write-up credits the model's own precision and
  reports 7 model calls; the transcript shows 4 turns and the refusal redirect.

## 2026-11-01 — One-command launcher: harness.sh

- Context: starting the harness took a long command with three paths, and the built-in sidecar default
  (`c/build/harness-sidecar`) no longer exists since the C++ code moved to `notes/c/`.
- Changed: new `harness.sh` at the repository root. It finds the repository from its own location, sets
  `SIDECAR_EXECUTABLE` (default `notes/c/build/harness-sidecar`) and `LLAMA_MODEL_PATH` (default the
  Qwen2.5-Coder-7B GGUF under `~/models/qwen2.5-coder-7b/`) unless already set, and runs `ts/main.ts`
  through the bundled tsx, passing arguments through (`--resume <id>`). It runs on the current folder.
  README's run section now points to it.
- Not changed: the default in `ts/src/providers/sidecar.ts` still points at `c/build/`.
- Status: from a scratch folder, `harness.sh --bad` printed the usage error; a normal start loaded the
  model, showed the prompt, exited on `c` with status 0, and left no sidecar process running.

## 2026-11-01 — harness.sh creates and uses its own folder

- Context: the user wanted one command with no separate `mkdir`/`cd` step.
- Changed: `harness.sh` now creates `~/harness-play` if needed (override with `HARNESS_FOLDER`), changes
  into it, and starts the harness there. README updated. Resume works because the folder is the same
  each time.
- Status: run from `/` with `HARNESS_FOLDER` set to a fresh scratch folder, it created the folder with
  `logs/`, `sessions/` and `snapshots.git/`, showed the prompt, exited on `c` with status 0, and left no
  sidecar running.

## 2026-11-02 — Repeated create_file that left a syntax error

- **Context:** the user's own to-do-app prompt (`~/harness-play/sessions/364dc24b-…`) stopped after the model re-sent an identical `create_file` for `todo_app.py`, whose line 31 had lost an opening quote. The user asked for a fix so this does not happen again, not a resume of that conversation.
- **Changed:** `leftProblems` in `ts/agent.ts` now also covers a repeated `create_file`, not just `edit_file`. The refusal says the file was already created but has the problem, quotes the broken line ("Line N is now: `…`") and gives a `read_file` call for lines N±5. Tool schemas are unchanged.
- **Checked:** a scripted replay of the user's exact call got the new message with a read of lines 26–36, and the typecheck is clean. A live replay of the user's two prompts against Qwen2.5-Coder-7B failed the same way. This time `create_file` wrote double-escaped content (the whole file on line 1), and the model re-sent the identical call 3 times despite the message, so the repeat rule stopped it.
- **Mistake/assumption:** I assumed better refusal wording would change the model's next call. The live run shows this 7B model repeats its own last call regardless of what the result says.
- **Status:** the change stays in, but on its own it does not fix the loop. **Open:** which follow-up to build: (a) re-sample an exact repeat of a refused call at a higher temperature before counting it as a repeat, or (b) put the fix guidance and the quoted broken line in the first `create_file`/`edit_file` result that has problems. The live replay's processes exited; the user's own interactive harness in terminal tab 0 still held the model in RAM.

## 2026-11-02 — The harness finds the fix for a syntax break and hands the model the call

- **Context:** a 7B model that broke a file with `create_file` kept re-sending the same call, whatever the refusal said. The user rejected a higher-temperature re-sample ("it just gives it more opportunity to do something else rather than do it correctly") and chose: work out the actual fix, and have the model make it rather than the harness apply it.
- **Changed:** new `ts/src/repair.ts` (`findFix`). For a file that a `create_file` or `edit_file` left with new check problems, it tries these in order:
  1. Undo doubled escapes when the file arrived as one line of literal `\n`.
  2. Search one-character inserts and deletes of `" ' ( ) [ ] { } ,` on the reported line and the line above, plus joins of the reported line with up to 8 following lines through `\n`. A change counts when it is the only one that parses, or, when none parses, the shortest join that moves the first error further down. The search repeats from the new error, up to 20 times.
  3. Otherwise make one model call with no history or tools, on sequence 1 and counted against the budget, that rewrites lines N±5.
  
  In `ts/agent.ts`, `suggestFix` turns the result into text below the tool result's JSON line. That text shows the lines, records them as read and gives the exact `edit_file` call. A refused repeat shows the same text, and `leftProblems` then points to it. Results are cached by file content. Blank lines are left out of the search, because a lone `)` on a blank line parses while the real break is higher up. Tool schemas are unchanged, and the harness never edits the file itself.
- **Checked:**
  - `findFix` fixes all three real failures. Each file parses after the offered edit is applied with `replaceLines`:
    - The user's run: insert `"` at line 31.
    - The first replay: undo the doubled escapes, then join lines 27–28.
    - Today's live run, with strings split across lines in 8 places: 8 joins, offered as one edit of lines 8–73.
  - In scripted agent runs with a fake model that copies the offered call, the file parses afterwards. This holds for the first result, for a repeat that is refused, and for the model-repair path.
  - Typecheck is clean.
  - Live replay 1 ran before the multi-line join existed: no fix was found, and the model looped. Live replay 2: the model wrote `.sh` scripts, so this path never ran.
- **Mistake/assumption:** I first assumed one join or one character fixes a break. The live file had the same break 8 times, one of them spanning 5 lines.
- **Status:** **Open:** it is unverified whether the real model copies an offered call exactly, especially a long one such as the 66-line edit. **Open:** in live replay 2 the model wrote shell scripts it could not run (`chmod` and `./add_task.sh` are not allowed), then re-read the same file until the repeat rule stopped it. That is a separate issue.

## 2026-11-02 — A failed child closes delegation, and delegate is no longer offered

- **Context:** in eval suite 22 (issue #19 in `evals/ISSUES.md`), every Writer child failed in its own repeat spiral. The parent spent its 3 delegations and was refused with "No delegation budget remains; continue directly". It then called `delegate` 12 more times. Those calls alternated with `update_notes`, so the repeat rule never saw 3 identical calls in a row, and the run ended at the driver's 1500 s timeout. The user asked for a blocker on spinning up children.
- **Changed:**
  - `ts/src/subagents.ts`: a `failed` child report sets the request's delegation budget to 0 and adds a note: "delegation is closed for this request and delegate is no longer offered. Do the assignment yourself with read_file, create_file and edit_file." The no-budget refusal says the same.
  - `ts/agent.ts`: the new `offered(context)` returns the tool list without `delegate` once the budget is 0. Both `generate` and `compact` use it, so the summary request matches the prompt.
  - The saved tool schemas and the resume check are unchanged. Only the per-request list sent to the model changes.
- **Checked:** a scripted run with a fake model whose child replied with non-JSON. Model call 1 offered create_file, read_file and delegate. Calls 2–5 offered no delegate. The failed report carried the note, and a delegate call made anyway got the do-it-yourself refusal. The typecheck is clean. Not run against suite 22 live.
- **Mistake/assumption:** the issue doc called this a missing guard. The budget guard existed; the model kept calling a tool it could still see.
- **Status:** **Open:** dropping the tool re-evaluates the whole prompt once, and the next request, with a fresh budget, offers delegate again, which costs a second re-evaluation. Not measured.

## 2026-11-02 — Done steps that name a missing file, and no plain success over failing checks

- **Context:** eval issue #20. In suite 32 the model marked "Create notes/pilot.md with the heading Pilot Run" done in `update_notes` without ever creating the file, answered "The plan has been completed", and `main.ts` printed `Conclusion: success`. The user asked me to build the check I proposed.
- **Changed:**
  - `finishingProblems` in `ts/agent.ts` reads the request's latest successful `update_notes` call. For each step marked `done`, it takes path-like tokens matching `[\w./-]*\w\.[A-Za-z]\w*` and reports any that don't exist in the workspace, as: `Your notes mark "<step>" as done, but <path> does not exist.` Steps containing delete, remove, rename or move are skipped.
  - The finding goes through the existing one-chance finishing check.
  - New `Agent.unresolved` is set when an answer is accepted while the checks still report problems. When it is set, `main.ts` prints `Conclusion: answered, but the harness checks above still report problems` instead of `success`.
  - Checkpoint saving still keys on the response's `success`. The eval driver records the new text as the conclusion.
- **Checked:** scripted runs with a fake model. Suite 32's exact call sequence got the check, and `unresolved` was true after the model answered again without fixing. With both files created, there was no issue. A done "Delete old.txt" step with the file gone raised no issue. The typecheck is clean.
- **Status:** suite 17's half of #20 (index lines with no source, which the harness cannot judge) is **open**. Not run live.

## 2026-11-05 — Overnight loop, part 1: small general fixes from round-3 eval transcripts

- **Context:** the user asked for an unattended loop of small fixes, with live tests, avoiding overfitting, and no permission prompts; AGENTS.md's approval rule was suspended for the loop. Each fix below came from reading the round-3 transcripts in `evals/results/`, and each targets the general mechanism, not the suite.
- **Changed:**
  - **Fenced child reports** (`ts/src/subagents.ts` `parseReport`, issue #2): a report wrapped in a ```` ```json ```` fence is unwrapped before parsing. Text around the fence and a missing closing fence are dropped. The round-3 doc says #2 was "not reproduced", but the fence is what killed 06, 30 and 31: each child returned a fenced report, parsing failed, and the parent re-delegated.
  - **Repeats around update_notes** (`ts/agent.ts`, #1):
    - `update_notes` between two identical calls no longer makes them different steps. Suite 22 alternated the two.
    - An `update_notes` identical to the one just saved, with no other call between, is refused. The refusal names the notes' own `next` step (suite 05 re-saved the same notes 3 times).
    - A call that fails with the same error it already got in this request still runs, but its error says how many times it has failed that way, and the 4th time stops the task.
  - **Today's date** (`ts/src/notes.ts`, #17): the notes block has a `Today: YYYY-MM-DD` line.
  - **Sidecar default path** (`ts/src/providers/sidecar.ts`, #8): the default is resolved from the source file (`__dirname/../../../notes/c/build/harness-sidecar`), not the working folder. `import.meta` was rejected by the CommonJS typecheck.
  - **Command refusals** (`ts/src/tools/runCommand.ts`):
    - `chmod`, `bash`/`sh`/`zsh` and `*.sh` refusals add that shell scripts can't run and that Python or JavaScript should be used (second live to-do replay).
    - A `node`/`python3` script that doesn't exist relative to `cwd` is refused before it runs. When it exists at the root, the refusal says to use cwd "." (suite 04 ran `node convert.js` with `cwd: data` and got a stack trace).
  - **Refused re-read hint** (`ts/agent.ts` `latestFailure`): it quotes the failed call's stderr line that names the error, not just "Command exited with code 1." (04).
  - **exec truncation note** (`ts/src/tools/exec.ts`, #21): it names the saved file's path, not "the full_output file".
  - **Multi-line search** (`ts/src/tools/search.ts`):
    - A pattern with a real line break, which used to be refused, searches its longest line.
    - A pattern with a literal `\n` that matches nothing is searched again by its longest line.
    - A note says what was searched. A literal `split("\n")` still matches as written (03).
  - **Missing-file hint** (`ts/src/tools/readFile.ts`): it adds "Did you mean spec/data.md?" when exactly one file in the same folder is within 2 edits of the missing name (31 asked for `spec/datum.md`, then created it empty).
- **Checked:** scratch tests for each fix, all re-run together after the last one, and the typecheck is clean. A live eval batch (22, 32, 01, 23, 11) is running against a frozen copy of the code taken before these fixes.
- **Noticed, not changed:** committed debug prints `console.log("READING THIS FILE: …")` in `readFile.ts:133` and `console.log("MATCH FOUND THIS LINE: …")` in `search.ts:214` print to the user's terminal on every read and match. Left for the user, since they may be deliberate.

## 2026-11-05 — Overnight loop, part 2: fixes from live batches 2–4

- **Context:** the loop continued. Three live batches ran, each on a frozen copy of the code (`ts/` copied to the scratchpad), so edits made during a batch did not affect it. Each fix below came from a failed transcript and targets the general mechanism.
- **Changed (part 1 fixes that were not yet logged):**
  - **Written calls to withdrawn tools** (`ts/agent.ts`): an answer that writes out a call to a real tool not offered right now is turned away with a note. Before, it was accepted as the final answer (suite 22, batch 1).
  - **Duplicate exec** (`ts/src/tools/exec.ts`): an identical command still running in the same cwd is refused, naming its process id.
  - **Regex fallback in search** (`ts/src/tools/search.ts`): a pattern with regex syntax that matches nothing as literal text is retried as a regex, and a note says so.
  - **Same-result counter** (`ts/agent.ts`): a successful call returning exactly its earlier result gets a note; the 5th time stops the task.
  - **Final-answer chance** (`ts/agent.ts`): before the repeat rule stops a top-level task that changed files and passes the finishing checks, the model is asked once for its final answer.
- **Changed (from batches 2–4):**
  - **Repeated delegation refused** (`ts/agent.ts`): an identical `delegate` call that already returned a report in this request is refused. The refusal quotes the report and says to act on it (suite 14 alternated exec with the same Reader delegation 3 times).
  - **Stale failures not quoted** (`ts/agent.ts` `latestFailure`): the refused re-read hint skips failed reads and searches, and any failure that a later call of the same tool on the same path or command fixed (31 kept being told to fix a missing-file read it had already corrected).
  - **Repeat advice** (`ts/agent.ts` `nextStep`):
    - A repeated search that found the file only by name gives the `read_file` call for it (38).
    - A repeated `exec` or `search` whose output was saved gives the `read_file` call for the saved file (38, 39).
    - A repeated read of an empty file says how to fill it (39).
  - **cwd checks** (`ts/src/tools/runCommand.ts`):
    - `cat`/`head`/`tail`/`wc` paths get the same missing-from-cwd check as scripts (38).
    - The refusal now spells out the whole command to run with cwd ".". "Run it with cwd ." alone led the model to drop the folder from the path too (37, a regression from part 1's check).
    - A script named without its folder gets "Did you mean scripts/x.py?" when a folder in cwd holds it.
  - **Created files count as read** (`ts/src/tools/createFile.ts`): `create_file` records its lines as read, so the next reply can fill or edit the new file. Before, it cleared the record, and filling a just-created empty file was refused as unread (38, 39).
  - **Final-answer chance widened** (`ts/agent.ts`): it now also comes before the failed-the-same-way and same-result stops (41 step 3 wrote the file in one call, then re-applied the same no-op edit until stopped).
- **Live results:**
  - Batch 2 (part 1 fixes plus the written-call fix): 6 of 10 passed (03, 04, 06, 22, 29, 30). 06 and 30 failed in round 3.
  - Batch 3: 2 of 9 passed (22, 41 step 2).
  - Batch 4: 14 newly passed. 37 got further (refusal hit, servere started) but only 1 of 3 ready lines. 29 passed.
  - Failures traced to model variance with no general fix:
    - 05: wrong line format.
    - 23: fixated on its first edit.
    - 03: an edit that replaced the function header.
    - 44: dropped a quote character when copying.
    - 41 step 3: re-read the file despite "no reads".
- **Not code:** 01 timed out in the sidecar (300 s) in batches 3 and 4, and 38 did too in batch 3. Over the night, prefill time on the same ~3.4K-token first prompt rose from about 20–50 s to about 90–190 s. The laptop was on battery (26% and falling), so batches stopped there. Batch 3 and 4 numbers are depressed by this slowdown.
- **Held for the user:**
  - A failed child still closes delegation for the whole request. In 31, that left a legitimate second assignment undelegatable after the child ran out of its 6 calls with the file already written. Identical re-delegation is now refused anyway, so the close could be relaxed. That changes the blocker the user asked for.
  - Suite 31's prompt names `spec/datum.md`, but the seed has `spec/data.md`. That's a possible suite bug.
  - Child call budget (#12) and the compaction/budget redesign (#15/#16).
  - The committed debug prints in `readFile.ts` and `search.ts`.

## 2026-11-05 — Batch 5 (on mains power) and three fixes from it

- **Batch 5:** 9 suites on the code frozen before the fixes below.
  - 23 passed; it failed in batches 3 and 4.
  - 41 passed 2 of 3 steps. Steps 1 and 3 now end in `success` instead of `stopped`, so the wider final-answer chance works. Step 3 still re-read a file the prompt said not to read.
  - The identical-delegation refusal fired as designed in 31.
  - 01 no longer times out now the laptop is on mains power. It fails on the model's own mistake instead: it repeated an out-of-range edit 3 times although the error gave the right line.
  - Model variance with no general fix: 14 (removed the loop line, then re-sent the same edit), 39 (left out the `total:` line it stated in its answer), 01.
  - The saved-output advice and the cwd/nearby refusals were not exercised; no run reached them.
- **Repair parse guard (`repair.ts`):**
  - Seen in 03: name problems are reported only when a file parses. A model rewrite that dropped a closing brace traded "Cannot find name" for one syntax problem lower down, which `better` counted as progress. The harness then told the model to make an edit that broke the file.
  - Now, when the file parses, the model's rewrite must parse too.
  - Test: `parse-fix-test.mts`. It fails on the batch-5 code and passes now.
- **Notes check, bare names (`agent.ts`):**
  - Seen in 37: the step "Start scripts/serverA.py, serverB.py, …" was reported as "serverB.py does not exist", which made a correct run end "answered, but the harness checks above still report problems".
  - A bare name is now also looked for in the folders of paths named earlier in the same step.
  - 37's other check (at least 3 "ready" lines in the transcript) needs process output the task never asks the model to read. That is strictness in the suite, so it was left alone.
- **Missing saved output (`readFile.ts`):**
  - Seen in 38: the model never ran `exec`. It guessed `.harness/outputs/full_output` and kept retrying, and 38 has failed in all 5 batches.
  - A missing path under `.harness/outputs` now says that output is saved only when a `run_command`/`exec` result is cut short, that the result's `full_output` gives the path, and to run the command first. The folder belongs to the harness, so the message is accurate for any task.
- **Still held for the user:** the same items as part 2 (delegation shutdown after a failed child, 31's datum/data name, #12, #15/#16, the debug prints, the bash allowlist).

## 2026-11-05 — Batch 6: confirming the batch-5 fixes

- **Batch 6:** suites 03, 37 and 38 on the code with the three batch-5 fixes, run on battery (68%→52%).
  - **03 passed.** The refactor is correct and its test passes. No bad repair hint was offered.
  - **37 failed for a new reason, model variance.** The first `exec` was refused for its cwd. The model followed the "cwd ." advice for B, C and D but never restarted A, so it never hit the cap. The notes-check fix held: the run ended `success`, with no false "does not exist" report.
  - **38:** the model now ran `exec` after the new message. It then kept reading the literal `.harness/outputs/full_output` and ignored the path in the result's `full_output` field.
- **Saved-output message, second step (`readFile.ts`):**
  - When `.harness/outputs` holds files, a missing path there now names the newest one. File names start with their timestamp, so sorting by name finds it.
  - Rerun of 38 alone: the model read the exact file and created `analysis/tally.md`. The plumbing now works end to end in a live run, the first time in 6 batches.
  - The run still failed: the model wrote `quark: 120` (the file's line count) instead of counting the lines with the token. That is the model's counting mistake.
  - Test: `outputs-missing-test.mts`.

## 2026-11-05 — Harness help for the model's own mistakes (approved four), batches 7–8

- **Approved by the user ("these 4 fixes make sense"):**
  1. **Out-of-range edit gets the exact call (`agent.ts`, `rangeFix`):**
     - Seen in 01: a 60-line edit for lines 27–27 of a 22-line file was re-sent 3 times, although the error named the right line.
     - The call is offered for the lines that the new text's first and last lines already match in the file, or else as an append. It goes below the error and again on a repeat, only when it adds no problems, and those lines count as read.
     - The model still makes the call itself; the harness does not apply it.
  2. **Removed definitions are named (`editFile.ts`):**
     - Seen in 14 and 03: told only that `row` and `circleArea` were now undeclared, the model re-sent its edit.
     - A warning now lists the replaced lines that held the name and are not in the new text.
  3. **Quoted lines are checked before the final answer (`agent.ts`, `quotedLines`):**
     - Seen in 39: the model stated the total only in its answer.
     - One side model call per request (sequence 1, counted against the budget, skipped without a quote mark) lists the lines the request says files must contain.
     - A line is kept only when the request contains it and its path word for word, so invented lines are dropped.
  4. **Counting with `rg -c` (`prompts.ts`):** a prompt line says to count matching lines with `rg -c` through `exec`, which works through exec's allowlist.
- **Two small fixes found in batch 7:**
  - **Notes over 800 characters are shortened (`notes.ts`):**
    - Seen in 03, batch 7, and 37, batch 6: notes 13 characters over the limit were re-sent unchanged until the stop.
    - Notes are now shortened instead of rejected: the longest done step first, then the longest other text, none below 40 characters.
    - This follows the existing rule that a too-long step is cut rather than rejected.
  - **Disallowed subcommands are explained (`runCommand.ts`):**
    - Seen in 14: `npm install csv-parser` was retried 4 times after "Subcommand is not allowed.".
    - The error now names the allowed subcommands, and for an install says packages cannot be installed here.
- **Live results (on mains power, then charging):**
  - **01 passed for the first time.** Fix 1 fired and the model took the offered append on its first try.
  - **03:** failed in batch 7 on the notes limit; passed in batch 8.
  - **38:** the model read the right saved file and answered 40, which is correct. The suite's check expects 42, but `build-seeds.mjs` writes "quark" on every third of 120 lines, which is 40 lines; its `quark < 42` cap never applies. That is a suite bug, left for the user.
  - **39:** fix 3 extracted `total: 1000` and reported it missing. The model had created an empty manifest and was re-reading it, so the run still failed (model variance).
  - **14:** the model went off trying to install a CSV package (model variance).
- **Found in testing, not fixed:**
  - A repair rewrite that deletes the broken code can be accepted as a "fix", since removing the code removes the problem. A scripted reply of `[]` was offered as a whole-file replacement.
  - Worth a size or "keeps the other names" guard; held for the user.

## 2026-11-05 — Suites 31 and 38 corrected (user: "Fix both suites")

- **31:**
  - The prompt names `spec/datum.md` twice, but the seed wrote `spec/data.md`. The seed spec is now `spec/datum.md`.
  - Changed in `build-seeds.mjs` and in the generated seed.
- **38:**
  - `build-seeds.mjs` puts "quark" on every third of 120 lines, which is 40 lines, so its `quark < 42` cap never applied, yet the check wanted `quark: 42`. The check now uses the generated count, 40.
  - The prompt's example line is `'quark: N'` instead of `'quark: 42'`: a wrong literal in the prompt invites copying, and fix 3's quoted-line check could take it as required.
- **Verified:** re-running `build-seeds.mjs` in a copy of `evals/` reproduces the edited suites exactly; no other suite changed.
- **Live run on the latest harness code:**
  - **31** failed on child behaviour: the parent passed `spec/page.md` as a path in `context`, not its text, and both Writer children answered `blocked` instead of reading and writing.
  - **38** failed after reading the right saved file: the model kept re-reading it instead of counting, and did not use `rg -c`.
  - Neither failure is a suite problem now.

## 2026-11-05 — Independent review's six remedies (user: "i think i like all of these changes … fix the evals then continue")

- **Context:** an independent reviewer, a subagent briefed only with the evidence and the question, ranked the harness causes of failed runs: the stop rules, the objective cut to 250 characters, the child setup, the context budget, single unseeded eval runs, and patches piling up. The user approved its remedies and asked for the evals first, unattended.
- **Evals (`evals/driver.mjs`, `evals/lint.mjs`, `evals/README.md`, `ts/main.ts`):**
  - **Seeded, repeatable runs:**
    - `HARNESS_SEED` sets the sampling seed. It goes through the existing `generation.seed`, and the sidecar already accepted it.
    - The driver's `REPEATS=N` runs each suite N times with seeds `SEED_BASE`…`SEED_BASE+N-1`. Results go to `results/<suite>/r<k>/`, and `rates.json` gives the pass rates.
    - `CODE_DIR` and `EVAL_OUT` replace the scratchpad copy of the driver.
    - Checked: the sidecar logs `seed=1` for run 1.
  - **Lint (`lint.mjs`):** it reports a file the prompt names that is missing from the seed while a seed file has a name within 2 edits of it. It finds no problems in the current suites, and it reports the old suite-31 `spec/data.md` mismatch when run on a copy with that bug.
  - **Hard-coded expected values:** checked against the generator. 10, 20, 26, 30 and 39 match what it writes; 38 was the only wrong one, and it was fixed earlier today.
  - **Held-out suites:** 02, 12, 24, 33, 43 and 45 are run to measure changes, but their transcripts are never used to motivate a change.
- **Objective in full (`notes.ts`):** the notes block's Objective and Latest message are now cut at 2,000 characters, not 250. 28 of the 78 suite prompts were longer than 250, and the cut usually fell before the deliverable.
- **Children (`subagents.ts`, `agent.ts`):**
  - The code-block note is skipped for children. 14 of 25 children had their fenced JSON report bounced.
  - The brief puts the assignment first, adds `files` (the text of workspace files named in the task or context: 4,000 characters each, 6,000 in all), and moves the user's request under `background`, marked "for background only".
  - The child call limit is now 6 plus 2 per file the assignment names, at most 12.
  - A `blocked` report now carries a note telling the parent to do the assignment itself, quoting it, and a `failed` report's note quotes it too. Delegation still closes after a failed child, as before.
- **Stop ladder (`agent.ts`):**
  - Being stuck means 3 refused repeats, the same failure a 4th time, or the same result a 3rd time (it was 5). For a top-level task it no longer stops at once:
    1. A note names the missing deliverable: files the request names that don't exist, and the plan's first unfinished step.
    2. The tool is paused for one reply. It is refused rather than withdrawn from the schema, so the cached prompt survives.
    3. The task stops.
  - Each rung needs 2 replies since the last, and a successful change resets the ladder. Children keep the plain stop.
  - `update_notes` repeats and failures never count toward a stop. After 3 refused notes calls, the tool is closed for the request.
  - Every refused repeat ends with the same "Still to do" hint.
  - The read-to-the-end advice no longer says only "edit it or give your answer".
- **Context budget (`agent.ts`, `prompts.ts`):**
  - Compaction reserves 1,536 tokens for the reply instead of the 4,096 output limit; the longest of 1,276 eval replies was 706. Each call's output limit is the room the prompt leaves, less 512, between 1,536 and 4,096. Overflow still compacts and retries.
  - A grounding read over 4,000 characters is skipped.
  - The summary prefix no longer says "read files again before relying on earlier contents". It now says shown contents are current, and to re-read only what isn't shown.
- **Prompt budget:** the `rg -c` line added for suite 38 was removed. It had no A/B test, and 38 didn't use it.
- **Not done:**
  - A general dedupe of near-identical text across different tools at compaction. Identical re-reads were already stubbed.
  - Removing `quotedLines`. That waits for a measured run with the full objective.
- **Checked:**
  - The typecheck is clean.
  - All earlier scratch tests pass.
  - New `ladder-test.mts` (10 checks) and `child-test.mts` (6 checks) pass.
- **Measuring:**
  - Baseline: the code frozen before these changes, plus the seed plumbing.
  - After: the code frozen with all of them.
  - Each batch runs 01, 03, 14, 31, 38 and 39 plus held-out 02, 12 and 33, 3 times each, seeds 1–3. Results will be in a later entry.

## 2026-11-06 — First measurement of the six remedies, and round 2

- **Baseline** (code before the remedies, seeds 1–3, 27 runs): 15/27 passed.
  - 01 PFP, 03 FPP, 14 PFF, 31 FPF, 38 PFF, 39 PFF.
  - Held out: 02 FFP, 12 PPP, 33 PPP.
- **After the remedies** (stopped after 14 of 27 runs): 7/14 passed. The baseline passed 8 of the same 12 completed pairs.
  - 01 PPF, 02 FPF, 03 FFP, 12 PPF, 14 PP.
  - Failed runs also took longer, up to the 1,500 s step timeout. Generation runs at about 4–8 tokens/s in both batches, so each extra turn costs a minute or more.
- **Causes found in the transcripts:**
  - **A bug in the new "Still to do" hint.** `NAMED_PATH` matched `test.js` inside `test/geometry.test.js` and `test/isbn.test.js`. 49 refusals in suites 02 and 03 told the model that `test.js` "does not exist yet". The subagent brief's `PATH` had the mirror bug: it took `test/geometry.test` as the name, so the test file was never inlined.
  - **Bare names counted as missing.** Suite 39's prompt names `shard01.txt` only as an example line format. That file is `data/shards/shard01.txt`.
  - **Plans marked done without any change.** In 02 the model's plan marked "Fix the bug" done with no edit, then it re-ran the failing `npm test` until stopped. The hint only named the plan's next step, "Run npm test".
  - **Duplicating edits.** In 01 r3 the model sent the whole 70-line page as the replacement for line 1, so the page was in the file twice. In 12 r3 a child sent five existing lines as the replacement for line 2. Every later edit then fought the duplicate.
  - **Search miscounts.** A search that fell back to a regex listed its full results as literal text, so it found nothing and reported `total_matches: 0` beside the matches it showed.
- **Round 2 changes:**
  - **Path patterns:** `NAMED_PATH` (`agent.ts`), `PATH` (`subagents.ts`) and `PATH` (`evals/lint.mjs`) now match whole dotted names and never start inside a longer path.
  - **`stillMissing`:** a bare name found anywhere in the workspace is not missing. When the request asks for a change and no create, edit or delete has succeeded yet, it adds "No file has been changed in this request yet."
  - **`edit_file`:** an edit is refused when at least 3 of its new lines, and at least half, are already in the lines the edit keeps next to its range (below it, or above it). Lines it also replaces are not counted. The error names the range that would replace them, or says to send only the new lines.
  - **`search`:** the full listing uses the regex when the search fell back to one.
  - The ladder is unchanged. Of the 10 runs that reached it, 4 passed, but most of those passes had the work done before the ladder began.
- **Checked:** the typecheck is clean, the new `dup-test.mts` (7 checks) and `search-regex-test.mts` pass, and the other scratch tests pass.
- **Measuring:** the code is frozen as `codeR2` and runs the same 9 suites with seeds 1–3, paired against the baseline above.

## 2026-11-06 — Round 2 measured; edit guard reworked; grammar sampling made cheap

- **Round 2** (stopped after 10 of 27 runs): 3/10 passed. On the first 9 pairs the baseline passed 5.
  - 01 FFF, 02 FPF, 03 FPF, 12 P.
- **Why 01 failed: the duplicate guard.** The model replaced line 14 of a page with a copy of the whole style block plus one new rule. The guard refused it correctly. But its suggested range covered only the copied lines above the edit, not those below, and the model re-sent the same call ten times.
  - The guard also missed the real round-1 case. There the model sent a longer rewrite of a 20-line page for line 1, so the matching lines were not on one alignment.
- **Guard now (`editFile.ts`):**
  - It looks only at edits that break a file this request had not broken.
  - It counts the kept lines right below and right above the range, in order, up to the last one the new text repeats. It fires when at least 3, and at least half, of those lines repeat.
  - The range is widened on both sides. When the widened edit adds no problems and its lines were read, the edit is applied there, and a warning says "Your range was lines A–B, but your new text repeated the lines kept around it, so it replaced lines C–D instead".
  - Otherwise the edit is refused with the full range to use.
  - Replayed on the real cases:
    - the round-1 01 r3 edit now replaces lines 1–20 (the whole file);
    - the 12 r3 child edit gets "already contain exactly this text";
    - the round-2 style-block edit replaces lines 7–20.
- **Noise.** With a fixed seed, any prompt change sends the model down a different path. 02 seed 3 passed on the baseline but failed on both new codes: at turn 2 the model marked "Fix the bug" done in `update_notes` instead of editing. Nine suites at three seeds cannot separate small effects, so the next measurement reruns the baseline on the same sidecar.
- **Sidecar speed (`notes/c/src/model.cpp`):** the GBNF grammar was a link in the sampler chain, so it checked all ~152K vocabulary tokens at every step. Generation ran at about 4–5 tokens/s with the grammar, against about 13 without it, and failed runs reached the 1,500 s step timeout.
  - Now a token is sampled without the grammar and only that token is checked. A rejected token is resampled from the 64 likeliest tokens the grammar allows, and from the whole vocabulary only when it allows none of those.
  - Accept-or-resample gives the same distribution as constrained sampling. The top-64 cut drops only tail probability, which is negligible at temperature 0.2.
  - Sampling now takes about 0.5 ms per token; the rest is GPU decode. The generation log adds `sample_ms`.
  - Suite 33, seed 1, baseline code: 125 s became 58–73 s, and generation went from 4.5 to 9.6–12.3 tokens/s.
  - The 2026-10-23 entry found no Release-vs-Debug difference without the grammar, so the gain is the sampler. The build is Release anyway, in `notes/c/build-release`, configured from `notes/c`. The old `notes/c/build` was configured for the deleted `c/` folder.
  - Defaults now point at `build-release` in `sidecar.ts`, `harness.sh` and `evals/driver.mjs`.
  - Decode inside the harness is about 9–16 tokens/s, against about 20 in the 2026-10-23 fixed-prompt benchmark. Not investigated.
- **Search (`search.ts`):** a search that fell back to a regex now lists its saved full results by that regex. As literal text, the list was empty and `total_matches` was 0.
- **Measuring:** `codeR3` (all of the above) and the baseline code each run the 9 suites with seeds 1–3, both on the new sidecar.

## 2026-11-06 — Round 3: a sidecar sampling bug; four harness fixes

- **Round 3** (`codeR3`, new sidecar): 11/27. 01 FFF, 02 FPP, 03 FFF, 12 PPP, 14 PFF, 31 FFP, 33 PPP, 38 PFF, 39 FFF.
  - Seven of the 16 failures were sidecar crashes ("Unexpected empty grammar stack after accepting piece"). These were all three 01 runs, 03 r3, 14 r2 and r3, and 31 r1. Round 3 therefore does not measure the harness changes. The baseline rerun was stopped after one run, which crashed the same way.
- **Cause (`model.cpp`):** the resample from the 64 likeliest tokens marked its array sorted. The grammar sets the rejected token, which is the first entry, to -inf. llama.cpp's `dist` sampler takes the first logit of a sorted array as the maximum, so it picked that token again, and the grammar threw when accepting it.
  - It struck when a tool call had closed and the model went on with prose, the case where the grammar allows only end-of-generation.
  - Fix: the array is not marked sorted.
- **Harness fixes from the other failures:**
  - **31 r2, a writer child with no write:** a writer child made no tool call and reported "completed", quoting the file's text as evidence. The parent's re-delegation was then refused as a repeat, so the file was never written.
    - Now a writer report of "completed" with no successful create, edit or delete is turned into a failure that says so. Delegation then closes and the parent is told to do the assignment itself (`subagents.ts`).
  - **03 r2, a misaimed edit:** after inserting a helper, the model aimed `describeCircle`'s rewrite at the lines of `circleArea` above it. The copy guard's suggested range would have deleted `circleArea`.
    - Now, when none of the range's own lines are in the new text and the copy is on one side, the edit is moved to the lines it rewrites. It is applied there when they were read and it adds no problems, otherwise refused with that range.
    - The copied run also extends over closing lines such as `}` (`editFile.ts`).
  - **38 r2/r3 and 39 r1, empty writes:** the model created the output file with empty content, then repeated an empty edit until the stop. Now:
    - an empty `create_file` says none of the file's text is in it yet and how to fill it;
    - an empty `newText` on lines that are already empty is refused as sending no text (`createFile.ts`, `editFile.ts`).
  - **39 r2/r3, read cycles:** after reading all seven shards the model started over at shard01 and cycled until stopped. The note on the second identical result now ends with the "Still to do" hint, for example that `manifest/shards.md` does not exist yet (`agent.ts`).
- **Not changed:** 03 r1 alternated one search with `update_notes` until stopped, with the ladder's hint given. 02 r1 ran 902 s through compaction. Both look like model limits rather than a harness gap.
- **Checked:** typecheck clean. The new `mis-test.mts` replays the real 03 r2 edit (it now replaces lines 12–17 and keeps `circleArea`) and tests both empty-content messages. `child-test.mts` was updated for the writer rule. All scratch tests pass.
- **Measuring:** `codeR4` and the baseline code, the 9 suites with seeds 1–3, both on the fixed sidecar.

## 2026-11-06 — Round 4 measured; edit guards apply their own suggestion; delegation and folder fixes

- **Round 4** (`codeR4`, fixed sidecar): 15/27, with no sidecar crashes.
  - 01 PPP, 02 FPP, 03 FPF, 12 PPF, 14 PFF, 31 PFP, 33 PPP, 38 PFF, 39 FFF.
  - 01 went from 0/3 (round 3, all crashes) to 3/3. The baseline code is rerunning on the same sidecar for the paired comparison.
- **Bracket guard applies the range it names (`editFile.ts`).** In 02 r1 and 14 r3 the model re-sent a refused edit unchanged 13–14 times instead of using the range the error gave. When the new text balances its own brackets, the guard now tries that range. It applies the edit there, with a warning naming both ranges, when those lines were read and the edit adds no problems. The cases:
  - The range opens a block that closes just below it, and the new text closes it (14 r3: 4–7 becomes 4–8).
  - The range's last lines only close a block opened above it, and the new text drops them (02 r1: 8–10 becomes 8–9). This case is new.
  - The new text starts with a line found elsewhere, so the edit moves to that block.
  - The read-coverage and apply-there logic the copy guard already used is now shared by all of these.
- **Delegation (`subagents.ts`):**
  - A writer child that reports "completed" with no successful write is told so once and continues. Only if it still changed nothing is it a failure. In 31 r2 the child again answered on its first reply without a call, and the parent then did the work itself, which the suite counts as a failure.
  - A blocked child now closes delegation, as a failed one does: in 39 r2 and r3 the parent re-sent the blocked assignment until the repeat stop.
- **`read_file` on a folder (`readFile.ts`):** names the folder's entries and an example path, instead of "The path is not a regular file", which 39 r1 repeated four times.
- **Empty writes:** in 38 r2 the model still sent empty text after the new message. Both empty-content messages now add that a value not yet worked out, such as a count, can be computed first with `exec` (`grep -c`, `wc -l`).
- **Not changed:**
  - 03 r1 alternated one search with `update_notes`.
  - 03 r3 ran out of model calls.
  - 12 r3's writer child broke the page with overlapping edits.
- **Checked:** typecheck clean. `mis-test.mts` now also replays the real 14 r3 and 02 r1 edits and checks that a balanced whole-block edit is unchanged. `child-test.mts` expects the one retry. All scratch tests pass.
- **Measuring:** `codeR5` runs the same 27 after the baseline rerun.

## 2026-11-06 — Baseline rerun on the fixed sidecar

- **Baseline code, fixed sidecar:** 17/27. 01 PFP, 02 FPP, 03 FPP, 12 PPP, 14 PPF, 31 PPF, 33 PPP, 38 FFF, 39 PFF.
- **Against round 4 (`codeR4`, 15/27) on the same seeds:**
  - round 4 won 3 pairs (01 r2, 31 r3, 38 r1);
  - the baseline won 5 (03 r3, 12 r3, 14 r2, 31 r2, 39 r1).
  - That is within the noise of 27 runs. The remedies so far show no measurable gain.
- **The sidecar alone moved the baseline from 15/27 to 17/27,** with the same code. That is the faster sampling, now without the crash.
- **Next:** if round 5 is not above the baseline, measure the remedies one group at a time against it, rather than adding more.

## 2026-11-06 — Round 5 measured; more seeds before more changes

- **Round 5 (`codeR5`):** 15/27. 01 PFF, 02 PPP, 03 FPF, 12 PPF, 14 PPF, 31 PFP, 33 PPP, 38 FPF, 39 FFF.
- **Against the baseline (17/27) on the same seeds:**
  - round 5 won 3 pairs (02 r1, 31 r3, 38 r2);
  - the baseline won 5 (01 r3, 03 r3, 12 r3, 31 r2, 39 r1).
  - That is the same split as round 4. Three rounds of remedies show no gain that 27 runs can see.
- **What the failures are:**
  - Most stop on repeated identical calls, not on a remedy misfiring.
  - In 39 r2 the parent read `shard01.txt` 15 times, even though the repeat message said the file was fully read and named the missing manifest.
  - The new edit retargets never fired in a failed run.
  - Writer children did better: only one of six writer runs in 12 and 31 ended in a failed child, against four in the baseline.
- **39 in every run:** the parent delegated a write to a `reader` child, which was blocked. The parent then looped on reads. The baseline did the same in two of three runs.
- **Decision:** no new remedy yet. A one-round ablation would sit inside the same ±2 noise, so I am first running seeds 4–6 for both the baseline and round 5 (54 runs each across both seed sets). Whether to keep, drop or ablate the round 3–5 changes is decided on that larger sample.
- **Held, not done:**
  - A repeat message that names the listed files not yet read. It is general for "read every file" requests, but it would be shaped by suite 39, which `stillMissing` already leans on.

## 2026-11-06 — Repeated calls: resample instead of refuse

- **The problem, measured over 164 eval runs (rounds 3–5 and the baselines):**
  - 829 calls were refused as exact repeats, 687 of them repeats of the call just before.
  - 83 runs, parents and children together, ended with "Stopped after the same tool call was repeated 3 times in a row". That is the most common stop by far.
  - After a first refused repeat the model sent the same call again 217 times in 278. After a second refusal in a row it did so 140 times in 174.
  - So the refusal text does not redirect the model. Each refusal kept in the prompt makes the next repeat likelier, which is why rounds of better wording did not help.
- **Change (`agent.ts`, `modelClient.ts`):**
  - A reply whose every call would be refused as a repeat is now discarded before it reaches memory.
  - The model is asked again, up to twice. The request ends with one system note, which the prompt does not keep. The note names the call and gives the refusal the harness would have sent, with any fix it offers and the "Still to do" hint.
  - The resamples run at temperature 0.7, then 1.0, with the configured seed plus 1, then plus 2.
  - When both resamples repeat too, the last reply is kept and refused as before. The ladder and stops are unchanged. No reply is resampled again until a call is not refused, so a model stuck past resampling costs at most 2 extra calls per streak: `end2-test`'s endless repeater takes 22 calls to stop, against 16 before and 30 without that cap.
  - Each resample costs a model call from the budget; a child still keeps two for its parent.
  - The refusal text now lives in one closure (`refusal`), shared by the loop and the resample check.
- **Replay on the real model (`replay-resample.mts`):**
  - Cases: 11 first repeats from round-4 and round-5 parent conversations, one per run, spread over 9 suites, each replayed from the saved history.
  - The control (the same prompt, run temperature and seed) repeated in only 4 of them, because the saved history lacks the notes block the live prompt had.
  - In all 4 of those, the first resample made a different call. Across all 11, both resamples did.
  - What it changed to: the next edit, a final answer after verifying, or `update_notes`. In one case (31 r3) the second resample wrote its answer as a code block.
- **Overlap with the baseline batch:** the replay ran 19:10–19:39 UTC with a second sidecar, alongside baseline seeds 4–6 (03 r1–r3). Those three runs failed by repeat stops, not timeouts (430–860 s of 1500 s), so the slowdown did not decide them.
- **Tests:**
  - New `resample-test.mts`: the discarded repeat stays out of memory, the note is not kept, temperatures and seeds are as above, a new call is never resampled, and the cap holds.
  - `four-fixes-test` and `ladder-test` now script more repeats, because resamples take scripted replies. All scratch tests otherwise behave as on the round-5 code, except that refusal texts printed by scripted single-repeat tests now go into the resample note.
  - Typecheck clean.
- **Measuring:** `codeR6` runs seeds 1–3 and 4–6 after the baseline's seeds 4–6 finish, then the round-5 code on seeds 4–6. Round 6 is compared with the baseline on all six seeds.

## 2026-11-06 — Baseline seeds 4–6 measured

- **Result:** the baseline code scored 14/27 on seeds 4–6, against 17/27 on seeds 1–3, so 31/54 across six seeds.
  - Seeds 4–6 by suite: 01 FPP, 02 FPF, 03 FFF, 12 PPP, 14 PFP, 31 FFF, 33 PPP, 38 PPP, 39 FFF.
  - Six seeds by suite: 01 4/6, 02 3/6, 03 2/6, 12 6/6, 14 4/6, 31 2/6, 33 6/6, 38 3/6, 39 1/6.
- **Seed noise is large:** on the same code, 38 went from FFF to PPP and 31 from PPF to FFF. A three-run swing on one suite is within noise, so rounds are compared on totals over six seeds, not per suite.
- **Every failure was a repeat stop:** of the 13 failed runs, 11 stopped on "the same tool call was repeated 3 times in a row" and 2 on "the same tool call returned the same result 5 times". This is the failure the resample change (entry above) targets.
- **Next:** round 6 runs seeds 1–3, then 4–6; the round-5 code then reruns seeds 4–6. Both are compared with this 31/54.

## 2026-11-06 — Round 6 (resampling repeats) measured on seeds 1–3

- **Result:** 20/27, against 17/27 for the baseline and 15/27 for round 5 on the same seeds. It is the best round so far, but three runs is inside the noise the baseline showed between seed sets (17 vs 14), so seeds 4–6 decide it.
  - By suite: 01 PFF, 02 PPP, 03 FPP, 12 PPP, 14 PPP, 31 PPP, 33 PPP, 38 PFP, 39 FFF.
- **The mechanism did what it was built for:**
  - Repeats refused in transcripts: 13, against 62 and 45 for the baseline seed sets and 178 for round 5.
  - Stops on "repeated 3 times in a row", parents and children: 2, against 14 and 15 for the baseline and 15 for round 5.
  - First resamples: 64. A second resample was needed 19 times, so 45 of 64 (70%) broke the repeat on the first try.
- **What the 7 failures were:**
  - 03 r1, 39 r1, 39 r3 stopped on "calls kept returning the same results". The model now cycles instead of repeating: search ↔ read_file of the same file (03 r1, 39 r1), or re-reading all seven shards in order without writing (39 r3). Nothing changed between the calls, and none of these runs had been compacted, so the earlier results were still in the prompt. Same-result stops rose from 2–3 per round to 5.
  - 39 r2 wrote a partial manifest, then kept re-reading it until the ladder stopped it; shards 04–07 were never added.
  - 38 r2 resampled into variants of a failing `grep … && wc -l` on a made-up path, then stopped on exact repeats.
  - 01 r3 timed out at 1500 s, churning ~60-line edits of todo-app.html; 8 of its replies were resamples of one such edit, each about 40 s to generate.
  - 01 r2 answered, but the file lacked localStorage or Delete.
- **Cost:** 2.63 h wall for 27 runs, against 1.86 h for the baseline and 2.80 h for round 5. The slow suite is 01 (mean 855 s; round 5 981 s, baseline 396 s), so most of that slowdown came before round 6.
- **Next:** round 6 seeds 4–6 are running, then the round-5 code on seeds 4–6. No change until both are in. The candidate after that is cycles: a read-only call identical to an earlier one with nothing changed since gets the same answer, so it could be resampled the same way.

## 2026-11-06 — Round 6 measured on seeds 4–6: 35/54 against 31/54

- **Result:** 15/27 on seeds 4–6, against 14/27 for the baseline. Over six seeds round 6 has 35/54 and the baseline 31/54.
  - Seeds 4–6 by suite: 01 FFF, 02 FPF, 03 FFP, 12 PPP, 14 PFP, 31 PPP, 33 PPP, 38 FPP, 39 FFF.
  - Six seeds, round 6 against the baseline: 01 1/6 vs 4/6, 02 4 vs 3, 03 3 vs 2, 12 6 vs 6, 14 5 vs 4, 31 6 vs 2, 33 6 vs 6, 38 4 vs 3, 39 0 vs 1.
  - The gain is mostly 31 (+4). 01 lost 3, all to timeouts.
- **Repeat stops stay low:** one "repeated 3 times in a row" stop on seeds 4–6 (baseline 15), 22 refused repeats (baseline 45), 92 first resamples, 32 second ones.
- **Stuck runs now end later and in other ways.** Over the 54 runs, round 6 had 4 timeouts, 3 budget exhaustions and 1 context overflow; the baseline had none of any. Same-result stops: 10 against 4. Wall time on seeds 4–6 was 3.76 h against 2.05 h.
- **01's timeouts:** after its first create_file, the model keeps rewriting the whole page, step by step through its own notes plan (add CSS, add JS), and the round 3–5 edit guards reject its overlapping edits ("Not applied: … bracket"), so it falls back to full rewrites. Each rewrite is 1,600–2,000 tokens, about 4 minutes at the 6–8 tokens/s these runs decoded at. A resample of such a rewrite costs another 4 minutes; one run made 9 calls in 25 minutes. Round 5 already had this on seeds 1–3 (01 at 981 s mean, one timeout), so most of it predates round 6.
- **First resamples by size of the repeated call (rounds 6, both seed sets):** under 300 characters, 86 of 125 broke the repeat; 300–1,500, 9 of 15; over 1,500, 10 of 15. So big writes resample about as well as small calls; they only cost more.
- **Decision:** keep resampling. Wait for the round-5 code on seeds 4–6 (running) to separate round 6's effect from rounds 3–5's. No replay or second sidecar while it runs, because 01 runs near the 1500 s limit and contention would decide them.

## 2026-11-07 — Round 7: a re-run read is a repeat too

- **Why:** with exact repeats resampled, round 6's stuck runs looped instead: search ↔ read_file of one file, or re-reading seven shards in turn, with nothing changed between. Over its 54 runs, same-result stops rose to 10 (baseline 4), and an offline pass over round 6's parent transcripts (`cyclesim.py`) found 88 such re-run reads: 54 in 8 failed runs (02, 03, 39) and 34 in 11 passed runs, mostly 31 re-reading its finished outputs before answering.
- **Change (`agent.ts`):** a `read_file` or `search` identical to one already run in this request is refused like a repeat, so it is also resampled, when:
  - only `read_file`, `search` and `update_notes` calls have run since it;
  - no compaction has happened since, because the earlier result may have left the prompt;
  - no program has been left running in this request (an exec result with a `process_id`, or `start_process` still running), because one could change files.
  - The grounding read counts as a run read. The refusal says "already made this exact call" unless the call is the one just before.
- **Cost:** a scripted model alternating two reads forever stops after 17 model calls, against 9 before; the cap from round 6 still bounds it.
- **Tests:** new `cycle-test.mts` (the loop is resampled; a read after an edit, after a compaction and while a program runs all run; the consecutive wording stays; an endless alternation stops). All other scratch tests match round 6 except `interleave-test`'s alternating reads, which are now refused instead of re-run. Typecheck clean.
- **Measuring:** after the round-5 rerun, a replay of the first loop in each of 19 round 6 runs (`replay-cycle.mts`), then round 7 (`codeR7`) on seeds 1–3 and 4–6, compared with round 6's 35/54.
- **Not done here:** 01's timeouts come mostly from the round 3–5 edit guards; that is a separate change, held for review.

## 2026-11-07 — Round 5 on seeds 4–6: resampling is round 6's gain

- **Result:** the round-5 code scored 16/27 on seeds 4–6 (01 FPF, 02 FPF, 03 FFP, 12 PPP, 14 PFP, 31 PPP, 33 PPP, 38 FPP, 39 FFF), so 31/54 over six seeds, the same as the baseline.
- **Six seeds by suite (baseline / round 5 / round 6):** 01 4/2/1, 02 3/4/4, 03 2/2/3, 12 6/5/6, 14 4/4/5, 31 2/5/6, 33 6/6/6, 38 3/3/4, 39 1/0/0. Totals 31 / 31 / 35.
- **Attribution:**
  - Rounds 3–5 net nothing against the baseline: they traded 01 (4 → 2) for 31 (2 → 5).
  - Round 6 against round 5, run for run on the same seeds: 6 wins, 2 losses. That is +4, in the right direction but not yet beyond chance (a sign test on 6 against 2 gives about 0.3).
  - 01's slowness is from rounds 3–5: its mean run was 981 s and 1056 s for round 5 on the two seed sets, against 396 s and 281 s for the baseline.
- **Stops on the round-5 code, seeds 4–6:** 8 of its 11 failures stopped on "repeated 3 times in a row", like the baseline, which is what round 6 removed.
- **Next:** the round 7 replay, then round 7 on six seeds against round 6's 35/54. 01's edit guards stay held for review.

## 2026-11-07 — Round 7 replay: re-run reads on the real model

- **Replay (`replay-cycle.mts`):** the first re-run read in each of 17 round 6 conversations (two of the 19 picked had none once refusals were skipped), replayed from the saved history: control at the run's temperature and seed, then the resample note at 0.7 and 1.0.
  - The control re-ran the same read in only 5 of 17, because the saved history lacks the notes block the live prompt had.
  - Over all 17, the first resample made a call not already run in 11, the second in 13. No reply was malformed.
  - In the 5 faithful cases, both resamples stayed on reads already run in 3: 31 twice (re-reading its finished outputs, a run that passed anyway) and 14 r3 (re-reading stats.json). There the kept reply is refused and the round 6 ladder takes over, as designed.
  - Some resamples at 1.0 gave a final answer mid-task (02 r3: "the variable `character` is not defined"). The check before the final answer catches only failed edits and missing files, not failing tests, so such an answer can end a run early; round 7 will show whether that costs passes.
- **Decision:** run round 7 on seeds 1–3, then 4–6. Started 01:35.

## 2026-11-07 — Round 7 seeds 1–3 void: the machine ran the model 5× slower

- **What happened:** round 7 on seeds 1–3 (`ev/r7`) scored 14/27 in 7.74 h, against round 6's 20/27 in 2.63 h. The score does not measure the change.
  - Decode ran at a median of 2.3 tokens/s, against 11.4 in round 6. Prefill ran at 27 tokens/s, against 91. The slowdown was the same from the first run (01:35) to the last.
  - 11 of the 13 failures ended on the 1500 s task limit or a 300 s model-call timeout. Suites that pass easily took 5–6× longer (33: 78 s → 458 s, 12: 140 s → 809 s).
- **When it began:** near the end of the round-5 rerun on seeds 4–6. Its runs decoded at 9–12 tokens/s until 00:13, then 6–7 (38, from 00:18) and 4 (39, 00:44–00:54). Round 6's own last runs (38, 39 at 17:47–18:23 on 11-06) had also dropped to 5–6, and seeds 4–6 decoded at 7–10. So speed drifted within earlier rounds too, which weighs most on 01, the suite that runs near the time limit.
- **Likely cause, not proven:** memory pressure.
  - Swap stood at 5.4 of 6 GB, with about 90 MB free.
  - The Claude app's sandbox VM held about 6.3 GB (2.3 GB resident plus 4.1 GB compressed).
  - The sidecar keeps its 5.3 GB of model and cache pinned in memory.
  - It is not a code or binary change: the sidecar binary dates from 11-06 06:22 for every round, and its startup log (Metal on the M4, a 12.7 GB working set) matches round 6's line for line.
  - It is not power or heat: on AC, low power mode off, no thermal or performance warnings recorded.
  - It is not a leftover process: no eval process outlived its run.
  - Other apps used 15% of the GPU while the sidecar was stopped. GPU time per process needs sudo.
- **Checked after stopping:** suite 33 alone on a fresh sidecar took 353 s (a 3,593-token prefill in 140 s), so the slowdown outlives the sidecar.
- **Still readable from the void run:** the new refusal ("already made this exact call") fired in 03, 31 and 39, with no harness errors. In 31 the two resamples often swapped one finished read for the other (page.html ↔ datum.json), so they were refused in turn; those runs passed.
- **Decision:**
  - Stopped seeds 4–6 (`ev/r7b`) after its first run.
  - `queue-r7c.sh` now waits until the VM exits or swap falls under 3 GB, then runs suite 33 once as a speed check. If that takes over 200 s it stops. Otherwise it reruns round 7 on seeds 1–3 (`ev/r7c`), then 4–6 (`ev/r7d`).
  - `ev/r7` is kept as the slow-machine record.
  - From now on, decode speed per run goes next to every comparison (`speedtime.py`).

## 2026-11-07 — Speed restored; round 7 rerun started

- **Fix:** stopped the Claude app's sandbox VM, which was idle (under 1% CPU) and held about 6.3 GB. Swap fell from 5.4 to 2.5 GB.
- **Speed afterwards (suite 33, `ev/bench-gate`):**
  - A 3,594-token prefill took 21 s (170 tokens/s), against 140 s before and 91 tokens/s median in round 6.
  - Short generations ran at about 17 tokens/s.
  - Memory pressure is therefore confirmed as the cause of the void run.
- **Gate mistake:** `queue-r7c.sh` judged speed by the suite's wall time (over 200 s means slow). The check took 217 s only because the model took a longer path that time (6 failed `npm test` runs before passing). Speed has to be judged in tokens per second, not wall time.
- **Rerun:** `queue-r7d.sh` started round 7 (`codeR7`) at 10:23, on seeds 1–3 (`ev/r7c`), then 4–6 (`ev/r7d`). Each half prints its median decode speed when it ends.

## 2026-11-07 — Round 7 rerun on seeds 1–3; round 8: the resample cap counts update_notes

- **Round 7 rerun on seeds 1–3 (`ev/r7c`):** 18/27, against round 6's 20/27, round 5's 15 and the baseline's 17. Median decode was 13.6 tokens/s; 39 ran at 5–6 because the user's apps were back in use. Wall time 2.98 h against 2.63 h.
  - By suite, round 6 → round 7: 01 PFF → FPF, 03 FPP → FPF, 14 PPP → PPF, 38 PFP → PPF; the other five suites were unchanged.
  - Run for run, round 7 won 2 (01 r2, 38 r2) and lost 4 (01 r1, 03 r3, 14 r3, 38 r3). That is within noise. 38 r3 timed out.
- **What round 7 changed in the runs:**
  - Same-result stops fell from 5 to 2, the target.
  - The loops moved, though. Refused repeats rose from 13 to 35, second resamples from 19 to 53, repeat stops from 2 to 3, budget endings from 1 to 2, and timeouts from 1 to 2.
- **39 is not a repeat problem.** The model reads the 7 shards, writes the manifest empty (it never works out the counts), then re-reads every shard. The empty create counts as a change, so those re-reads are allowed.
- **A round 6 defect found:**
  - The resample loop ran only while `repeats === 0`, but a refused `update_notes` repeat counts in `notesRefused`, not `repeats`. A call to a closed `update_notes` counts in neither.
  - So a model stuck on its notes was resampled twice on every turn: 17 second resamples by `update_notes` in `r7c`, six turns in a row in 03 r3.
- **Change (round 8, `codeR8`):**
  - `refusedLast` in `agent.ts` is set by any refused repeat, `update_notes` included, and by a call to a closed `update_notes`.
  - It is cleared wherever `repeats` is reset (an accepted call, a ladder note, the offer to answer).
  - The resample loop now checks it instead of `repeats === 0`. Nothing else changes.
- **Tests:**
  - New `notes-resample-test.mts`: a model that repeats its notes 8 times costs 12 model calls and 2 resamples, against 24 and 14 on the round 7 code. A later repeat is still resampled once a call was accepted.
  - Every other scratch test gives the same output as round 7's code (`parse-fix-test` differs only in a stack-trace path). Typecheck clean.
- **Queued:** `queue-r8.sh` runs round 8 on seeds 1–3 (`ev/r8`), then 4–6 (`ev/r8b`), after round 7's seeds 4–6 (`ev/r7d`, running).
- **Note:** the round 8 code was first frozen into the repo by mistake (a relative path, `codeR8/`). That copy was removed, and the code was frozen again under the scratchpad.

## 2026-11-07 — Round 7 on six seeds: 38/54, against round 6's 35

- **Seeds 4–6 (`ev/r7d`):** 20/27, against round 6's 15/27 on the same seeds. Median decode was 9.2 tokens/s against round 6's 9.1, so the comparison is at the same speed.
  - By suite, round 6 → round 7: 01 FFF → PPF, 02 FPF → FPP, 14 PFP → PPP, 38 FPP → PPP; 03 (FFP), 39 (FFF) and the three all-pass suites were unchanged.
  - Run for run, round 7 won 5 and lost none.
- **Six seeds:** round 7 38/54, round 6 35/54, round 5 31/54, baseline 31/54. Run for run, 7 wins and 4 losses, which is still within noise (a sign test gives p ≈ 0.55). Round 7 is kept: nothing in it got worse at equal speed.
- **Runs, round 6 → round 7 (six seeds):**
  - Same-result stops fell from 10 to 4. Repeat stops rose from 3 to 5; same-failure stops stayed at 1.
  - Budget endings rose from 3 to 6; timeouts fell from 4 to 3.
  - Second resamples rose from 51 to 98, and refused repeats from 35 to 56.
- **Budget endings are resample cost.** Five of round 7's six budget endings failed (01 r2 on seed 5 passed). Each spent 11–28 of its 45 model calls on resamples:
  - 03 r3 on seed 3 spent all 28 on `update_notes` repeats, the leak round 8 fixes.
  - The others went on repeated `edit_file` and `read_file` calls, which round 8 does not change.
- **Next:** round 8 (`codeR8`) started at 16:36 on seeds 1–3 (`ev/r8`), then 4–6 (`ev/r8b`). It will be compared with round 7 on the same seeds, with decode speed next to each result.

## 2026-11-07 — Round 8 on seeds 1–3: 21/27, against round 7's 18

- **Result (`ev/r8`):** 21/27, against round 7's 18/27 on the same seeds (`ev/r7c`) and round 6's 20. Median decode was 11.2 tokens/s against round 7's 13.6, so round 8 was not helped by speed. Wall time was 2.47 h against 2.98 h.
  - By suite, round 7 → round 8: 01 FPF → PPP, 02 PPP → PFP, 14 PPF → PPP, 38 PPF → PPP; 03 (FPF), 39 (FFF) and the three all-pass suites were unchanged.
  - Run for run, round 8 won 4 and lost 1 (02 r2, a repeat stop).
- **What changed in the runs, round 7 → round 8:**
  - Second resamples on `update_notes` fell from 17 to 4, the target. All second resamples fell from 53 to 31, and refused repeats from 35 to 8.
  - Budget endings fell from 2 to 1, and timeouts from 2 to 0. Same-result stops were 2 → 3, and repeat stops 3 → 3.
- **Still open:** `read_file` is now most of the second resamples (24 of 31). 39 still fails all three runs, the same way as before.
- **Next:** round 8 on seeds 4–6 (`ev/r8b`) started at 19:04. It will be compared with round 7's 20/27 on those seeds.

## 2026-12-05 — LangGraph/LangChain/MCP migration: plan drafted (MIGRATION.md)

- Context: request to move orchestration onto LangGraph.js / LangChain.js v1 and serve the built-in tools over MCP without lowering eval pass rates; sidecar, Qwen renderer, parsing, guardrails, notes, compaction, subagents and ConversationStore/WorkspaceHistory must keep working as today. Wrote MIGRATION.md (current wiring, corrected mapping, risks, phases, pinned versions). No code changed yet.
- Corrections to the requested plan found while reading code and current docs: `MultiServerMCPClient` is deprecated in @langchain/mcp-adapters 2.0 (now `MCPAdapter`, tool names server-prefixed by default); Writer children cannot run commands today, and the saved `delegate` description says so; the adapter gives no way to add request `_meta`, which the per-call read ledger (turn, readRanges, baselines) needs; tools print to stdout and `/attach` streams to stdout, which an MCP stdio server cannot do; `interrupt()` re-runs its node on resume, so approvals need their own state-free node; the sidecar already returns reused/prefilled tokens on `generate`.
- Rationale: keep prompt bytes identical (prefix reuse, model behavior, saved-schema matching) and keep the harness as the owner of messages and ledger.
- Status: OPEN — awaiting approval of MIGRATION.md and decisions D1–D9 (client API, Writer tools, `_meta` transport, HITL scope, user program commands over MCP, eval cost ~11.5 h per REPEATS=3 run, what counts as a lower pass rate, frozen baseline code, Claude Code CLI not on PATH). Baseline not yet recorded.

## 2026-12-05 — Migration D1 decided: MCPAdapter instead of MultiServerMCPClient

- Context: MIGRATION.md decision D1. The request named `MultiServerMCPClient`; in @langchain/mcp-adapters 2.0.3 that is a deprecated alias of `MCPAdapter`.
- Decided (user): use `MCPAdapter`, with `prefixToolNameWithServerName: false` so tool names and saved tool schemas stay as today. MIGRATION.md updated (status line, step 3 mapping, D1, Phase 3).
- Status: D2–D9 still OPEN; no code changed; baseline not yet recorded.

## 2026-12-05 — Migration plan rewritten: one createAgent factory, no legacy conversations, replay testing

- Context: after reviewing which decisions need the user, the eval cost and whether the framework can simplify the harness, the user approved rewriting MIGRATION.md in a new direction.
- Decided (user): `createAgent` + harness middleware for the parent and both children (one factory, `createHarnessAgent(profile)`), replacing the earlier plan of a hand-built `StateGraph` for the parent plus separate child middleware; drop resuming old-format conversations (v1 headers, `run_command`, process sessions, old `search` variant, legacy prompt); testing by replaying recorded sidecar traffic at every phase plus a 15-suite core set × seeds 1–3 live at four checkpoints (~9 h total instead of ~70 h).
- Design point found in the docs: in per-call approval mode, middleware listed before `humanInTheLoopMiddleware` re-runs up to the pause on resume, so `toolGuard` must decide purely from state and commit its updates via a `Command` after its handler returns; `toolGuard` wraps the approval step so refused calls never reach the reviewer.
- Rationale: one implementation of the guardrails instead of two; less code tied to old conversations; the migration's goal is equivalence, which byte-identical replay checks exactly and cheaply, with pass rates as a second check.
- Not simplified now, on purpose: guardrails, Qwen rendering/parsing, prefix-cache handling, compaction, ConversationStore; pruning guardrails is a later, separately measured step.
- Status: OPEN — D2 (Writer tools stay as today), D3 (`_meta` via the adapter's SDK client), D4 (approval scope incl. `create_file`, `process stop`, Writer delegations), D5 (user program commands over MCP), D7 (stop rule) await approval. No code changed; baseline not recorded.

## 2026-12-05 — Migration built: createAgent loop, SidecarChatModel, approval; MCP dropped

- Context: user dropped MCP and asked to build the rest with minimal code changes, then test. Open decisions D2/D4/D7 taken as recommended (Writer tools unchanged; approval on edit/create/delete/exec, `process` send_input/stop, Writer delegations; stop if total or any suite's passes drop).
- Changed:
  - Phase 1, old-format conversations dropped: `run_command` tool and its own helpers (runCommand.ts keeps what `exec` uses), `processes.ts`, the legacy `search` variant and prompt selection (main.ts), v1 rewind branch.
  - Phase 2, `ts/src/providers/chatModel.ts`: `SidecarChatModel` (BaseChatModel over SidecarProvider; qwen.ts rendering/parsing/grammar unchanged; maxRetries 0) with lossless message conversion; `ModelClient` deleted; sidecar.ts logs reused/prefilled tokens per call.
  - Phase 3: `Agent.run`'s loop runs on `createAgent` with one harness middleware (callModel/startTurn, conclude, runCall); loop bodies moved verbatim, same indentation; children use the same agent. subagents.ts validates reports with a zod schema (same limits and error text) and scopes Reader/Writer tools from `READ_ONLY_TOOLS`.
  - Phase 4: per-call `humanInTheLoopMiddleware` (approve / edit JSON / reject) inside the harness middleware, MemorySaver only while approval is on, thread deleted per task; `--no-approve` / `HARNESS_APPROVE=off`; main.ts reads approvals from the same line iterator as tasks.
  - Pinned langchain 1.6.10, @langchain/core 1.5.2, @langchain/langgraph 1.7.7, zod 4.6.7; `ts/node_modules` symlink so ts/ resolves them.
- Mistakes and corrections:
  - Adding a `readOnly` field to ToolDefinition would have changed `Agent.estimate` (it serializes tools) and so `max_tokens`; reverted, a list is used instead.
  - `tool()` turns all-string JSON schemas into string tools; DynamicStructuredTool is used directly.
  - createAgent ends a run after a reply without tool calls even when afterModel asks to jump back, and a jump skips beforeModel; re-asks now add a marker message and the turn starts inside wrapModelCall.
  - A shell parse error briefly started a 45-suite baseline; stopped and restarted with the 15-suite list.
- Testing (record/replay via `evals/migration/sidecar-proxy.mjs`, no harness/driver changes):
  - Render round trip over 51 saved conversations: 0 mismatches.
  - Replay of the 18 fully recorded baseline runs (6 suites): 15 byte-identical with the same verdicts; the 3 `13-process-io` runs diverge at an `exec` timing line, and so does the unchanged baseline code, so that suite is live-only.
  - Approval on against the replay: approve-all kept all 38 requests identical; reject and edit behave as designed.
- Status: OPEN — baseline is partial (6 of 15 suites × 3); the user stopped the runs to free RAM. Remaining: finish the baseline (9 suites), replay them, one live run of the new code on the 15 suites, then compare pass rates and reuse numbers. Nothing committed.

## 2026-12-10 — Evals moved to Vitest; suites cut from 45 to 25

- Context: the user wanted one evaluation framework that is easy to follow, run on this machine, with as little complexity as possible. Weighed LangSmith (hosted; free plan fits the volume, but results live in their cloud with 14-day retention), Langfuse (self-hosted: 7 Docker services, 16 GiB RAM recommended), evalite (now deprecated by its author) and Vitest (already a dependency, local, plain pass/fail). User chose Vitest, then asked to cut the bench to about 25 suites.
- Changed:
  - `evals/evals.test.mjs` + `evals/vitest.config.mjs`: one test per suite and seed (SEEDS, default 1,2,3), run one at a time; a failed test lists the failed steps and checks; each test is annotated with its hiccups and transcript path. Run: `npm --prefix ts/src/dependencies run evals` (`-- -t <suite>` for one).
  - `evals/driver.mjs` is now the per-suite helper (exports `Suite`, `SUITES`); its CLI, suite selection, REPEATS/SEED_BASE loop, `rates.json` and `summary.json` are gone (Vitest does that). Results go to `results/<suite>/r<seed>/` always.
  - `evals/suites.txt` lists the 25 suites that run: the 15 migration core suites plus 09, 14, 24, 30, 35, 41, 42, 43, 44, 45. The other 20 moved to `evals/archive/`; `build-seeds.mjs` writes listed suites to `suites/` and the rest to `archive/` (rebuild reproduced all 137 files byte for byte; lint clean).
  - Held-out set is now 12, 24, 43, 45 (02 and 33 were archived).
  - Removed the deprecated `evalite` devDependency; migration `run.sh` / `replay-check.sh` now call Vitest.
- Checked: Vitest run against the replayed model reproduced the recorded verdicts (06-delegation fails 3/3; 10 and 16 pass 3/3); the replay check through Vitest still gives 15 of 18 recorded runs identical (13-process-io is timing-dependent, as before).
- Noted: the driver's hiccup counts can differ between identical runs (e.g. task-stopped×3 live vs ×2 replayed, with one `Task stopped:` line in both transcripts), because it scans output as it streams; counts are indicative, not exact.
- Status: OPEN — the before/after migration comparison (frozen baseline code vs final code, 25 suites × 3 seeds, ~4 h per side) has not been run; it needs the model loaded.

## 2026-12-10 — Eval bench refocused on coding: 20 suites, one seed by default

- **Decision (user):** the bench should test coding, not harness mechanics. 20 suites at seed 1 (20 tests, about 70 min); `SEEDS=1,2,3` only when comparing code versions.
- **Kept as they were (10):** 02, 03, 06, 10, 11, 13, 14, 17, 22, 45.
- **Rewritten (2):** 01 now puts the to-do logic in `todo.js`, and a hidden Node script checks add, toggle, delete and saving (before, it only checked that three words appeared). 16 is now "remove dead code": two unused files plus two unused functions the agent must find, with tests that fail if a used helper goes.
- **New (8):** 46 Python bug fix (unittest), 47 implement stubs to pass tests, 48 rename across three files, 49 explain a failing test in DIAGNOSIS.md without fixing it, 50 add a server endpoint and try it with curl, 51 Python to-do CLI, 52 log analyzer, 53 `money.js` from a spec with hidden tests.
- **Archived (33):** everything else, including all harness-mechanics suites (rewind, resume, checkpoints, `/attach`, notes, compaction, budgets). Those are better tested without the model (replay), not in this bench.
- **Driver:** one new check kind, `command` (run a command in the workspace, pass on exit 0; `{hidden}` = the suite's `hidden/` folder, never copied into the workspace). `build-seeds.mjs` gained a `hidden()` writer.
- **Held out:** 45, 46, 48, 49, 52 (one per area). 12, 24, 43 left with the archive.
- **Verified without the model:** for all 10 new or rewritten suites, the checks fail on the untouched seed and pass on a reference solution I wrote; two wrong solutions (float rounding in `money.js`, blaming `restock` in 49) fail. Unchanged suites rebuild byte-identical; lint is clean. No live model run yet.
- **Migration effect:** the replay corpus shrinks to 06, 10, 11; the before/after comparison runs on these 20 suites (MIGRATION.md §3.2).

## 2026-12-11 — First live run of the LangChain code on the 20 coding suites

- **Result:** 8 of 20 pass at seed 1 (02, 14, 01, 45, 10, 49, 13, 22). About 2 h, not the 70 min estimated: failing runs often go 5–20 min before a guardrail stops them. Output in `evals/migration/new-live/`.
- **Failure modes:** 7 stopped on the repeated-call guardrail, 1 on the model-call budget, 1 on a call failing the same way 4 times; 51 and 06 finished but failed checks; 17's harness exited after a sidecar request timed out.
- **Environment problem found:** ripgrep is not installed. `rg` in the interactive shell is a Claude Code shell function, not a binary, so the harness's `search` tool and `rg` via exec fail with `spawn rg ENOENT`. It hit 03, 11, 16, 17, 48 (all failed) and 4 of the old baseline transcripts too, so it predates the migration.
- **Suite bug found:** 06's check `transcriptCount "subagent reader"` never matches what the harness prints; it failed the same way in all 3 old-code baseline runs while `src/summary.js` was correct.
- **Driver fix:** the driver now sets `HARNESS_APPROVE=off` itself; before, only `migration/run.sh` did, so a plain `npm run evals` would have waited for approvals.
- **Migration verdict:** not established by this run. The 4 suites that overlap the old baseline (06, 10, 11, 13) have the same pass/fail as the old code. A before/after on the same 20 suites is still needed. Prefix reuse is 93.4% of prompt tokens over 1,531 calls; replay already showed identical requests (hence identical reuse) on matching trajectories.

## 2026-12-11 — Correction: suite 06's check is not broken; ripgrep installed

- **Correction to the previous entry:** 06's `transcriptCount "subagent reader"` does match real output; the harness prefixes a child's turns with `[subagent reader] ` (agent.ts), and older 06/30 transcripts contain it. In the new-code run (and the 3 old baseline runs) the Reader made no tool calls and returned a report with fabricated evidence (it cites src/summary.js before that file existed). The check caught a real failure; it stays as is.
- **ripgrep 16.0.0 installed** with Homebrew (`/opt/homebrew/bin/rg`), approved by the user. Node's `execFile("rg")` now finds it.
- **Next:** before/after on the 20 suites at seed 1: old code (`evals/migration/baseline-code`) into `evals/migration/old-live/`, then the new code again into `evals/migration/new-live-2/`, both with ripgrep present.

## 2026-12-11 — Before/after run interrupted by lid-closed sleep

- The old-code run started 2026-12-11 ~01:00 UTC. The Mac entered Clamshell Sleep at 04:31 UTC (23:31 local), during suite 53; every suite from 53 on failed on sidecar timeouts or "harness exited", taking 15–40 min each. Those 12 old-code results are invalid. Claude's keep-awake only blocks idle sleep, not lid-closed sleep.
- Valid old-code results (seed 1, ripgrep present): pass 02, 46, 14, 01; fail 11, 47, 51, 52. The first new-code run gave the same on these 8 except 46 (new: fail). One seed each, and 46 is held out, so not read for fixes; it needs the repeat run before any conclusion.
- Stopped the new-code half of the run (it had just started) and the model, to avoid more invalid results. Remaining: old code on the 12 suites from 53 on, then new code on all 20, about 4 h, with the lid open.

## 2026-12-12 — Docs brought in line with the LangChain version; walkthrough page added

- **notes/SYSTEM_FLOWS.md** now describes the code as it runs: a dated note at the top; section 1's diagram shows `createAgent` + harness middleware and `SidecarChatModel`, and the model as Qwen2.5-Coder-7B (it said Qwen3-4B); section 3 is the `createAgent` loop, with a table mapping each step to its hook and closure (`startTurn`, `callModel`, `conclude`, `runCall`) and notes on middleware order, the call queue, the "ask again" marker, state, error unwrapping and the checkpointer; section 4 adds the `SidecarChatModel` hop; section 6 drops the deleted `run_command`, `start_process` and `send_input` tools, moves their command rules under `exec`, and adds an Approval subsection; section 7 adds the code-enforced Reader/Writer tool lists and the zod report; sections 13–15 updated (rejections, error unwrapping, recursion limit, approval switch, evals instead of "no tests"); `c/src` paths corrected to `notes/c/src`.
- **MIGRATION.md** gained an "As built" section: the `Agent` class and one `harness` middleware instead of the planned factory and six middleware, state kept in closures and the tool context, zod via `safeParse` rather than `responseFormat`, what was deleted and kept, and the results so far. Sections 2–5 stay as the approved plan.
- **notes/walkthrough/** added: `build.mjs` generates `index.html`, a 14-section top-down guide with 44 source files embedded and 61 links to exact lines, found by text so they survive code changes.

## 2026-12-12 — Codebase simplified: one repeat rule, no repair search, plain edit_file, no v1 conversations

- **Decision (user):** shrink the codebase for readability, accepting some behavior change and no live re-measurement ("I think it's acceptable to just make the edits").
- **Evidence used to choose cuts:** in 29 live eval transcripts, resampling fired 189 times (21 runs), refused repeats 96 (15 runs), the stuck ladder 25 (13 runs), yet 14 runs still ended stopped on loops; the repair search offered a fix twice.
- **Removed:** resampling, the stuck ladder and pause, next-step hints (`nextStep`, `latestFailure`, `stillMissing`), the same-failure / same-result / read-only-repeat counters, the update_notes special cases, the offer-to-answer note, the written-call-to-withdrawn-tool check, the repair search (`repair.ts`, `suggestFix`, `rangeFix`, `leftProblems`), the quoted-lines side model call, the done-step-names-missing-file check, the findings print on a stop, `edit_file`'s automatic range moving and widening and its warnings, old-format (v1) conversation support in `ConversationStore` and `main.ts`.
- **Kept:** one repeat rule (refuse a call identical to the one just before it, `process` exempt; the third refusal in a row stops the task), schema argument checks, grounding read, read-before-write, the code-block split refusal (simplified to a bracket-count check), the code-block-in-answer note, finishing checks (failed latest change, new problems, `npm test`), budgets, compaction (read records now simply cleared), approvals, notes, subagents.
- **Restructured:** `agent.ts` 1,181 → 412 lines, with `src/guards.ts` (argument checks, grounding lookup) and `src/finishing.ts` (finishing checks); `runCommand.ts` renamed `commands.ts`; the four chained prompts collapsed into `fileToolRules(main)`, `CHILD_SYSTEM_PROMPT` and `SYSTEM_PROMPT`, verified byte-identical before one later wording fix (the prompt no longer mentions edit "warnings"). TypeScript total 5,777 → 4,739 lines.
- **Verified:** typecheck; replay of recorded runs: `10-quick-question` ×3 byte-identical end to end, `06` and `11` identical up to the first point where a removed rule fired in the recording (a resample), `13` timing-dependent as before, `16` rewritten since recording; direct checks of `edit_file` (read-before-write, no-op refusal, code-block refusal) and of `ConversationStore` (create, checkpoint, rewind to #0 restoring messages and files, resume). **Not verified:** live pass rate after the change.
- **Docs updated:** README, ARCHITECTURE, notes/SYSTEM_FLOWS.md (§3 repeats and finishing checks, §6 edit_file and repair), notes/STATUS.md, MIGRATION.md (As built), and the walkthrough page (guardrails section rewritten, file list, interview answers).

## 2026-12-12 — Stage 2: LangChain owns the loop

- **Decision (user):** "Migrate everything to langchain", keeping the sidecar, Git checkpoints, custom compaction, ConversationStore/WorkspaceHistory and the Reader/Writer subagents.
- **Built:** `agent.ts` now hands the loop to `createAgent` with four middleware — `limits` (budgets, turn limit), `prompt` (view + notes, compaction before the call and once on overflow), `answers` (code-block note, finishing checks, rejected answers, `jumpTo`), `toolGuard` (tool budget, unknown tool, non-object JSON, repeat rule computed from graph state) — plus `humanInTheLoopMiddleware` for approvals. LangChain runs the tools (`src/tools/langchain.ts`, `DynamicStructuredTool` with an open schema and the real parameters in metadata); errors moved to `src/errors.ts`. Messages come back from `agent.graph.getState` into the harness memory after each run.
- **Line count:** `agent.ts` 412 → 370; TypeScript total 4,739 → 4,756. The estimate given beforehand (~4,550–4,600) was wrong; the gain is structure (LangChain's hooks instead of a hand-written loop), not size.
- **Verified:** typecheck; replay of recorded runs mismatches at exactly the same requests as before stage 2 (10-quick-question ×3 byte-identical); approval smoke on 06 (approve, reject, user edit persisted into the saved call); live seed-1 run of 06 and 22: 22 passes; 06 delegates but the Reader again makes no tool calls (`transcriptCount:subagent reader` count=0), the same failure the old code had.
- **Docs updated:** SYSTEM_FLOWS §3/§4/§6/§13, MIGRATION.md (As built), README, ARCHITECTURE, walkthrough page.
