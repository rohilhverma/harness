# Local coding-agent harness

A coding agent that runs entirely on a laptop. You type a coding task, and a
small local model (Qwen2.5-Coder-7B-Instruct) reads, edits, creates and runs
files in a private workspace until it can answer. Nothing leaves the machine.

The project has three layers:

1. **A TypeScript agent** (`ts/`): each task is a LangChain.js v1 agent
   (`createAgent`) whose tools LangChain runs, with the harness's guardrails
   as named middleware.
2. **A C++ sidecar** (`notes/c/`) that loads the model once with llama.cpp and
   answers one JSON request per line over stdin and stdout.
3. **An eval bench** (`evals/`) of 20 coding tasks, run with Vitest, that
   measures how often the agent gets real work right.

## Quick start

You need:

- Node 22 or newer
- CMake 3.24 or newer
- `python3`
- ripgrep (`brew install ripgrep`)
- the model file at
  `~/models/qwen2.5-coder-7b/Qwen2.5-Coder-7B-Instruct-Q4_K_M.gguf`

Build the sidecar once. The first configure downloads the pinned llama.cpp:

```sh
cmake -S notes/c -B notes/c/build-release -DCMAKE_BUILD_TYPE=Release
cmake --build notes/c/build-release --target harness-sidecar --parallel
```

Install the TypeScript dependencies once, then start:

```sh
npm --prefix ts/src/dependencies install
./harness.sh                          # new conversation, in ~/harness-play
./harness.sh --resume <conversation-id>
./harness.sh --no-approve             # skip approval prompts (same as HARNESS_APPROVE=off)
```

`harness.sh` works in `~/harness-play` and starts the sidecar itself. To
change the defaults, set `HARNESS_FOLDER`, `SIDECAR_EXECUTABLE` or
`LLAMA_MODEL_PATH`.

Type a task at the `>>` prompt, or `c` to exit. `/help` lists the commands.

## How one task runs, end to end

```mermaid
flowchart LR
  U[You, at the CLI<br/>ts/main.ts] --> A[Agent loop<br/>createAgent + harness middleware<br/>ts/agent.ts]
  A --> T[Tools<br/>ts/src/tools]
  T --> A
  A --> M[SidecarChatModel<br/>ts/src/providers/chatModel.ts]
  M --> P[SidecarProvider + Qwen renderer<br/>ts/src/providers]
  P -->|JSON request, stdin| S[C++ sidecar<br/>notes/c/src]
  S -->|JSON reply, stdout| P
  S --- L[llama.cpp]
  U --> H[Conversation store + snapshots<br/>history.jsonl, snapshots.git]
```

1. **You type a task.** `ts/main.ts` sends it to the agent. If it starts with
   `/`, main.ts handles it as a command instead (see [Commands](#commands)).
2. **The agent builds a prompt** (`ts/agent.ts`). It takes the saved
   conversation and the system prompt (`ts/src/prompts.ts`), and adds the
   pinned notes at the end (`ts/src/notes.ts`). If the prompt is close to the
   16K-token context, it first replaces older messages with a model-written
   summary (`ts/src/compaction.ts`). The full history stays on disk.
3. **The model is called.** `SidecarChatModel`, a LangChain chat model, hands
   the messages to `SidecarProvider`:
   - `qwen.ts` renders them into Qwen's chat format.
   - `sidecar.ts` sends the text to the sidecar as one JSON line.
   - The sidecar reuses the part of the prompt it already evaluated (the
     "prefix"), evaluates only the new tokens, and samples a reply. Once a
     tool call starts, a grammar forces it into valid form.
   - The provider parses the reply into either a final answer or one tool
     call. It accepts `<tool_call>` tags, json code blocks and bare call lines.
4. **Guardrails check the call** (the `toolGuard` middleware in `agent.ts`,
   with helpers in `ts/src/guards.ts`):
   - unknown or malformed arguments are refused with an explanation
   - the same call made twice in a row is refused without running; the third
     refusal in a row stops the task
   - an edit needs the target lines read first, and an edit whose line range
     would split a code block is refused (`edit_file`)
   - budget limits per task: 45 model calls, 80 tool calls and 3 delegations
     (a subagent gets 6 calls by default)
   - after a create or edit, the file is checked and new syntax problems are
     listed in the result (`ts/src/checks.ts`)
5. **You approve risky calls.** Edits, creates, deletes, program runs, input
   to running programs and Writer delegations wait for your answer: `a` to
   approve, `e {json}` to run with edited arguments, `r reason` to reject.
   This uses LangChain's `humanInTheLoopMiddleware`.
6. **The tool runs** in the conversation's workspace (`ts/src/tools/`), and
   its result goes back to step 2.
7. **The model answers.** Before accepting the answer, the agent runs
   finishing checks (`ts/src/finishing.ts`):
   - its latest change to a file didn't fail
   - files it changed have no new syntax or undeclared-name problems
   - `npm test` passes, when it changed files and the project has a
     `package.json` test script

   If a check fails, the problems go back to the model and the loop returns to
   step 2.
8. **The task is saved.** main.ts saves a checkpoint: the messages go to
   `history.jsonl`, and the workspace files go to the snapshot store. Then
   it prints the answer.

## The pieces

### TypeScript (`ts/`)

| File | What it does |
| --- | --- |
| `main.ts` | CLI: opens or resumes a conversation, handles `/` commands and approval answers, saves a checkpoint after each task |
| `agent.ts` | The `Agent` class: one task as a `createAgent` agent, with the middleware `limits`, `prompt`, `answers`, `toolGuard` and approval |
| `src/interfaces.ts` | Shared types: messages, tools, `RunBudget`, the per-call tool context |
| `src/prompts.ts` | System prompts for the main agent and the subagents |
| `src/notes.ts` | Pinned notes: objective, changed files, last error, and the model's own plan (`update_notes`) |
| `src/compaction.ts` | Context accounting and summarizing older messages near the 16K limit |
| `src/subagents.ts` | The `delegate` tool: runs a Reader or Writer child and validates its JSON report with zod |
| `src/errors.ts` | The two ways a task ends early: `AgentLimitError`, `ModelProviderError` |
| `src/guards.ts` | Argument checks against each tool's schema, and finding the file a request names (grounding) |
| `src/finishing.ts` | The checks before a final answer: failed changes, new problems, `npm test` |
| `src/checks.ts` | Static checks on JS, TS, HTML, CSS and Python files the agent changed |
| `src/conversationStore.ts` | `history.jsonl`: appends messages and checkpoints; resume, rewind, fork, delete |
| `src/workspaceHistory.ts` | Captures and restores workspace files as Git trees in `snapshots.git` |
| `src/providers/chatModel.ts` | `SidecarChatModel`: the LangChain chat model over the provider |
| `src/providers/sidecar.ts` | `SidecarProvider`: starts the sidecar, sends requests and logs reused and prefilled tokens |
| `src/providers/qwen.ts` | Renders Qwen prompts and parses tool calls from replies |
| `src/tools/*.ts` | `read_file`, `create_file`, `edit_file`, `delete_file`, `search` (ripgrep), `exec` and `process` (background programs); `commands.ts` holds exec's allowed commands; `langchain.ts` wraps the tools as LangChain tools |

### The tools the model can call

| Tool | Does | Reader | Writer | Main agent |
| --- | --- | --- | --- | --- |
| `read_file`, `search` | Read files, find text | yes | yes | yes |
| `create_file`, `edit_file`, `delete_file` | Change files | no | yes | yes |
| `exec`, `process` | Run commands, drive background programs | no | no | yes |
| `update_notes` | Keep its plan in the pinned notes | no | no | yes |
| `delegate` | Start a Reader or Writer subagent | no | no | yes |

`exec` only runs an allowed list of commands, such as `node`, `python3`, `npm`,
`git`, `rg`, `ls` and `cat`. Subagents run one at a time on the same loaded
model, and return a short JSON report instead of their whole conversation.

### C++ sidecar (`notes/c/`)

| File | What it does |
| --- | --- |
| `src/main.cpp` | Reads one JSON request per line and writes one reply |
| `src/protocol.cpp` | Validates requests and builds replies |
| `src/model.cpp` | Tokenizes, reuses the cached prefix, evaluates the rest and samples, with the grammar once a tool call starts |
| `src/interfaces.hpp` | Shared types |
| `CMakeLists.txt` | Build, including the pinned llama.cpp revision |

It keeps two cache slots: one for the main agent and one for a subagent.
`SIDECAR_GUIDE.md` and `SIDECAR_COMMANDS.md` describe the protocol.

## What is saved

The harness saves history, not the model's cache. That uses less memory, but
resuming has to re-evaluate the conversation.

| What | Where |
| --- | --- |
| Messages, tool calls and results, summaries, settings | `sessions/<id>/history.jsonl` |
| The conversation's files | `sessions/<id>/workspace/` |
| Workspace versions for each checkpoint | `snapshots.git`, a bare Git store shared by all conversations |
| Full search and command output | `.harness/outputs/` in the workspace |
| Evaluated tokens (KV cache) | RAM only, gone when the sidecar exits |

Resume, rewind and fork restore the messages and files, then re-evaluate the
history in the background while you read or type.

## Commands

| Command | Does |
| --- | --- |
| `/checkpoints`, `/show N` | List checkpoints, show one |
| `/rewind N` | Go back to checkpoint N: messages and files |
| `/fork N NAME` | Start a new conversation from checkpoint N, with its own files |
| `/conversations`, `/switch NAME`, `/delete NAME` | Manage saved conversations |
| `/ps`, `/attach ID`, `/detach`, `/stop ID` | See, watch, type into or stop programs the agent started |
| `c` | Exit |

## Evals

The bench has 20 coding tasks: fixing bugs, building small programs,
refactoring, understanding code, running programs and using subagents. Each one
starts the real CLI on a fresh copy of a small project, gives it the task, and
checks the result. Wherever possible the checks run code: tests, scripts, a
server, or hidden tests the agent never sees.

```sh
npm --prefix ts/src/dependencies run evals                     # all 20, about 2 h
npm --prefix ts/src/dependencies run evals -- -t 02-bugfix     # one suite
```

Keep the lid open during a run: if the Mac sleeps, the remaining tests time
out. See [evals/README.md](evals/README.md) for the layout, the check types
and the held-out suites.

## Where things stand (2026-12-12)

- **The agent passed 8 of the 20 eval tasks** (one seed) before the
  simplification below. It fails mostly by calling the same tool again and
  again until a guardrail stops it. That's the 7B model's limit; the old code
  fails the same way.
- **The code was simplified on 2026-12-12**, from 5,777 to about 4,700 lines.
  The layered repeat handling (resampling, a stuck ladder, next-step hints),
  the automatic repair search, the quoted-line check and `edit_file`'s
  automatic range moving were removed; they fired often but rarely changed
  the outcome. `agent.ts` went from 1,181 to about 410 lines. This changes
  behavior, and it has not been re-measured with a live eval run.
- **The LangChain migration works.** Given the same model replies, the new
  code sends byte-identical requests in 15 of 18 recorded runs, and prefix
  reuse is about 93% of prompt tokens. The full before/after comparison on
  the 20 tasks is unfinished. See [MIGRATION.md](MIGRATION.md).
- **Conversations saved before 2026-12-05** with the old `run_command` or
  process-session tools, or in the old shared-workspace format, can no longer
  be resumed.

## Reading the code

A good order to read it in:

1. `ts/main.ts`: the CLI, and where everything starts.
2. `ts/src/interfaces.ts`: the types everything else uses.
3. `ts/agent.ts`, `run()`: the agent and its middleware. Then
   `ts/src/tools/langchain.ts`, `ts/src/guards.ts` and `ts/src/finishing.ts`.
4. `ts/src/providers/chatModel.ts`, `sidecar.ts`, then `qwen.ts`: how a
   model call gets to the sidecar and back.
5. `ts/src/tools/`: start with `readFile.ts` and `editFile.ts`.
6. `ts/src/notes.ts`, `compaction.ts` and `subagents.ts`.
7. `ts/src/conversationStore.ts` and `workspaceHistory.ts`: saving, resume
   and rewind.
8. `notes/c/src/model.cpp`: the inference side.
9. `evals/README.md`, then one suite in `evals/build-seeds.mjs`.

Other documents:

| Document | For |
| --- | --- |
| [ARCHITECTURE.md](ARCHITECTURE.md) | One line per component, with diagrams |
| [notes/SYSTEM_FLOWS.md](notes/SYSTEM_FLOWS.md) | Step-by-step flows, exact limits and failure handling |
| [MIGRATION.md](MIGRATION.md) | The move to LangChain: what changed and how it was checked |
| [notes/decisions.md](notes/decisions.md) | Dated log of decisions and findings |
| [notes/STATUS.md](notes/STATUS.md) | Running status notes |
| [notes/c/SIDECAR_GUIDE.md](notes/c/SIDECAR_GUIDE.md) | The sidecar protocol and build |
