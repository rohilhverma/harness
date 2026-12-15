# Local coding-agent harness

A coding agent that runs entirely on a laptop. You type a coding task, and a
small local model (Qwen2.5-Coder-7B-Instruct) reads, edits, creates and runs
files in a private workspace until it can answer. 

The project has 2 layers:

1. **A TypeScript agent** (`ts/`): each task is a LangChain.js v1 agent
   (`createAgent`) whose tools LangChain runs.
2. **A C++ sidecar** (`notes/c/`) that loads the model once with llama.cpp and
   answers one JSON requests.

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

1. **You type a task.** `ts/main.ts` sends it to the agent. A line starting
   with `/` is a command instead (see [Commands](#commands)).
2. **The agent builds a prompt** from the saved conversation, the system
   prompt and its pinned notes. Near the 16K-token limit, older messages are
   replaced with a summary.
3. **The model is called.** The request goes through a LangChain chat model to
   the sidecar, which reuses the part of the prompt it already evaluated and
   samples a reply. A grammar keeps tool calls in a valid form.
4. **Guardrails check the call**: bad arguments, repeated calls, edits to
   lines the agent hasn't read, and per-task budgets.
5. **You approve risky calls** such as edits, deletes and program runs: `a`
   to approve, `e {json}` to run with edited arguments, `r reason` to reject.
6. **The tool runs** in the conversation's workspace, and its result goes back
   to step 2.
7. **The model answers.** Finishing checks run first (failed changes, new
   syntax problems, `npm test`). If one fails, the loop returns to step 2.
8. **The task is saved** as a checkpoint, and the answer is printed.

## Tools

| Tool | Does |
| --- | --- |
| `read_file`, `search` | Read files, find text |
| `create_file`, `edit_file`, `delete_file` | Change files |
| `exec`, `process` | Run allowed commands, drive background programs |
| `update_notes` | Keep the agent's plan in its pinned notes |
| `delegate` | Hand a subtask to a subagent |

## What is saved

- **The conversation**: every message and tool call, with a checkpoint after
  each task.
- **The files**: a snapshot of the workspace at each checkpoint, in a
  Git-based store, so you can rewind or fork a conversation.
- **The KV cache** stays in the sidecar's memory and is reused from turn to
  turn. It isn't saved to disk, so resuming a conversation re-evaluates it.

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

`evals/` has 20 small coding tasks. Each run is graded by deterministic
checks (tests, scripts, file contents) and, with `JUDGE=1`, by a Claude Haiku
judge for the calls code can't make. 
```sh
npm --prefix ts/src/dependencies run evals
```
