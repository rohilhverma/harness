# System flows

How the harness works end to end. Each section has one diagram, the code that
runs it and the facts worth remembering. Numbers are the defaults in code.
Evidence and open items live in [decisions](decisions.md).

Updated 2026-12-12 for the LangChain version: each task is a LangChain.js v1
agent (`createAgent`, LangGraph underneath) whose state holds the task's
messages, whose tools LangChain runs, and whose rules are five named
middleware; the model is a LangChain chat model over the sidecar. The
rules, limits and prompts are the same as before the migration
([MIGRATION.md](../MIGRATION.md)).

## 1. Two processes

A TypeScript process runs the agent: the terminal, the agent loop, tools,
conversation history and saving. A C++ child process runs inference with one
loaded GGUF model through llama.cpp. They exchange one JSON line at a time over
stdin and stdout. Prompt text goes down; generated text and token counts come
back.

```mermaid
flowchart LR
  U(["User terminal"]) --> M
  subgraph TS["TypeScript process"]
    M["main.ts<br/>REPL, commands, approvals, conversation owner"] --> A["Agent<br/>createAgent + harness middleware<br/>budgets, guardrails, compaction"]
    A --> T["Tools<br/>read, search, edit, create, delete,<br/>exec, process, update_notes, delegate"]
    A --> CM["SidecarChatModel<br/>LangChain chat model"]
    CM --> P["SidecarProvider + qwen.ts<br/>render prompt, parse reply"]
    M --> S["ConversationStore<br/>saved history"]
    S --> W["WorkspaceHistory<br/>file snapshots"]
  end
  subgraph CPP["C++ sidecar process"]
    R["main.cpp + protocol.cpp<br/>JSONL loop, validation"] --> I["Inference in model.cpp<br/>tokenize, prefill, sample"]
    I --> L["llama.cpp on Metal<br/>Qwen2.5-Coder-7B-Instruct Q4_K_M, 16,384 tokens"]
  end
  P -- "request: prompt text + settings" --> R
  R -- "reply: text + token counts" --> P
  T --> D[("sessions/ID/workspace")]
  S --> H[("sessions/ID/history.jsonl")]
  W --> G[("snapshots.git")]
```

| TypeScript owns | C++ owns |
| --- | --- |
| Messages, tool-call IDs and tool results (`ConversationMemory`) | The loaded model, its context and the sampler |
| System prompts, tool schemas, Qwen prompt rendering and reply parsing | Tokenizing, prefill, decoding, sampling and the output limit |
| Running and checking tools; deciding when a task stops | The evaluated tokens of each sequence and prefix reuse |
| Saved history, checkpoints, file snapshots; starting and stopping the sidecar | Completion reason and token counts |

Why: the agent logic stays easy to change, and the sidecar stays a small
inference server. LangChain sits entirely on the TypeScript side: it provides
the loop, the middleware points, the approval pause and structured output, and
never talks to the sidecar directly. Its only state, the KV cache, speeds things up but is never
the record. The sidecar never sees message objects and never runs tools.

## 2. Startup and opening a conversation

```mermaid
sequenceDiagram
  participant U as User
  participant M as main.ts
  participant S as ConversationStore
  participant W as WorkspaceHistory
  participant P as SidecarProvider
  participant C as C++ sidecar
  U->>M: start, or start with --resume ID
  M->>M: check LLAMA_MODEL_PATH, open the model log
  M->>S: open (create or resume)
  S->>S: take sessions/ID/writer.lock
  alt new conversation
    S->>W: create: copy the launch folder into sessions/ID/workspace
    W-->>S: baseline tree (checkpoint 0)
    S->>S: write the header: settings, tool schemas, baseline
  else resume
    S->>S: parse history.jsonl and verify its digests
    S->>W: finish or undo an interrupted rewind, report changed files
    S->>S: cut records after the last checkpoint
  end
  S-->>M: messages, compaction, settings
  M->>M: owner(): match saved tool schemas, build the Agent
  M->>P: createClient()
  P->>C: spawn with the GGUF path
  C->>C: load the model, all layers on the GPU
  P->>C: ping
  C-->>P: ready
  M->>P: prepare the saved conversation in the background
  P->>C: prepare
  C-->>P: prompt, reused and prefilled token counts
  M-->>U: prompt showing tokens used and the limit
```

Code: `main`, `openConversation`, `owner`, `start` and `prepare` in
[ts/main.ts](../ts/main.ts); `ConversationStore.open` in
[ts/src/conversationStore.ts](../ts/src/conversationStore.ts);
`WorkspaceHistory.create` and `resume` in
[ts/src/workspaceHistory.ts](../ts/src/workspaceHistory.ts).

- New conversations (header v2) work in a private copy,
  `sessions/ID/workspace`. The copy skips `.git`, `node_modules`, `build`,
  `dist` and `.DS_Store`, plus `sessions`, `logs`, `snapshots.git` and
  `.harness` at the top. All tools are rooted in the copy.
- Saved tool schemas must match the code exactly (`selectTools`), so a saved
  prompt stays valid. Conversations saved with tools that no longer exist
  (`run_command`, `start_process`, `send_input`, before 2026-12-05) cannot be
  resumed.
- Approval is on unless the harness starts with `--no-approve` or
  `HARNESS_APPROVE=off` (the evals). See section 6.
- Preparation evaluates the saved conversation while the user types. The
  first task waits for it, and its exact token count replaces the estimate.
- One runner per conversation: `writer.lock` is created exclusively. A crash
  leaves it behind for manual removal.
- Each conversation gets its own sidecar process. Switching or rewinding stops
  it and starts a new one, which reloads the model. Programs started with
  `exec` stop too.

## 3. One user task

`Agent.run` builds one `createAgent` per task. Its LangGraph state starts as
the saved conversation (system prompt, history, the user's message, and the
grounding read if any); LangChain runs the loop (model node, tools node,
repeat); the harness's rules run as middleware. When the task ends, however it
ends, the new messages are copied from state into the conversation that
`ConversationStore` saves.

```mermaid
flowchart TD
  A["run(task): add the user message, grounding read, seed LangGraph state"] --> MN
  subgraph MN["model node"]
    B{"limits: stop pending? model calls left?"} -- no --> X["AgentLimitError: task stopped"]
    B -- yes --> C["prompt: compact if near 16K, build view + notes,<br/>size the reply limit"]
    C --> E["SidecarChatModel → SidecarProvider, see section 4"]
  end
  E --> G{"answers (afterModel)"}
  G -- "answer, finishing checks pass" --> H["end: print the answer, return"]
  G -- "answer with problems, code block, or an unusable reply" --> R["add a note to state, jump to model"]
  R --> MN
  G -- tool_request --> TN
  subgraph TN["tools node"]
    K["toolGuard: budget, JSON check, repeat rule"] --> K2["humanInTheLoopMiddleware: pause if gated<br/>(approve / edit / reject)"]
    K2 --> J["LangChain runs the tool with the task's runtime context;<br/>its result becomes a tool message in state"]
  end
  J --> MN
  H --> Z["copy the task's messages to memory; main.ts saves a checkpoint, see section 10"]
  X --> Z
```

Code: `Agent.run` in [ts/agent.ts](../ts/agent.ts): the middleware `limits`,
`prompt`, `answers` and `toolGuard`, the `humanInTheLoopMiddleware` call, and
the `createAgent` call that wires them in. The tools are wrapped in
[ts/src/tools/langchain.ts](../ts/src/tools/langchain.ts). `argumentProblem`
and `namedFile` in [ts/src/guards.ts](../ts/src/guards.ts); `finishingProblems`
in [ts/src/finishing.ts](../ts/src/finishing.ts).

| Middleware | LangChain hook | What it does |
| --- | --- | --- |
| `limits` | `wrapModelCall` | Stops on a pending limit, the model-call limit or the budget; counts the call |
| `prompt` | `wrapModelCall` | Compacts near 16K, builds the prompt (view + notes) from state, offers the tools, sizes the reply limit, retries once after a context overflow |
| `answers` | `afterModel`, which can jump to `model` or `end` | Accepts an answer after the finishing checks, or adds a note to state and asks again |
| `toolGuard` | `wrapToolCall` | Tool budget, unknown tool, JSON-object check, the repeat rule; logs and records each result |
| `humanInTheLoopMiddleware` | `wrapToolCall`, per call | Pauses gated calls for the user |

- **Order matters:** `toolGuard` comes before the approval middleware, so a
  call it refuses never reaches the user.
- **State:** the task's messages live in LangGraph state. Each message carries
  the harness's own copy of itself, so converting back is lossless and the
  prompt stays byte-identical.
- **Tools run themselves:** LangChain's tool step calls each tool with the
  task's `ToolExecutionContext` as its runtime `context`. The tool function
  checks the arguments (`argumentProblem`) and runs the harness tool.
- **Resume-safe:** the repeat rule is decided from state alone, and the tool
  budget is counted after the call returns, so a call resumed after an
  approval pause decides and counts the same.
- **Stops:** a limit hit in `toolGuard` or `answers` is recorded and the task
  stops before the next model call, so the result that caused it is saved.
- **Errors:** `createAgent` wraps errors thrown in hooks. `Agent.run` unwraps
  them, so `AgentLimitError` and `ModelProviderError` reach main.ts as before.
- **Checkpointer:** a `MemorySaver` holds the task while it runs (approval
  pauses resume from it, and the final state is read from it); it is dropped
  when the task ends. `ConversationStore` stays the record. The graph's
  recursion limit is 10,000 steps, so the harness's budget stops a task first.

- A task gets up to 45 model calls. When `delegate` is available it also gets
  80 tool calls, shared with its children.
- Tool failures do not end the task. An unknown tool, bad JSON or a thrown
  error becomes `{ok: false, error}`, and the model sees it on the next call.
  Only provider failures and limit errors leave the loop.
- Tools run one at a time, in the order the model listed them.
- When the request names a workspace file, the harness reads its first page
  as the request's first step (grounding), unless that page is over 4,000
  characters.
- Repeats: a call identical to the one just before it (same tool, same
  arguments) is refused without running, since it would return the same
  result; the refusal tells the model to use that result, make a different
  call or answer. The third refusal in a row stops the task. `process` is
  exempt, since polling a running program repeats legitimately. Until
  2026-12-12 this was a layered system (resampling repeated replies at higher
  temperature, a stuck ladder of hint, pause and stop, next-step hints, and
  separate same-failure and same-result counters); in the eval transcripts it
  fired often but rarely changed the outcome, so it was replaced by this one
  rule ([decisions](decisions.md)).
- An answer with a code block but no tool call gets one note, per request,
  that nothing ran, with an example call.
- `main.ts` prints "Task stopped" for a limit error and still saves a
  checkpoint. Any other error stops the runner.
- Before accepting a final answer, the harness checks what the request
  changed (`finishingProblems`): a change whose latest attempt failed, new
  check problems in the files it changed, and `npm test` when the project has
  a test script. The model gets one chance to fix what is found. If the next answer still has problems, `main.ts`
  prints "Conclusion: answered, but the harness checks above still report
  problems" instead of "success"; the checkpoint is saved as for a success.

## 4. One model call across the process boundary

```mermaid
sequenceDiagram
  participant A as Agent (prompt middleware)
  participant L as SidecarChatModel
  participant P as SidecarProvider
  participant Q as qwen.ts
  participant R as protocol.cpp
  participant I as Inference
  A->>L: createAgent's model request: LangChain messages, tools, settings
  L->>L: convert back to harness messages, without loss
  L->>P: generate(messages, tools, maxTokens, temperature, seed, sequence)
  P->>Q: renderQwen
  Q-->>P: prompt segments in Qwen chat format
  P->>R: one JSON line: id, method generate, prompt, max_tokens
  R->>R: check the envelope and settings
  R->>I: generate(prompt, max_tokens, temperature, seed, sequence)
  I->>I: tokenize, check capacity, reuse the cached prefix, prefill the rest
  loop until end of generation or max_tokens
    I->>I: sample one token, decode it
  end
  I-->>R: text, completion reason, token counts
  R-->>P: one JSON line with the same id
  P->>Q: parseQwen(text)
  Q-->>P: assistant message, tool calls with new call IDs
  P-->>L: ModelResponse: output, conclusion, usage
  L-->>A: AIMessage with tool_calls; the ModelResponse kept alongside
```

| Hop | What moves |
| --- | --- |
| TypeScript to C++ | `{v: 1, id, method, params: {prompt: [{text, special}], max_tokens, temperature, seed?, sequence?}}`, at most 1 MiB |
| Inside C++ | Token IDs and KV cache cells |
| C++ to TypeScript | `{text, completion_reason: eog or length, prompt_tokens, reused_tokens, prefilled_tokens, generated_tokens, evaluated_tokens}` |
| Back in the Agent | conclusion `success`, `tool_request`, `length`, or `error` with a reason when the reply cannot be parsed or is cut off inside a tool call |

Code: `SidecarChatModel._generate`, `toLangChain` and `fromLangChain` in
[ts/src/providers/chatModel.ts](../ts/src/providers/chatModel.ts);
`SidecarProvider.generate`, `send` and `fail` in
[ts/src/providers/sidecar.ts](../ts/src/providers/sidecar.ts); `renderQwen`
and `parseQwen` in [ts/src/providers/qwen.ts](../ts/src/providers/qwen.ts);
`handle_record` in [notes/c/src/protocol.cpp](c/src/protocol.cpp);
`Inference::generate` and `prefill` in [notes/c/src/model.cpp](c/src/model.cpp).

- `SidecarChatModel` extends LangChain's `BaseChatModel` and supports
  `bindTools`. Each LangChain message carries the original harness message in
  `additional_kwargs`, so converting back gives exactly what the harness saved,
  and the rendered prompt is byte-identical to before the migration (checked by
  recording sidecar traffic from the old code and replaying it).
- LangChain's retries are off (`maxRetries: 0`): a context overflow is handled
  by compaction, not by sending the same prompt again.
- Rendering, parsing and the grammar are the harness's own (`qwen.ts`), not
  LangChain's.

- Rendering puts the tool schemas in the first system block. Tool results go
  back as one user turn of `<tool_response>` blocks. Later system messages
  (summary, notes, summary instruction) become their own system blocks. The
  prompt ends with an open assistant turn.
- Only the template's own `<|im_start|>` and `<|im_end|>` markers are sent as
  special segments. C++ tokenizes message and tool text as plain text, so a
  file cannot end a turn.
- Tool-call IDs (`call_<uuid>`) are made in TypeScript while parsing. C++
  never sees IDs.
- One request at a time: the provider has one pending slot, and a reply must
  carry its ID.
- Errors: the capacity message becomes `ContextOverflowError`, and the sidecar
  stays usable. Other request errors become `SidecarRequestError`. A crash,
  closed pipe, malformed reply or 300-second timeout becomes
  `SidecarTransportError`: the provider kills the process and stays failed.
- Methods: `ping`, `prepare` (prefill only), `generate`, `release` (clear a
  sequence).

## 5. Prefix reuse in the KV cache

The sidecar keeps the token IDs it has evaluated for each sequence. A new
prompt reuses the longest matching prefix and evaluates only the rest.

```text
evaluated after call N:  [system + tools][history][notes][reply N]
prompt for call N+1:     [system + tools][history][reply N][tool results][new notes][assistant turn]
                         |-------- reused --------|------------------ prefilled -----------------|
```

- The last prompt token is always evaluated again, to get the next-token
  probabilities.
- Two sequences share all 16,384 cells: 0 for the parent and 1 for a child.
  When a request needs the other sequence's cells, that cache is dropped.
- The notes block sits at the end, so each call re-evaluates only the latest
  reply, the new tool results and the notes.
- A full prefill follows anything that changes early tokens: a compaction, or
  a new process after resume, rewind, fork or switch. Background preparation
  covers the new-process case.
- A failed prefill or generation clears that sequence's cache, including a
  capacity rejection.
- The cache lives in RAM only and is never saved.

## 6. Tool calls and their safety checks

```mermaid
flowchart TD
  A["tool call: name + JSON arguments"] --> B{"known tool and a JSON object?"}
  B -- no --> E["result: ok false + error"]
  B -- yes --> C{"arguments valid? paths resolve inside the workspace?"}
  C -- no --> E
  C -- yes --> F{"edit_file or delete_file?"}
  F -- yes --> G{"target read in an earlier model call, and the file unchanged since?"}
  G -- no --> E
  G -- yes --> H["write the file"]
  F -- no --> I["run the tool"]
  H --> R["JSON result into a tool message"]
  I --> R
  E --> R
```

Read before write:
- `read_file` records, for each real path, the file's SHA-256 and the line
  ranges read, tagged with the model call that read them.
- `edit_file` needs its target lines covered by reads from an earlier model
  call, not the same reply, and the same hash. `delete_file` needs every line
  read. Either one uses up the record.
- `create_file` never overwrites a file. It records every line it wrote as
  read, so the next reply can edit the new file, or fill an empty one,
  without reading it first.
- After `create_file` and `edit_file` the file is checked, and problems the
  change introduced are listed in the result's `problems`; the model fixes
  them itself.
- Records are cleared by compaction (reads may have left the prompt) and
  after a Writer child returns. `exec` leaves them, since the hash check
  refuses a file it changed.

| Tool | Bounds | Notes |
| --- | --- | --- |
| `read_file` | 100 lines, 4 KiB | Lines come back as `N: text`; `next_line` pages on. A missing file's error lists the nearest existing folder (20 entries, no hidden ones); a missing file under `.harness/outputs` instead names the newest saved output file there, or, when there is none, says that output is saved only after a cut-short `exec` result, whose `full_output` names it |
| `search` | 15 matches in 6 files, 5 per file, 3 lines of context, 8 KiB | Literal, case-insensitive `rg`. When limited, every matching line is saved to `.harness/outputs` with a count and a note. Suggests spellings when nothing matches. In a folder, also lists up to 10 files whose path contains the pattern (`matching_files`). A pattern with line breaks, or a literal `\n` that matches nothing, is searched by its longest line; a pattern with regex syntax that matches nothing as text is retried as a regex. A note says which |
| `edit_file` | One inclusive line range, or the line one past the end to append | Keeps the trailing newline. Appending needs the last line read; on an empty file it fills the file. An edit whose range's brackets the new text does not match, when that breaks a file that was fine, is refused as splitting a code block. An edit that changes nothing is refused (`Not applied: … already contain exactly this text`). The result shows the edited lines and 3 on each side, which count as read |
| `create_file` | New files only | Creates missing folders. Empty content creates the file with a note that none of its text is in it yet. New problems are listed in the result |
| `delete_file` | One regular file, fully read | No folders or links |
| `exec` | A command identical to one still running in the same folder is refused, naming its process id. One command string split without a shell (pipes, redirects, `&&`, `;` and `$` rejected). Allowlisted commands only (npm scripts, read-only git, tsc, rg, cat, ls and others; python3 and node scripts in the workspace), checked by `prepareCommand`: a `node` or `python3` script missing from `cwd` is refused before it runs, with "Did you mean folder/name?" when a folder holds it; shell scripts are refused with a pointer to Python or JavaScript. Optional stdin text; waits 10 s by default, 60 s at most; at most 4 running | Returns when the program ends, prints a prompt and is quiet for 1 s, or the wait runs out. A program still running keeps a `process_id` and runs across tasks until it ends or is stopped, or the conversation changes or the harness exits. stdout and stderr stay separate; over 4,000 characters per stream, the first and last 2,000 stay inline and the full text is saved to `.harness/outputs`. Git cannot see the repository around the workspace. Not a sandbox |
| `process` | `list`, `read`, `send_input` (one line, Enter added) or `stop`, each with only its own fields | `read` and `send_input` wait like `exec`. Ended programs are forgotten once read; one the user stopped stays listed as stopped until then |
| `update_notes` | 8 plan steps, 5 facts, one next step, 800 characters | Only validates; see section 9. A step over 120 characters or a fact over 160 is cut, and a call over 800 characters is shortened (longest done step first, then the longest other step or fact, none below 40 characters) instead of rejected, since a small model re-sends a rejected call unchanged |
| `delegate` | Reader or Writer | See section 7 |

Code: [ts/src/tools](../ts/src/tools), `saveOutput` in
[ts/src/tools/outputs.ts](../ts/src/tools/outputs.ts), `prepareCommand` in
[ts/src/tools/commands.ts](../ts/src/tools/commands.ts) (the allowlist and
path rules; the `run_command` tool itself is gone). `exec` and `process` start
and stop programs only through `startProgram`,
`stopProgram` and `killProgramGroup` in
[ts/src/tools/processManager.ts](../ts/src/tools/processManager.ts), which also
kills any still running when the harness exits. The user sees and uses `exec`
programs with `/ps`, `/attach`, `/detach` and `/stop` (`createExecTools` in
[ts/src/tools/exec.ts](../ts/src/tools/exec.ts)). Attach prints the last 2,000
characters and then new output, and sends typed lines to the program's input,
without taking the model's unread output.

The tools reach `createAgent` as LangChain tools (`toLangChainTools` in
[ts/src/tools/langchain.ts](../ts/src/tools/langchain.ts)), and LangChain runs
them with the task's context (budget, read records, baselines) as its runtime
`context`. LangChain checks tool inputs strictly against each schema, while
the harness checks more forgivingly and words its errors for a 7B model, so
LangChain gets an open schema and the real one rides in the tool's metadata,
where the prompt renderer reads it. The prompt bytes do not change.

### Approval

With approval on, these calls pause before they run: `edit_file`,
`create_file`, `delete_file`, `exec`, `process` with `send_input` or `stop`,
and `delegate` with a Writer. The guardrails run first, so a refused call is
never shown. main.ts prints the call and waits for one answer:

| Answer | Result |
| --- | --- |
| `a` | The call runs as the model wrote it |
| `e {json}` | The call runs with your arguments, after the same argument checks as a model call; the transcript notes the edit |
| `r [reason]` | The call does not run; the model gets `{ok: false, error: "The user rejected this call: reason"}` and continues |

One approval covers one call; a Writer's own edits inside an approved
delegation do not pause again. Code: the `humanInTheLoopMiddleware` call in
`Agent.run`, `ask` in [ts/main.ts](../ts/main.ts).

## 7. Delegation to a Reader or Writer child

```mermaid
sequenceDiagram
  participant A as Parent Agent
  participant D as delegate tool
  participant C as Child Agent
  participant P as SidecarProvider
  A->>D: delegate(profile, task, context)
  D->>D: check depth, sizes, delegations left, 2 calls kept for the parent
  D->>C: new Agent: own memory, reader or writer tools, 1,024 output tokens
  loop 6 model calls plus 2 per file the assignment names (12 at most), from the shared task budget
    C->>P: generate on sequence 1
    P-->>C: reply
    C->>C: search and read_file, plus create, edit and delete for a writer
  end
  C-->>D: final answer, a JSON report
  D->>D: parse the report (4 KiB at most), list the operations
  D->>P: release sequence 1
  D-->>A: report, operations, checks not_run
```

Code: `createSubagentTool` in [ts/src/subagents.ts](../ts/src/subagents.ts).

- The child's first message is JSON, 12 KiB at most: the assignment, the
  context, `files`, and the user's request under `background`, marked as for
  understanding only (Writers given the request as an equal field answered
  `blocked` for the parts that were not theirs). `files` holds the text of
  workspace files that the task or context names, up to 4,000 characters
  each and 6,000 in all. A task can delegate 3 times.
- The parent's note about a code block in an answer is not given to a child:
  its answer is a JSON report, which Qwen fences, and the report parser
  unwraps the fence.
- Children cannot run commands, delegate or keep notes. Their tools are
  fixed in code: a Reader gets `READ_ONLY_TOOLS` (`read_file`, `search`), a
  Writer those plus `create_file`, `edit_file` and `delete_file`. The child
  uses sequence 1, so the parent's cached prompt on sequence 0 survives.
- A child is the same `Agent` class with the same middleware, so it runs on
  `createAgent` too, with the same repeat rule.
- The report is checked with a zod schema (`REPORT`): status, a non-blank
  summary of at most 1,600 characters, at most 6 evidence items and 4
  questions of 240 characters each.
- Writer edits land in the shared workspace at once. There is no rollback.
- A bad report or a child limit becomes a `failed` report. A provider failure
  still stops the parent.
- A `blocked` report carries a note to do the assignment with the file
  tools, quoting it. A `failed` report closes delegation for the rest of the
  request: the report carries the same note, and the parent's later
  model calls are sent without `delegate`, as they are once its 3 delegations
  are spent. Changing the tool list re-evaluates the prompt once.
- The same delegation (identical profile, task and context) is refused once
  it has returned a report in this request; the refusal quotes the report
  and says to act on it with the other tools.
- Children are not saved on their own; the parent's tool message holds the
  report.

## 8. Context accounting and compaction

```mermaid
flowchart TD
  A["before each parent model call"] --> B["estimate: exact count from the last call + new JSON characters / 3"]
  B --> C{"estimate over 16,384 - min(maxTokens, 1,536) - 2,048?"}
  C -- no --> G["generate"]
  C -- yes --> D["summary request: same prompt + system SUMMARY_INSTRUCTION, 1,024 tokens at most"]
  D --> E{"summary written?"}
  E -- no --> G
  E -- yes --> F["chooseCompaction: keep the last two requests if the view fits 8,192 tokens, else the latest request and its newest steps"]
  F --> F2["clear read records, print the before and after token counts"]
  F2 --> G
  G --> H{"capacity error from the sidecar?"}
  H -- no --> J["continue the task"]
  H -- yes --> K{"first time, and a compaction succeeds?"}
  K -- yes --> G
  K -- no --> L["AgentLimitError: the conversation no longer fits"]
```

Code: `Agent.compact`, `generate`, `contextTokens` and `estimate` in
[ts/agent.ts](../ts/agent.ts); `chooseCompaction` and `compactedView` in
[ts/src/compaction.ts](../ts/src/compaction.ts); `SUMMARY_INSTRUCTION` in
[ts/src/prompts.ts](../ts/src/prompts.ts).

- With the defaults the trigger is 12,800 estimated tokens: 1,536 tokens are
  reserved for the reply, since over 1,276 eval replies the longest was 706.
  Each call's output limit is what the prompt leaves of the context, less
  512, between 1,536 and the configured 4,096. The terminal prompt still
  shows the estimate against 16,384 minus the configured output limit.
- The estimate takes the exact count of the last prompt plus reply, then adds
  newer messages at 3 JSON characters per token. Qwen measured 3.3 to 4.4, so
  this overestimates.
- Memory keeps every message. A compaction is only a view,
  `{summary, boundary, messageCount}`. It is saved in `history.jsonl` with the
  next checkpoint, so resume, rewind and fork rebuild the same view.
- The summary instruction is a system message. As a user message, Qwen took it
  for the user's request. It follows the prompt as last sent, so the cached
  prefix is reused.
- The harness, not the model, lists the earlier requests above the summary:
  the last 10, 150 characters each, with the start of each final answer. In a
  live test, a second summary had dropped earlier tasks.
- Shortening happens once, at compaction, and stays fixed up to
  `messageCount`, so the prompt prefix stays stable. A `read_file` result
  becomes a stub if the file was later edited or deleted, or if the same result
  appears later. Other tool outputs over 2,000 characters are cut, except the
  newest.
- Children never compact. A later compaction never moves the boundary back,
  and the instruction tells the model to start from the earlier summary.
- The summary's heading says that file contents shown after it are current
  unless a later change is shown, and to read a file again only when its
  contents are not shown. "Read files again before relying on earlier
  contents" sent the model back to re-run and re-read until the repeat rule
  stopped it.

## 9. The prompt each call sends

```mermaid
flowchart TB
  S["system prompt + tool schemas"] --> Y["summary block, after a compaction: earlier requests list + model summary"]
  Y --> K["kept messages, shortened up to messageCount"]
  K --> N["newer messages, unchanged"]
  N --> O["notes block, in conversations with update_notes"]
  O --> Q["open assistant turn: the model writes from here"]
```

Example notes block:

```text
Notes (shown every turn; keep the plan current with update_notes):
Workspace: /Users/you/HarnessWorkspace/sessions/<id>/workspace (a folder on the user's computer; tool paths are relative to it, and the user can open or run files there)
Today: 2026-11-04 (the user's local date)
Objective: Change alpha to beta in notes.txt, then create todo.txt with gamma.
Plan:
1. [done] Change alpha to beta in notes.txt
2. [in progress] Create todo.txt
Facts:
- notes.txt has one line
Next: Create todo.txt containing gamma
Files changed: notes.txt
Last tool error: edit_file: Read the target content with read_file before editing.
Programs from exec: p1 running: python3 todo_app.py. The user can use a running terminal program in this terminal by typing /attach and its id, such as /attach p1. Stop a program you started only to test it.
```

Code: `notesMessage` and `UPDATE_NOTES_TOOL` in
[ts/src/notes.ts](../ts/src/notes.ts); `Agent.prompt` in
[ts/agent.ts](../ts/agent.ts).

- The block is rebuilt from the saved messages on every call:
  - Workspace: the absolute tool root of the active conversation, so a fork shows
    its own folder.
  - Today: the user's local date, so "this year" is not guessed from
    training data.
  - Objective: the latest user message, 2,000 characters at most. At 250, the
    cut often fell before the deliverable at the end of the request.
  - Plan, facts and next step: the latest successful `update_notes` call.
  - Files changed: successful create, edit and delete calls, the last 8.
  - Last tool error: the latest failed tool result in the current request.
  - Programs from exec: the conversation's program table, read live. It is
    empty after resume, rewind and fork, since programs stop then.
- It is never stored, so resume, rewind and fork show the same notes without
  any new saved state.
- Only new conversations get `update_notes`; children never do.
- In one live run, notes took 9 model calls instead of 6 on a three-step task.

## 10. Saving a checkpoint

```mermaid
sequenceDiagram
  participant M as main.ts
  participant S as ConversationStore
  participant W as WorkspaceHistory
  participant G as snapshots.git
  M->>S: checkpoint(messages, compaction)
  S->>S: check the saved messages are an unchanged prefix
  S->>W: capture
  W->>G: git add --all, then write-tree, with this conversation's index
  G-->>W: tree ID
  W->>G: update-ref under refs/harness to keep the tree
  W-->>S: tree ID
  S->>S: append message records, a compaction record, a checkpoint marker
  S->>S: fsync, then rewrite conversation.md
  S-->>M: checkpoint ID
```

Code: `ConversationStore.checkpoint` and `saveCheckpoint`;
`WorkspaceHistory.capture` and `snapshot`.

- Coding conversations save after every task that ends with an answer, a
  `length` or `error` outcome, or a limit stop. Legacy (v1) conversations save
  only after success, and without files.
- The digest is a SHA-256 over the exact header, message, compaction and rewind
  lines. Each checkpoint's digest also covers its tree. Resume refuses a log
  whose digests do not match.
- If capturing files fails, the checkpoint saves messages only, and rewind and
  fork refuse it.
- Snapshots use the conversation's own index, `sessions/ID/snapshot.index`, so
  only changed files are read again. Git attributes come from the empty tree,
  so `.gitattributes` cannot change bytes. The excluded names are skipped, and
  the workspace's `.gitignore` applies too. Symlinks are kept; empty folders
  are not.
- After a crash mid-task, the edited files stay on disk but the messages since
  the last checkpoint are lost. Resume lists the files that differ.

## 11. Resume, rewind, fork and switch

```mermaid
sequenceDiagram
  participant U as User
  participant M as main.ts
  participant S as ConversationStore
  participant W as WorkspaceHistory
  U->>M: /rewind N
  M->>M: refuse unsaved messages (unless --discard-unsaved) or a checkpoint without files
  M->>M: stop the sidecar, keep the writer lock
  M->>S: rewind(N)
  S->>W: restore the tree of N
  W->>W: snapshot current files, check target objects and excluded data
  W->>S: beforeReplace callback
  S->>W: capture the current files as a recovery tree
  S->>S: write the rewind.pending.json journal
  W->>W: git read-tree --reset -u, files now match N
  S->>S: append a rewind record, delete the journal
  S-->>M: messages and compaction of N
  M->>M: start a new sidecar, prepare in the background
```

| Command | Files | History | Sidecar |
| --- | --- | --- | --- |
| `--resume ID`, `/switch NAME` | Left as they are; differences are listed | Reopened at its active checkpoint | New process, background preparation |
| `/rewind N` | Restored to N in the same workspace; current files saved first | Active checkpoint moves to N; later ones stay saved; the next save takes the next unused number | New process |
| `/fork N NAME` | New workspace from N's tree | New conversation that records its origin: #0 holds N's files, #1 N's messages, if any | New process |
| `/show N`, `/checkpoints` | Unchanged | Read only | Unchanged |
| `/delete NAME --confirm` | Its folder is removed: history, workspace, saved outputs | Its snapshot refs are removed; shared Git objects stay | Unchanged; refused for the active conversation or one with a `writer.lock` |

Code: `transition` and `rewind` in [ts/main.ts](../ts/main.ts);
`ConversationStore.rewind`, `recoverRewind` and `open` (branch mode);
`WorkspaceHistory.restore`.

- A switch or fork opens and checks the target before closing the current
  conversation, so a bad target leaves the current one running.
- Rewind crash recovery: on resume, a leftover journal means the rewind did not
  finish. If the rewind record was fully written, it stands. Otherwise the
  current files are captured, the recovery tree is restored and the log is cut
  back to before the rewind.
- In legacy (v1) conversations, `/rewind` creates a branch, since they have no
  file snapshots.

## 12. What is on disk

```text
<launch folder>/                 where main.ts starts (the repository root by default)
  logs/model-<time>-<pid>.log    sidecar stderr, provider requests and results, compaction notes
  snapshots.git/                 bare Git object store holding every conversation's file trees
  sessions/<id>/
    history.jsonl                header, message, compaction, checkpoint and rewind records
    conversation.md              readable copy, rewritten after saves; never read back
    writer.lock                  present while a runner owns the conversation
    snapshot.index               this conversation's Git index
    file-snapshots.md            readable list of captured trees and their refs
    rewind.pending.json          present only during a rewind
    workspace/                   the agent's files, in coding conversations
      .harness/outputs/          full search and command output; not in snapshots
```

```text
{"v":2,"kind":"header","conversationId":"…","baseline":"<tree>","configuration":{…}}
{"v":1,"kind":"message","index":0,"message":{"role":"system","content":"…"}}
{"v":1,"kind":"compaction","messageCount":27,"boundary":10,"summary":"…"}
{"v":1,"kind":"checkpoint","id":"<id>:3","messageCount":27,"digest":"…","tree":"<tree>"}
{"v":1,"kind":"rewind","checkpointId":"<id>:1","recoveryTree":"<tree>","operationId":"…","digest":"…"}
```

## 13. Where failures go

| Failure | Caught in | Result |
| --- | --- | --- |
| Tool error, unknown tool, bad arguments | `toolGuard`, or the tool function | `{ok: false, error}` result; the model continues |
| You reject a call (approval on) | `humanInTheLoopMiddleware`, `toolGuard` | `{ok: false, error: "The user rejected this call: …"}`; the model continues |
| Error thrown inside a middleware hook | `createAgent`, then `Agent.run` | Unwrapped to the harness's own `AgentLimitError` or `ModelProviderError` |
| Reply cannot be parsed | `SidecarProvider.generate`, `answers` | Raw text kept; the reason goes back as a tool message and the model retries in the same task, twice at most in a row, then `AgentLimitError` |
| Output reaches `max_tokens` | `Inference::generate` | Inside a tool call: sent back like a parse error. Otherwise conclusion `length`; the task ends |
| Prompt too large for the context | `prefill`, as `ContextOverflowError` | Compact and retry once, else `AgentLimitError` |
| Call, tool or delegation budget used up | `limits`, `toolGuard`, `delegate` | `AgentLimitError`: "Task stopped", checkpoint still saved |
| Sidecar crash, timeout, malformed reply or request error | `SidecarProvider` | `ModelProviderError` stops the runner |
| Child agent failure | `delegate` | A `failed` report to the parent |
| Checkpoint write fails | `main.ts` | The runner stops before the next task |
| File capture fails | `saveCheckpoint` | A messages-only checkpoint |
| Background preparation fails | `prepare` in `main.ts` | The runner stops |

## 14. Limits at a glance

| Setting | Value | Where |
| --- | --- | --- |
| Context window | 16,384 tokens, shared by 2 sequences | `notes/c/src/model.cpp`, `CONTEXT_TOKENS` |
| Output per call | 4,096 tokens, less when the prompt leaves less room (at least 1,536); children 1,024; summary 1,024 | `main.ts`, `subagents.ts`, `agent.ts` |
| Temperature | 0.2 | `main.ts` |
| Sampling seed | `HARNESS_SEED` when set, else llama.cpp picks one | `main.ts` |
| Compaction trigger, fit target | 12,800 and 8,192 estimated tokens | `agent.ts` |
| Model calls per task | 45; a child 6 plus 2 per file its assignment names, 12 at most, keeping 2 for the parent | `agent.ts`, `subagents.ts` |
| Tool calls per task | 80 with `delegate`, else unlimited; 20 per child | `agent.ts` |
| Delegations per task | 3 | `agent.ts` |
| `read_file` | 100 lines, 4 KiB | `readFile.ts` |
| `search` inline | 15 matches, 6 files, 8 KiB | `search.ts` |
| `exec` output | 2,000 characters at each end inline; full output saved to `.harness/outputs` | `exec.ts`, `outputs.ts` |
| JSONL record | 1 MiB each way | `sidecar.ts`, `main.cpp` |
| Sidecar request timeout | 300 s | `sidecar.ts` |
| Notes update | 800 characters | `notes.ts` |
| `exec` programs | 4 running; 10 s default wait, 60 s maximum; prompt return after 1 s of quiet; the first and latest 256 K characters of each stream's unread output kept; 2,000 characters shown on attach | `exec.ts` |
| LangGraph recursion limit | 10,000 steps, so the harness's budget stops a task first | `agent.ts` |
| Approval | On unless `--no-approve` or `HARNESS_APPROVE=off` | `main.ts` |

## 15. Known gaps

- The model sometimes copies `read_file`'s `N: ` prefix into edit text.
- File contents can still contain Qwen's tool and think tags, such as
  `</tool_response>`. llama.cpp matches them in plain text too, but they cannot
  end a turn.
- A capacity rejection clears that sequence's cache, so the retry evaluates
  everything again.
- Writer-child edits do not mark earlier reads stale at compaction.
- Nothing is deleted automatically. `/delete` removes one conversation's folder
  and refs; Git objects stay in `snapshots.git` until a manual cleanup.
- A plan in the notes can carry into the next request until the model replaces
  it.
- The 300-second timeout can fire when the machine is short on memory.
- The 2026-12-12 simplification (one repeat rule, no repair search, no quoted-line
  check, a plain `edit_file`) changes behavior and has not been re-measured
  with a live eval run.
- There are no unit tests. The checks are the eval bench in
  [evals/](../evals/README.md) (20 coding suites on Vitest) and the record and
  replay check in `evals/migration/`; evidence lives in
  [decisions](decisions.md).
