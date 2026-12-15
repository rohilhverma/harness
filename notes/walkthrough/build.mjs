#!/usr/bin/env node
// Builds notes/walkthrough/index.html: a guided walkthrough of the project, from the big picture down
// to the C++ sidecar, with every source file embedded so each section can link to exact lines.
// Run: node notes/walkthrough/build.mjs   (re-run after code changes; links are found by text, not by number)
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

const ROOT = join(dirname(new URL(import.meta.url).pathname), "..", "..");

// Files shown in the code browser, grouped. Nothing outside this list is read (no .env, no logs).
const GROUPS = [
  ["Entry point", ["harness.sh", "ts/main.ts"]],
  ["Agent loop", ["ts/agent.ts", "ts/src/errors.ts", "ts/src/interfaces.ts", "ts/src/prompts.ts"]],
  ["Guardrails and helpers", ["ts/src/guards.ts", "ts/src/finishing.ts", "ts/src/checks.ts", "ts/src/notes.ts", "ts/src/compaction.ts", "ts/src/subagents.ts"]],
  ["Saving and history", ["ts/src/conversationStore.ts", "ts/src/workspaceHistory.ts"]],
  ["Model layer", ["ts/src/providers/chatModel.ts", "ts/src/providers/sidecar.ts", "ts/src/providers/qwen.ts"]],
  ["Tools", ["ts/src/tools/readFile.ts", "ts/src/tools/search.ts", "ts/src/tools/createFile.ts", "ts/src/tools/editFile.ts",
    "ts/src/tools/deleteFile.ts", "ts/src/tools/exec.ts", "ts/src/tools/commands.ts", "ts/src/tools/langchain.ts", "ts/src/tools/processManager.ts", "ts/src/tools/outputs.ts"]],
  ["C++ sidecar", ["notes/c/src/main.cpp", "notes/c/src/protocol.cpp", "notes/c/src/model.cpp", "notes/c/src/interfaces.hpp", "notes/c/CMakeLists.txt"]],
  ["Evals", ["evals/evals.test.mjs", "evals/vitest.config.mjs", "evals/driver.mjs", "evals/build-seeds.mjs", "evals/lint.mjs", "evals/suites.txt",
    "evals/suites/02-bugfix/plan.json", "evals/suites/53-money-spec/plan.json", "evals/suites/53-money-spec/hidden/money.test.js"]],
  ["Config", ["ts/tsconfig.json", "ts/src/dependencies/package.json"]],
  ["Docs", ["README.md", "ARCHITECTURE.md", "MIGRATION.md", "notes/SYSTEM_FLOWS.md"]],
];
const files = {};
for (const [, list] of GROUPS) for (const path of list) files[path] = readFileSync(join(ROOT, path), "utf8");

// One step of a section's chain: what runs, and the first line of `file` that contains `text`.
const step = (file, text, title, detail) => ({ ...ref(file, text, title), detail });
// A link to the first line of `file` that contains `text`. Fails the build if the text is gone.
function ref(file, text, label) {
  if (!(file in files)) throw new Error(`ref: ${file} is not in the code browser list`);
  const index = files[file].split("\n").findIndex((line) => line.includes(text));
  if (index < 0) throw new Error(`ref: "${text}" not found in ${file}`);
  return { file, line: index + 1, label };
}

const SECTIONS = [
  {
    level: "Big picture", title: "What this project is",
    gist: "A coding agent that runs entirely on a laptop, and the scaffolding that makes a small model usable.",
    html: `
<p>You type a coding task, such as <em>“fix the failing test”</em>. A small open-source model,
<b>Qwen2.5-Coder-7B</b>, reads files, edits them, runs commands and checks its work until it can answer.
There is no cloud API. Nothing leaves the machine.</p>
<div class="callout"><b>The hard part is the model.</b> A 7B model with a 16K-token window is far weaker than a frontier
model: it loops, repeats the same call, breaks files and claims success without checking. Most of this codebase exists
to make a weak model behave reliably.</div>
<h3>The three layers</h3>
<div class="cards">
  <div class="card"><div class="k">TypeScript agent</div><code>ts/</code><p>The task loop (on LangChain's <code>createAgent</code>), tools, guardrails, memory and saving.</p></div>
  <div class="card"><div class="k">C++ sidecar</div><code>notes/c/</code><p>Loads the model once with llama.cpp and answers one JSON request per line.</p></div>
  <div class="card"><div class="k">Eval bench</div><code>evals/</code><p>20 real coding tasks, checked by running code, to measure whether changes help.</p></div>
</div>
<h3>Words you'll see everywhere</h3>
<table>
<tr><td><b>Token</b></td><td>A chunk of text, roughly ¾ of a word. The model reads and writes tokens.</td></tr>
<tr><td><b>Context (window)</b></td><td>How many tokens the model can see at once: 16,384 here. Everything it knows about the task must fit.</td></tr>
<tr><td><b>Prompt</b></td><td>The full text sent on each call: instructions, conversation so far, notes.</td></tr>
<tr><td><b>Tool call</b></td><td>The model asking the harness to do something: “read_file src/a.js”. The harness runs it and sends the result back.</td></tr>
<tr><td><b>Prefill</b></td><td>The model processing the prompt before it can write. The slow part on a laptop.</td></tr>
<tr><td><b>KV cache</b></td><td>The model's memory of tokens it already processed, so they needn't be processed again.</td></tr>
<tr><td><b>Sampling</b></td><td>Picking the next token from the model's probabilities. Temperature controls how random.</td></tr>
<tr><td><b>Guardrail</b></td><td>A deterministic check the harness runs around the model, rather than trusting it.</td></tr>
<tr><td><b>Harness</b></td><td>Everything around the model: the loop, tools, checks, memory. This project.</td></tr>
</table>
<div class="pitch"><b>The one-line pitch:</b> “I built the harness that makes a small local model a usable coding agent: the loop,
guardrails, memory, persistence and inference server, plus the evals that measure whether it works.”</div>`,
    flow: [
      step("harness.sh", "exec node", "Start", "harness.sh runs ts/main.ts in ~/harness-play"),
      step("ts/main.ts", "for (let next = await lines.next()", "You type a task", "main.ts reads each line you type"),
      step("ts/main.ts", "active.agent.run(task)", "main.ts hands it to the agent", "Agent.run does one task"),
      step("ts/agent.ts", "agent.invoke({ messages", "LangChain runs the loop", "createAgent: model step, tool step, repeat"),
      step("ts/agent.ts", "const prompt = createMiddleware", "Build the prompt, call the model", "conversation + notes, sized to fit 16K"),
      step("ts/src/providers/sidecar.ts", "async generate(", "Send it to the sidecar", "one JSON line over stdin"),
      step("notes/c/src/model.cpp", "int reused = 0;", "The sidecar runs the model", "reuse cached tokens, process the rest, sample"),
      step("ts/src/providers/qwen.ts", "export function parseQwen", "Parse the reply", "a final answer, or one tool call"),
      step("ts/agent.ts", "const toolGuard = createMiddleware", "Run the tool call", "checks, then LangChain runs the tool; its result goes back to the model"),
      step("ts/src/finishing.ts", "export async function finishingProblems", "On an answer: finishing checks", "failed changes, new problems, npm test"),
      step("ts/main.ts", "Saved checkpoint:", "Save and print", "messages to history.jsonl, files to snapshots.git"),
    ],
  },
  {
    level: "Big picture", title: "Two processes",
    gist: "TypeScript owns everything that matters; C++ only turns prompt text into reply text, fast.",
    html: `
<div class="arch">
  <div class="proc"><div class="ph">TypeScript process</div>
    <div class="box">CLI <small>main.ts</small></div>
    <div class="box">Agent loop <small>agent.ts on LangChain createAgent</small></div>
    <div class="box">Tools · notes · compaction · subagents</div>
    <div class="box">Saving · file snapshots</div>
  </div>
  <div class="wire"><div>prompt text →</div><div class="mono">one JSON line<br>stdin / stdout</div><div>← reply text + token counts</div></div>
  <div class="proc cpp"><div class="ph">C++ sidecar</div>
    <div class="box">Protocol <small>main.cpp, protocol.cpp</small></div>
    <div class="box">Inference <small>model.cpp</small></div>
    <div class="box">llama.cpp on the GPU</div>
  </div>
</div>
<table>
<tr><th>TypeScript owns</th><th>C++ owns</th></tr>
<tr><td>Messages, tool calls and results</td><td>The loaded model and its context</td></tr>
<tr><td>System prompts, tool schemas, Qwen prompt format, parsing replies</td><td>Tokenizing, prefill, decoding, sampling</td></tr>
<tr><td>Running and checking tools; deciding when a task stops</td><td>The KV cache and prefix reuse</td></tr>
<tr><td>Saved history, checkpoints, file snapshots</td><td>Token counts and why generation stopped</td></tr>
</table>
<h3>Why split it this way</h3>
<ul>
<li><b>Agent logic changes constantly</b> (prompts, guardrails, tools), so it lives where change is cheap.</li>
<li><b>Inference must be fast</b> and hold a 4.7&nbsp;GB model in GPU memory, so it lives in C++ next to llama.cpp.</li>
<li><b>The sidecar knows nothing about agents.</b> It never sees a message object or runs a tool. Its only state, the cache,
speeds things up but is <em>never</em> the record, so it can crash or restart without losing anything.</li>
</ul>`,
    flow: [
      step("ts/agent.ts", "messages: toLangChain(view)", "The agent sends its prompt", "the prompt middleware hands the model step the harness's own prompt"),
      step("ts/src/providers/chatModel.ts", "async _generate(", "SidecarChatModel takes the call", "the LangChain chat model over the sidecar"),
      step("ts/src/providers/sidecar.ts", "async generate(", "SidecarProvider prepares the request", "messages, tools, sampling settings"),
      step("ts/src/providers/qwen.ts", "export function renderQwen", "Render Qwen's chat format", "<|im_start|> turns, tool schemas, tool results"),
      step("ts/src/providers/sidecar.ts", "private send(", "Write one JSON line", "to the sidecar's stdin"),
      step("notes/c/src/main.cpp", "std::cin.get(ch)", "C++ reads the line", "the sidecar's read loop"),
      step("notes/c/src/protocol.cpp", "Json handle_record", "Validate and dispatch", "ping, prepare, generate or release"),
      step("notes/c/src/model.cpp", "GenerationResult Inference::generate", "Run inference", "tokenize, reuse the prefix, sample"),
      step("ts/src/providers/sidecar.ts", "reused=", "The reply comes back", "text plus reused and prefilled token counts"),
      step("ts/src/providers/sidecar.ts", "parseQwen(", "Parse the reply", "into an answer or a tool call"),
      step("ts/src/providers/chatModel.ts", "harness_response", "Back to LangChain", "as an AIMessage with tool_calls"),
    ],
  },
  {
    level: "Big picture", title: "A map of the repository",
    gist: "Where each piece lives, so the rest of the guide has somewhere to point.",
    html: `
<pre class="tree">harness.sh                start script: runs ts/main.ts in ~/harness-play
ts/
  main.ts                 the CLI: conversations, / commands, approvals, checkpoints
  agent.ts                the Agent: one task's loop, guardrails, budgets, finishing checks
  src/
    interfaces.ts         shared types (messages, tools, budgets)
    prompts.ts            system prompts
    notes.ts              the pinned notes block
    compaction.ts         summarizing old messages near the context limit
    subagents.ts          the delegate tool: Reader and Writer children
    errors.ts             the two ways a task ends early
    guards.ts             argument checks and the grounding read's file lookup
    finishing.ts          the checks before a final answer
    checks.ts             per-language syntax and name checks
    conversationStore.ts  history.jsonl: save, resume, rewind, fork
    workspaceHistory.ts   file snapshots as Git trees
    providers/            chatModel.ts, sidecar.ts, qwen.ts: the path to the model
    tools/                read, search, create, edit, delete, exec, process; langchain.ts wraps them for LangChain
    dependencies/         package.json and node_modules
notes/c/                  the C++ sidecar (src/, CMakeLists.txt)
evals/                    the eval bench: suites/, driver.mjs, evals.test.mjs
notes/*.md, *.md          design docs, decision log, migration plan</pre>
<p>Biggest files: <code>ts/src/conversationStore.ts</code> (~600 lines) and <code>ts/agent.ts</code> (~370, down from
1,181 after the 2026-12-12 simplification). Everything else is under 410 lines. All the code is in the <a href="#code">code browser</a>.</p>`,
    flow: [
      step("ts/main.ts", "async function main", "main.ts", "the CLI, where everything starts"),
      step("ts/src/interfaces.ts", "export interface RunBudget", "interfaces.ts", "the types everything else uses"),
      step("ts/agent.ts", "async run(", "agent.ts", "one task's loop on createAgent"),
      step("ts/src/guards.ts", "export function argumentProblem", "guards.ts", "argument checks and the grounding lookup"),
      step("ts/src/finishing.ts", "export async function finishingProblems", "finishing.ts", "checks before a final answer"),
      step("ts/src/providers/chatModel.ts", "class SidecarChatModel", "chatModel.ts", "the LangChain chat model"),
      step("ts/src/providers/sidecar.ts", "async generate(", "sidecar.ts", "talking to the C++ process"),
      step("ts/src/providers/qwen.ts", "export function renderQwen", "qwen.ts", "prompt format and reply parsing"),
      step("ts/src/tools/readFile.ts", "export function createReadFileTool", "tools/readFile.ts", "the simplest tool"),
      step("ts/src/tools/editFile.ts", "export function createEditFileTool", "tools/editFile.ts", "edits, with read-before-write"),
      step("ts/src/notes.ts", "export function notesMessage", "notes.ts", "the pinned notes block"),
      step("ts/src/compaction.ts", "export function chooseCompaction", "compaction.ts", "summarizing old messages"),
      step("ts/src/subagents.ts", "export function createSubagentTool", "subagents.ts", "Reader and Writer children"),
      step("ts/src/conversationStore.ts", "static async open", "conversationStore.ts", "saving, resume, rewind, fork"),
      step("ts/src/workspaceHistory.ts", "async capture(", "workspaceHistory.ts", "files as Git trees"),
      step("notes/c/src/model.cpp", "GenerationResult Inference::generate", "model.cpp", "the inference side"),
    ],
  },
  {
    level: "How it works", title: "Starting up",
    gist: "Open a conversation, copy the folder into a private workspace, start the sidecar, warm the cache while you type.",
    html: `
<ol class="flow">
<li><b>You run <code>./harness.sh</code>.</b> It starts <code>ts/main.ts</code> in <code>~/harness-play</code>.</li>
<li><b>A conversation opens.</b>
  <ul><li><b>New:</b> the folder is copied into <code>sessions/&lt;id&gt;/workspace/</code>. The agent only touches this copy.
  The starting files become <b>checkpoint 0</b>.</li>
  <li><b>Resumed</b> (<code>--resume ID</code>): <code>history.jsonl</code> is read back and its SHA-256 digests are checked.
  A corrupted log is refused.</li></ul></li>
<li><b>A lock is taken</b> (<code>writer.lock</code>) so two runners can't write the same conversation.</li>
<li><b>The sidecar starts</b> and loads the model onto the GPU once.</li>
<li><b>Background prepare:</b> the saved conversation is sent to the sidecar to be processed while you're still typing.
On resume, that hides the warm-up delay.</li>
</ol>
<div class="callout">Why a private copy? Rewind and fork need to restore files exactly, and the agent must never damage the
folder you launched from.</div>`,
    flow: [
      step("harness.sh", "exec node", "harness.sh starts main.ts", "in ~/harness-play, with the model and sidecar paths"),
      step("ts/main.ts", "const approving", "Read the flags", "--resume ID, --no-approve"),
      step("ts/main.ts", "async function openConversation", "Open a conversation", "check the saved tools still match"),
      step("ts/src/conversationStore.ts", "static async open", "ConversationStore.open", "create or resume; take writer.lock"),
      step("ts/src/workspaceHistory.ts", "static async create", "New: copy the folder", "into sessions/<id>/workspace, as checkpoint 0"),
      step("ts/src/conversationStore.ts", "parseHistory(bytes, conversationId)", "Resume: read history.jsonl", "and verify its SHA-256 digests"),
      step("ts/main.ts", "function owner", "Build the tools and the Agent", "rooted in the conversation's workspace"),
      step("ts/src/providers/sidecar.ts", "async createClient(", "Start the sidecar", "it loads the model onto the GPU once"),
      step("ts/main.ts", "function prepare(", "Warm the cache in the background", "while you type"),
      step("ts/main.ts", "Enter a task or /help", "Wait for your task", "the >> prompt"),
    ],
  },
  {
    level: "How it works", title: "One task: the loop",
    gist: "LangChain's createAgent runs model → tool → model; the harness plugs its rules in as middleware.",
    html: `
<ol class="flow">
<li><b>Build the prompt:</b> system prompt, the conversation, and the pinned notes at the very end.</li>
<li><b>Call the model.</b> The reply is a final answer or <b>exactly one</b> tool call.</li>
<li><b>Guardrails</b> check the call: arguments, repeats, edit ranges. <a href="#s-7">§7</a></li>
<li><b>Approval</b> for edits, deletes, program runs and Writer delegations: <code>a</code> approve,
<code>e {json}</code> run with edited arguments, <code>r reason</code> reject. Off in the evals.</li>
<li><b>Run the tool</b> inside the workspace. The result goes back to the model. Repeat from step 1.</li>
<li><b>Finishing checks</b> when it answers: did the work really happen? If not, back to step 1. <a href="#s-7">§7</a></li>
<li><b>Save a checkpoint</b> (messages + files) and print the answer. <a href="#s-10">§10</a></li>
</ol>
<h3>How LangChain fits</h3>
<p>The task is a standard LangChain agent. <code>createAgent</code> runs the loop on <b>LangGraph state</b>, seeded with the
saved conversation. The tools are real LangChain tools that LangChain runs, with the task's budget and read records as
its runtime <code>context</code>. The harness's rules are five named <b>middleware</b>:</p>
<table>
<tr><th>Middleware</th><th>Hook</th><th>What it does</th></tr>
<tr><td><code>limits</code></td><td><code>wrapModelCall</code></td><td>Stop on a limit, count the model call</td></tr>
<tr><td><code>prompt</code></td><td><code>wrapModelCall</code></td><td>Compact if near 16K, build the prompt (view + notes), size the reply limit</td></tr>
<tr><td><code>answers</code></td><td><code>afterModel</code></td><td>Accept the answer after finishing checks, or ask again with a note</td></tr>
<tr><td><code>toolGuard</code></td><td><code>wrapToolCall</code></td><td>Tool budget, JSON check, the repeat rule; then the call runs</td></tr>
<tr><td><code>humanInTheLoopMiddleware</code></td><td><code>wrapToolCall</code></td><td>Pause risky calls for your approval</td></tr>
</table>
<p>When the task ends, its messages are copied from LangGraph state into the conversation that
<code>ConversationStore</code> saves. LangChain's own checkpointer only holds the task while it runs.</p>
<h3>Budgets per task</h3>
<p><b>45</b> model calls · <b>80</b> tool calls · <b>3</b> delegations. A runaway task stops instead of burning time.
A subagent gets 6 calls by default, taken from the same budget.</p>`,
    flow: [
      step("ts/main.ts", "active.agent.run(task)", "main.ts calls Agent.run", "with your task"),
      step("ts/agent.ts", "modelCalls: 45", "Set the budget", "45 model calls, 80 tool calls, 3 delegations"),
      step("ts/agent.ts", "harness read for grounding", "Grounding read", "the file your task names, read before the first turn"),
      step("ts/agent.ts", "agent.invoke({ messages", "Start createAgent", "state seeded with the saved conversation; middleware: limits, prompt, answers, toolGuard, approval"),
      step("ts/agent.ts", "const limits = createMiddleware", "Before each model call: limits", "stop on a limit, count the call"),
      step("ts/agent.ts", "const prompt = createMiddleware", "Build the prompt", "compact if near 16K, then the conversation view + notes"),
      step("ts/src/providers/chatModel.ts", "async _generate(", "Call the model", "through SidecarChatModel to the C++ sidecar"),
      step("ts/agent.ts", "const answers = createMiddleware", "Look at the reply", "answer → finishing checks; bad reply → ask again; tool call → next step"),
      step("ts/agent.ts", "humanInTheLoopMiddleware({", "Approval, if needed", "edits, deletes, programs, Writers pause for you"),
      step("ts/agent.ts", "const toolGuard = createMiddleware", "Guard the tool call", "budget, JSON check, repeat rule"),
      step("ts/src/tools/langchain.ts", "await tool.execute(input, context)", "LangChain runs the tool", "with the task's context; then back to “Before each model call”"),
      step("ts/agent.ts", "finishingProblems(realpathSync", "On an answer: finishing checks", "problems go back to the model once"),
      step("ts/main.ts", "Saved checkpoint:", "main.ts saves a checkpoint", "and prints the answer"),
    ],
  },
  {
    level: "How it works", title: "Tools",
    gist: "Nine tools, scoped by role; every call runs inside the conversation's workspace.",
    html: `
<table>
<tr><th>Tool</th><th>Does</th><th>Reader</th><th>Writer</th><th>Main</th></tr>
<tr><td><code>read_file</code>, <code>search</code></td><td>Read files (paged), find text with ripgrep</td><td>✓</td><td>✓</td><td>✓</td></tr>
<tr><td><code>create_file</code>, <code>edit_file</code>, <code>delete_file</code></td><td>Change files</td><td>–</td><td>✓</td><td>✓</td></tr>
<tr><td><code>exec</code>, <code>process</code></td><td>Run allowed commands; drive background programs</td><td>–</td><td>–</td><td>✓</td></tr>
<tr><td><code>update_notes</code></td><td>Keep a plan in the pinned notes</td><td>–</td><td>–</td><td>✓</td></tr>
<tr><td><code>delegate</code></td><td>Start a Reader or Writer subagent</td><td>–</td><td>–</td><td>✓</td></tr>
</table>
<h3>Rules worth knowing</h3>
<ul>
<li><b>edit_file works by line numbers:</b> <code>path, start_line, end_line, newText</code>. The lines must have been read first,
and the file must not have changed since that read.</li>
<li><b>delete_file</b> needs the whole file read first.</li>
<li><b>exec</b> only runs a fixed list of commands: node, python3, npm, git, rg, ls, cat, head, tail, wc, tsc, pytest and a few more.</li>
<li><b>Failures don't end the task.</b> A bad call becomes <code>{ok: false, error}</code> and the model sees the error.</li>
<li><b>Per-call context</b> (<code>ToolExecutionContext</code>) carries the budget, which line ranges were read, and each file's
problems before the task started, so checks only flag <em>new</em> problems.</li>
</ul>`,
    flow: [
      step("ts/agent.ts", "const toolGuard = createMiddleware", "toolGuard checks the call", "unknown tool, bad JSON, repeat rule, budget"),
      step("ts/src/guards.ts", "export function argumentProblem", "Check the arguments", "against the tool's own JSON schema"),
      step("ts/src/tools/langchain.ts", "await tool.execute(input, context)", "LangChain runs the tool", "after approval, with the task's runtime context"),
      step("ts/src/tools/editFile.ts", "The file is outside the workspace", "edit_file: stay in the workspace", "paths resolve inside it, or the edit is refused"),
      step("ts/src/tools/editFile.ts", "Read the target lines with read_file before this edit", "Read before write", "the lines must have been read in an earlier turn"),
      step("ts/src/tools/editFile.ts", "The file changed since it was read", "Unchanged since the read", "checked by SHA-256"),
      step("ts/src/tools/editFile.ts", "const problems = newProblems", "Check the result", "new syntax or name problems, against the file's starting state"),
      step("ts/src/tools/editFile.ts", "so the edit would split", "Don't split a code block", "unmatched brackets that break the file are refused"),
      step("ts/src/tools/editFile.ts", "await writeFile(file, updated", "Write and show", "the edited lines plus 3 each side, which count as read"),
      step("ts/agent.ts", "const saved: Message = { role: \"tool\"", "Record the result", "a tool message in LangGraph state; the model sees it next call"),
    ],
  },
  {
    level: "How it works", title: "Guardrails: making a weak model reliable",
    gist: "A few deterministic checks around the model, each answering a failure seen in testing.",
    html: `
<table>
<tr><th>What a 7B model does</th><th>What the harness does</th></tr>
<tr><td>Repeats the same call with the same arguments</td><td><b>Refuses the repeat</b> without running it; the third refusal in a row stops the task</td></tr>
<tr><td>Sends a bad argument</td><td><b>Argument checks</b> against the tool's own schema, with a message precise enough to fix in one try</td></tr>
<tr><td>Edits lines it never read, or that changed since</td><td><b>Read before write:</b> <code>edit_file</code> refuses until the lines are read</td></tr>
<tr><td>Edits a range that splits a code block</td><td>Refuses the edit before touching the file</td></tr>
<tr><td>Breaks a file's syntax</td><td>Lists the new <code>problems</code> in the edit's result</td></tr>
<tr><td>Ignores the file you named</td><td><b>Grounding:</b> the harness reads it as the first step</td></tr>
<tr><td>Writes code in its answer instead of calling a tool</td><td>One note that nothing ran, with an example call</td></tr>
<tr><td>Says “done” when it isn't</td><td><b>Finishing checks</b> before the answer is accepted (below)</td></tr>
</table>
<h3>Finishing checks</h3>
<ul>
<li>Its latest change to each file didn't fail</li>
<li>Changed files have no <em>new</em> syntax or undeclared-name problems</li>
<li><code>npm test</code> passes, if it changed files and the project has a test script</li>
</ul>
<p>If anything fails, the problems go back to the model for one more try.</p>
<h3>What was removed, and why</h3>
<p>Until 2026-12-12 the repeat handling was layered: resampling a repeated reply at higher temperature, a “stuck ladder”
(hint, pause the tool, stop) and tailored next-step hints. There was also a repair search that worked out the fixing edit
for a broken file, a side model call to find lines a file must contain, and automatic moving of misaimed edits. Counting
them in 29 eval transcripts showed resampling fired 189 times and the ladder 25, yet 14 runs still ended stopped on loops,
and the repair search fired twice. So they were cut, taking <code>agent.ts</code> from 1,181 to about 410 lines.</p>
<div class="callout"><b>The philosophy:</b> don't trust the model's judgment of its own work, but keep the checks few and
simple enough to explain. A rule earns its place by changing outcomes, not by firing.</div>`,
    flow: [
      step("ts/src/guards.ts", "export function namedFile", "Grounding", "find the file the task names, read it first"),
      step("ts/agent.ts", "const limits = createMiddleware", "Call limits", "45 model calls; a child keeps 2 for its parent"),
      step("ts/agent.ts", "answer has a code block", "Code in the answer", "one note that nothing ran, with an example call"),
      step("ts/agent.ts", "Tool-call budget exhausted; this tool", "Tool budget", "80 calls per task, 20 per child"),
      step("ts/agent.ts", "The repeat rule:", "The repeat rule", "an identical call is refused; the 3rd in a row stops the task"),
      step("ts/src/guards.ts", "export function argumentProblem", "Argument checks", "types, limits and unknown names, from the schema"),
      step("ts/src/tools/editFile.ts", "Read the target lines with read_file before this edit", "Read before write", "inside edit_file and delete_file"),
      step("ts/src/tools/editFile.ts", "const problems = newProblems", "New problems reported", "checks.ts runs per-language checks"),
      step("ts/src/finishing.ts", "export async function finishingProblems", "Finishing checks", "before the answer is accepted"),
      step("ts/src/finishing.ts", "function testProblems", "npm test", "when the task changed files and there's a test script"),
    ],
  },
  {
    level: "How it works", title: "Memory on a 16K budget",
    gist: "Pinned notes keep the model on track; compaction summarizes old messages without deleting them.",
    html: `
<h3>Pinned notes</h3>
<p>A block placed at the <b>end</b> of every prompt:</p>
<pre class="sample">Notes (shown every turn; keep the plan current with update_notes):
Workspace: …/sessions/&lt;id&gt;/workspace
Today: 2026-12-12
Objective: Change alpha to beta in notes.txt, then create todo.txt with gamma.
Plan:
1. [done] Change alpha to beta in notes.txt
2. [in progress] Create todo.txt
Files changed: notes.txt
Last tool error: edit_file: Read the target content with read_file before editing.</pre>
<ul>
<li>Rebuilt from saved messages on every call and never stored, so resume and rewind show the same notes for free.</li>
<li>At the end on purpose: everything before it stays identical between calls, which keeps the cache useful. <a href="#s-12">§12</a></li>
</ul>
<h3>Compaction</h3>
<ul>
<li>When the prompt nears the limit (about <b>12,800</b> estimated tokens), the model writes a summary, and older messages are
shown as that summary.</li>
<li><b>Nothing is deleted.</b> Memory keeps every message; a compaction is only a <em>view</em>
<code>{summary, boundary, messageCount}</code>, saved with the next checkpoint.</li>
<li>The harness, not the model, lists earlier requests above the summary: a model-written summary once dropped earlier tasks.</li>
</ul>`,
    flow: [
      step("ts/agent.ts", "private prompt(messages", "Every call builds the prompt", "the conversation view, then the notes block"),
      step("ts/src/compaction.ts", "export function compactedView", "The view", "full history, or a summary plus the kept messages"),
      step("ts/src/notes.ts", "export function notesMessage", "The notes block", "rebuilt from history every call, never stored"),
      step("ts/src/notes.ts", "\"Objective: \"", "What it holds", "objective, plan, files changed, last error, programs"),
      step("ts/src/notes.ts", "async execute(args)", "The model updates its plan", "update_notes only validates; the call is the record"),
      step("ts/agent.ts", "this.contextTokens(messages) > CONTEXT_TOKENS", "Near the limit?", "about 12,800 estimated tokens"),
      step("ts/agent.ts", "SUMMARY_INSTRUCTION }", "Ask for a summary", "same prompt plus one instruction, so the cache is reused"),
      step("ts/src/compaction.ts", "export function chooseCompaction", "Choose what to keep", "the last two requests if they fit"),
      step("ts/agent.ts", "context.readRanges.clear()", "Forget the reads", "edits need a fresh read after compaction"),
    ],
  },
  {
    level: "How it works", title: "Subagents: Reader and Writer",
    gist: "A child agent with a fresh, small context does part of the work and returns a short JSON report.",
    html: `
<div class="cards">
  <div class="card"><div class="k">Reader</div><p>Read and search only. Explores and reports back what it found.</p></div>
  <div class="card"><div class="k">Writer</div><p>Also creates, edits and deletes. Builds something from a spec.</p></div>
</div>
<ul>
<li><b>Why:</b> context. The child does its reading in its own conversation; the parent gets only the report
(status, summary, evidence), so its 16K window doesn't fill up.</li>
<li>The report is validated with a <b>zod</b> schema. A bad report becomes a <code>failed</code> report.</li>
<li>Children run one at a time on the same loaded model, using cache slot 1 so the parent's cache in slot 0 survives.</li>
<li>Children can't run commands, delegate or keep notes. They share the parent's budget.</li>
<li>Writer edits land in the shared workspace immediately: there's no rollback inside a task.</li>
</ul>`,
    flow: [
      step("ts/src/subagents.ts", "export function createSubagentTool", "The delegate tool", "the main agent calls it like any tool"),
      step("ts/src/subagents.ts", "context.budget.delegations <= 0", "Check the budget", "3 delegations per task; 2 model calls kept for the parent"),
      step("ts/src/subagents.ts", "background: { userRequest", "Write the child's brief", "the assignment, files it names, the request as background"),
      step("ts/src/subagents.ts", "const allowed = profile", "Pick its tools", "Reader: read and search; Writer: also create, edit, delete"),
      step("ts/src/subagents.ts", "child.run(brief", "Run the child", "the same Agent class, on cache slot 1"),
      step("ts/src/subagents.ts", "REPORT.safeParse", "Check the report", "a zod schema; a bad report becomes failed"),
      step("ts/src/subagents.ts", "release?.(CHILD_SEQUENCE)", "Free cache slot 1", "the parent's slot 0 was never touched"),
    ],
  },
  {
    level: "How it works", title: "Saving, rewind and fork",
    gist: "History in an append-only, checksummed log; files as Git trees. Save the history, not the cache.",
    html: `
<table>
<tr><th>What</th><th>Where</th></tr>
<tr><td>Messages, tool calls, summaries, settings</td><td><code>sessions/&lt;id&gt;/history.jsonl</code> (append-only)</td></tr>
<tr><td>Workspace files at each checkpoint</td><td><code>snapshots.git</code>, a bare Git object store shared by all conversations</td></tr>
<tr><td>Full search and command output</td><td><code>.harness/outputs/</code> in the workspace</td></tr>
<tr><td>KV cache</td><td>RAM only, gone when the sidecar exits</td></tr>
</table>
<pre class="sample">{"v":2,"kind":"header","conversationId":"…","baseline":"&lt;tree&gt;","configuration":{…}}
{"v":1,"kind":"message","index":0,"message":{"role":"system","content":"…"}}
{"v":1,"kind":"compaction","messageCount":27,"boundary":10,"summary":"…"}
{"v":1,"kind":"checkpoint","id":"&lt;id&gt;:3","messageCount":27,"digest":"…","tree":"&lt;tree&gt;"}</pre>
<ul>
<li><b>Checkpoint</b> after every task: append messages, capture files as a Git tree, write a digest that covers both.</li>
<li><b><code>/rewind N</code></b> restores messages <em>and</em> files to checkpoint N. Crash-safe: a journal is written first, and an
interrupted rewind is finished or undone on next start.</li>
<li><b><code>/fork N name</code></b>: a new conversation from checkpoint N with its own copy of the files.</li>
</ul>
<div class="callout"><b>Design choice:</b> the cache is gigabytes and tied to one process. History is small, checksummed and can rebuild
everything. Rebuilding costs time on resume, which the background prepare hides.</div>`,
    flow: [
      step("ts/main.ts", "Saved checkpoint:", "After each task", "main.ts asks the store for a checkpoint"),
      step("ts/src/conversationStore.ts", "Saved conversation prefix changed", "Check the history only grew", "saved messages must be an unchanged prefix"),
      step("ts/src/conversationStore.ts", "tree = await this.fileHistory.capture", "Capture the files", "the workspace as a Git tree"),
      step("ts/src/workspaceHistory.ts", "async capture(", "WorkspaceHistory.capture", "git add, write-tree, keep it under refs/harness"),
      step("ts/src/conversationStore.ts", "await this.log.writeFile(newRecords", "Append and fsync", "messages, then a checkpoint marker with a digest"),
      step("ts/main.ts", "async function rewind", "/rewind N", "stop the sidecar, keep the lock"),
      step("ts/src/conversationStore.ts", "rewind.pending.json", "Write a journal first", "so a crash mid-rewind can be recovered"),
      step("ts/src/workspaceHistory.ts", "async restore(", "Restore the files", "git read-tree to checkpoint N"),
      step("ts/src/conversationStore.ts", "private static async recoverRewind", "On resume: finish or undo", "an interrupted rewind"),
    ],
  },
  {
    level: "Low level", title: "The model layer (TypeScript)",
    gist: "Three layers turn LangChain messages into Qwen prompt text, and the reply back into a tool call.",
    html: `
<ol class="flow">
<li><b><code>SidecarChatModel</code></b>: makes the harness look like a standard LangChain chat model, so <code>createAgent</code> can
drive it. Messages convert both ways without loss.</li>
<li><b><code>renderQwen</code></b>: writes Qwen's exact chat format. Tool schemas go in the first system block, tool results
come back as <code>&lt;tool_response&gt;</code> blocks, and the prompt ends with an open assistant turn.</li>
<li><b><code>SidecarProvider</code></b>: sends one JSON request and logs <b>reused vs. prefilled</b> tokens for every call.</li>
<li><b><code>parseQwen</code></b>: reads the reply. The model may write a call three ways (<code>&lt;tool_call&gt;</code> tags, a json code
block, or a bare call line); all three are accepted, because a 7B model isn't consistent.</li>
</ol>
<pre class="sample">&lt;|im_start|&gt;system
You are a coding agent…  [tool schemas]&lt;|im_end|&gt;
&lt;|im_start|&gt;user
Fix the failing test.&lt;|im_end|&gt;
&lt;|im_start|&gt;assistant
&lt;tool_call&gt;{"name": "read_file", "arguments": {"path": "src/isbn.js"}}&lt;/tool_call&gt;&lt;|im_end|&gt;
&lt;|im_start|&gt;user
&lt;tool_response&gt;…file contents…&lt;/tool_response&gt;&lt;|im_end|&gt;
&lt;|im_start|&gt;assistant</pre>
<ul>
<li><b>Grammar:</b> <code>qwenGrammar</code> builds a GBNF grammar from the tool schemas, plus the text patterns that switch it on.
The sidecar enforces it once a call starts.</li>
<li><b>Safety:</b> only the template's own markers are sent as special tokens. File contents are plain text, so a file
containing <code>&lt;|im_end|&gt;</code> can't end a turn.</li>
<li><b>Wire format:</b> <code>{v, id, method, params: {prompt, max_tokens, temperature, seed, sequence}}</code>.
Methods: <code>ping</code>, <code>prepare</code>, <code>generate</code>, <code>release</code>.</li>
</ul>`,
    flow: [
      step("ts/agent.ts", "messages: toLangChain(view)", "The agent's prompt", "harness messages, converted for LangChain"),
      step("ts/src/providers/chatModel.ts", "export function toLangChain(", "Lossless conversion", "each LangChain message carries the original harness message"),
      step("ts/src/providers/chatModel.ts", "async _generate(", "SidecarChatModel._generate", "converts back and calls the provider"),
      step("ts/src/providers/qwen.ts", "export function renderQwen", "Render the Qwen prompt", "tool schemas first; only template markers are special tokens"),
      step("ts/src/providers/qwen.ts", "export function qwenGrammar", "Build the grammar", "plus the patterns that switch it on"),
      step("ts/src/providers/sidecar.ts", "private send(", "Send one JSON line", "one request at a time"),
      step("ts/src/providers/sidecar.ts", "reused=", "Log the cache reuse", "reused vs. prefilled tokens, every call"),
      step("ts/src/providers/qwen.ts", "export function parseQwen", "Parse the reply", "<tool_call> tags, json blocks or bare call lines"),
      step("ts/src/providers/chatModel.ts", "harness_response", "Return an AIMessage", "with tool_calls, for createAgent"),
    ],
  },
  {
    level: "Low level", title: "The C++ sidecar",
    gist: "Tokenize, reuse the longest matching prefix from the cache, process the rest, sample with a lazy grammar.",
    html: `
<ol class="flow">
<li><b>Read one JSON line</b> (<code>main.cpp</code>), validate it (<code>protocol.cpp</code>).</li>
<li><b>Tokenize</b> the prompt.</li>
<li><b>Prefix reuse:</b> compare with the tokens processed last time on this sequence; keep the longest match, drop the rest
of the cache, process only the new part.</li>
<li><b>Sample</b> one token at a time until end-of-generation or <code>max_tokens</code>.</li>
<li><b>Reply</b> with text, why it stopped, and token counts (prompt, reused, prefilled, generated).</li>
</ol>
<h3>Why the notes go last</h3>
<pre class="sample">last call:  [system+tools][history][notes][reply]
this call:  [system+tools][history][reply][tool result][new notes]
            |--------- reused --------|-------- processed ---------|</pre>
<p>In the live eval run, <b>about 93%</b> of prompt tokens were reused, not reprocessed.</p>
<h3>Details interviewers like</h3>
<ul>
<li><b>Two sequences share 16,384 cells:</b> 0 for the main agent, 1 for a subagent, so a child doesn't wipe the parent's cache.</li>
<li><b>The last prompt token is always re-evaluated</b> to get fresh next-token probabilities (<code>reused = min(reused, n_prompt - 1)</code>).</li>
<li><b>Lazy grammar:</b> the grammar only switches on when the output matches a trigger such as <code>&lt;tool_call&gt;</code>.
The model writes freely until it commits to a call, then can't produce broken JSON.</li>
<li><b>Fast grammar sampling:</b> checking the grammar against the whole vocabulary each step dropped speed from about 13 to 4
tokens/s. So a token is sampled first and only then checked; a rejected token is resampled from the allowed ones. Same
distribution, much faster.</li>
</ul>`,
    flow: [
      step("notes/c/src/main.cpp", "llama_model_load_from_file", "Load the model once", "all layers on the GPU"),
      step("notes/c/src/main.cpp", "std::cin.get(ch)", "Read one JSON line", "up to 1 MiB"),
      step("notes/c/src/protocol.cpp", "Json handle_record", "Validate and dispatch", "ping, prepare, generate, release"),
      step("notes/c/src/model.cpp", "GenerationResult Inference::generate", "Inference::generate", "one request"),
      step("notes/c/src/model.cpp", "llama_tokenize(", "Tokenize", "template markers as special tokens, text as plain text"),
      step("notes/c/src/model.cpp", "int reused = 0;", "Find the reusable prefix", "compare with the tokens already in this sequence's cache"),
      step("notes/c/src/model.cpp", "llama_memory_seq_rm(memory", "Drop the rest of the cache", "keep only the matching prefix"),
      step("notes/c/src/model.cpp", "llama_decode(", "Process the new tokens", "in batches"),
      step("notes/c/src/model.cpp", "grammar.triggers", "Lazy grammar", "switches on when a tool call starts"),
      step("notes/c/src/model.cpp", "The grammar is a separate sampler", "Sample, then check", "fast: about 13 tokens/s instead of 4"),
      step("notes/c/src/model.cpp", "result.reused_tokens", "Reply with counts", "prompt, reused, prefilled, generated"),
    ],
  },
  {
    level: "Low level", title: "Evals and the LangChain migration",
    gist: "20 real tasks checked by running code; replay testing proved the migration changed nothing.",
    html: `
<h3>The eval bench</h3>
<ul>
<li><b>20 coding tasks:</b> fix bugs (JS, Python, a long file, a crashing script), build things (a CLI, a log analyzer,
<code>money.js</code> from a spec), refactor, explain a failing test, add a server endpoint, use subagents.</li>
<li>Each runs the <b>real CLI</b> on a fresh copy of a small project, approvals off.</li>
<li>Results are checked by <b>running code</b>: test suites, scripts, a live server, and <b>hidden tests</b> kept in a
<code>hidden/</code> folder the agent never sees. Guard checks make sure tests and unrelated files are byte-identical.</li>
<li><b>Held-out suites</b> are measured but never used to motivate a fix, so improvements aren't overfit.</li>
<li>Runs on <b>Vitest</b>: one test per suite and seed. Current result: <b>8 of 20</b> pass.</li>
</ul>
<h3>The migration to LangChain</h3>
<ul>
<li><b>Stage 1:</b> the hand-written loop moved onto <code>createAgent</code>, guardrails became middleware, approvals use
LangChain's human-in-the-loop middleware, subagent reports use zod. The loop's code was copied as it was, with LangChain
running around it.</li>
<li><b>Stage 2 (2026-12-12):</b> LangChain took over the loop's internals. Task state lives in LangGraph, the tools are
real LangChain tools run by LangChain with the task's runtime context, and the rules are five named middleware. The
workarounds from stage 1 (a tool-call queue, a fake "ask again" message, re-running calls by hand) are gone. Kept custom:
the sidecar and <code>SidecarChatModel</code>, Qwen rendering and parsing, <code>ConversationStore</code> and compaction.</li>
<li><b>One deliberate workaround:</b> LangChain checks tool inputs strictly against each schema, while the harness checks
more forgivingly and words its errors for a 7B model. So LangChain gets an open schema, and the real one rides in the
tool's metadata for the prompt.</li>
<li><b>How it was proven:</b> a proxy in front of the sidecar recorded every request and reply from the old code. The new
code was replayed against those recordings: <b>15 of 18 runs sent byte-identical requests</b>, so behavior and cache reuse
are unchanged. The other 3 depend on program timing and differ on the old code too. Stage 2 matched the same recordings
exactly as far as the code before it did.</li>
<li><b>MCP was considered and dropped:</b> each tool call needs context only the harness has (which lines were read), and
nothing outside needed these tools. It would have added a process and complexity for no benefit.</li>
</ul>`,
    flow: [
      step("evals/evals.test.mjs", "suites.txt", "Vitest reads the suite list", "20 suites, one test per suite and seed"),
      step("evals/evals.test.mjs", "new Suite(", "Run one suite", "through the driver"),
      step("evals/driver.mjs", "cpSync(this.seedDir", "Copy the seed project", "a fresh folder every run"),
      step("evals/driver.mjs", "spawn(NODE", "Start the real CLI", "with approvals off and a fixed seed"),
      step("evals/driver.mjs", "const task = step.type", "Type the task", "and wait for the conclusion"),
      step("evals/driver.mjs", "async runVerify", "Run the checks", "files, tests, transcript"),
      step("evals/driver.mjs", "case \"command\"", "Hidden tests", "commands that use the suite's hidden/ folder"),
      step("evals/driver.mjs", "verdict.json", "Write the verdict", "and the transcript"),
      step("evals/evals.test.mjs", "expect(problems)", "Pass or fail", "every step ran and every check passed"),
    ],
  },
  {
    level: "Interview prep", title: "Numbers, questions and weak spots",
    gist: "What to memorize, what you'll likely be asked, and what to own before it's asked.",
    html: `
<h3>Numbers</h3>
<table>
<tr><td>Model</td><td>Qwen2.5-Coder-7B-Instruct, Q4_K_M (4-bit, about 4.7 GB)</td></tr>
<tr><td>Context</td><td>16,384 tokens; compaction at about 12,800</td></tr>
<tr><td>Budget per task</td><td>45 model calls, 80 tool calls, 3 delegations</td></tr>
<tr><td>Cache reuse</td><td>about 93% of prompt tokens</td></tr>
<tr><td>Evals</td><td>20 coding tasks, 8 pass (measured before the simplification)</td></tr>
<tr><td>Code size</td><td>TypeScript 5,777 → about 4,750 lines; <code>agent.ts</code> 1,181 → about 370</td></tr>
<tr><td>Migration check</td><td>15 of 18 recorded runs byte-identical</td></tr>
</table>
<h3>Likely questions</h3>
<details open><summary>Why build your own harness instead of using an existing agent?</summary>
<p>Existing agents assume a strong cloud model. A 7B model needs different scaffolding: stricter guardrails, a small context
used deliberately, deterministic checks instead of trusting the model, and prompts laid out so the cache reuses them.</p></details>
<details><summary>What was the hardest problem?</summary>
<p>Loops: the model repeating the same call. I first built layered handling (next-step hints, resampling at higher
temperature, a ladder of hint, pause, stop). Then I measured it: in 29 eval transcripts resampling fired 189 times, yet 14
runs still ended stopped on loops. So I replaced it with one rule (refuse an identical repeat, stop after three) and cut
<code>agent.ts</code> from 1,181 to about 410 lines. The lesson: measure whether a guardrail changes outcomes, not whether
it fires.</p></details>
<details><summary>How do you keep it fast on a laptop?</summary>
<p>Prefix reuse in the KV cache. Notes are placed last so the rest of the prompt is identical between calls; resume warms
the cache in the background; subagents use a separate cache slot.</p></details>
<details><summary>How do you know a change didn't make it worse?</summary>
<p>Two levels: replay testing, which is exact, needs no GPU and proves identical behavior; and live evals checked by running
code, with hidden tests and held-out suites.</p></details>
<details><summary>Why save history and not the cache?</summary>
<p>The cache is gigabytes and tied to one process. History is small, checksummed, and rebuilds everything, including
rewinding files through Git trees.</p></details>
<details><summary>Why LangChain, and why not MCP?</summary>
<p>LangChain gives a standard agent loop and middleware points, a standard approval mechanism and structured output, so
the harness's own code is only the parts specific to a small model. MCP standardizes tools for other clients, but these
tools need per-call state the harness keeps, and no other client needed them.</p></details>
<details><summary>What would you do next?</summary>
<p>Re-run the 20-task eval on the simplified code to confirm the cut guardrails weren't carrying weight, then go after
looping, which causes most failures, with something structural rather than more rules: for example, a planner step that
names the next file to change.</p></details>
<h3>Weak spots to own</h3>
<ul>
<li>The pass rate is modest (8 of 20), mostly the small model looping. The old code fails the same way.</li>
<li>The 2026-12-12 simplification changes behavior and hasn't been re-measured with a live eval run.</li>
<li>Writer subagents edit the shared workspace with no rollback inside a task.</li>
<li>The before/after eval comparison for the migration isn't finished; replay is the strong evidence so far.</li>
</ul>`,
    flow: [],
  },
];

const data = {
  root: ROOT,
  sections: SECTIONS.map((s, i) => ({ ...s, n: i + 1 })),
  groups: GROUPS,
  files,
};
const json = JSON.stringify(data).replace(/</g, "\\u003c");

const page = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Harness walkthrough</title>
<style>
:root { --bg:#fbfaf8; --panel:#fff; --ink:#1d1d1f; --muted:#6b6b70; --line:#e6e4df; --accent:#3b5bdb; --accent-soft:#edf1ff;
  --code-bg:#fafafa; --hl:#fff4c2; --comment:#7c8a6e; --cpp:#f3eefc; }
@media (prefers-color-scheme: dark) { :root { --bg:#151517; --panel:#1d1d20; --ink:#ececf0; --muted:#9a9aa3; --line:#2e2e33;
  --accent:#8ea2ff; --accent-soft:#232a45; --code-bg:#18181b; --hl:#3d3618; --comment:#8fa37a; --cpp:#2a2438; } }
* { box-sizing:border-box; }
body { margin:0; font:15px/1.6 -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; color:var(--ink); background:var(--bg); }
a { color:var(--accent); text-decoration:none; } a:hover { text-decoration:underline; }
code, pre, .mono { font-family: ui-monospace, "SF Mono", Menlo, monospace; font-size:13px; }
code { background:var(--accent-soft); padding:1px 5px; border-radius:4px; }
.layout { display:grid; grid-template-columns: 270px minmax(0, 1fr); min-height:100vh; }
nav { border-right:1px solid var(--line); background:var(--panel); padding:20px 14px; position:sticky; top:0; height:100vh; overflow:auto; }
nav h1 { font-size:15px; margin:0 0 4px; } nav .sub { color:var(--muted); font-size:12px; margin-bottom:16px; }
nav .lvl { font-size:11px; text-transform:uppercase; letter-spacing:.06em; color:var(--muted); margin:14px 6px 4px; }
nav a.item { display:flex; gap:10px; padding:6px 8px; border-radius:7px; color:var(--ink); font-size:14px; }
nav a.item:hover { background:var(--accent-soft); text-decoration:none; }
nav a.item.on { background:var(--accent); color:#fff; }
nav a.item .num { width:20px; text-align:right; color:inherit; opacity:.7; font-variant-numeric:tabular-nums; }
main { padding:32px 48px 80px; max-width:980px; min-width:0; }
.crumb { color:var(--muted); font-size:13px; }
h2 { font-size:28px; margin:4px 0 6px; } h3 { margin:26px 0 8px; font-size:17px; }
.gist { font-size:17px; color:var(--muted); margin:0 0 22px; }
table { border-collapse:collapse; width:100%; margin:10px 0; background:var(--panel); border:1px solid var(--line); border-radius:8px; overflow:hidden; }
td, th { padding:8px 12px; border-bottom:1px solid var(--line); text-align:left; vertical-align:top; } th { font-size:13px; color:var(--muted); font-weight:600; }
tr:last-child td { border-bottom:none; }
.callout { background:var(--accent-soft); border-left:3px solid var(--accent); padding:12px 16px; border-radius:6px; margin:16px 0; }
.pitch { border:1px dashed var(--accent); padding:14px 16px; border-radius:8px; margin-top:22px; }
.cards { display:grid; grid-template-columns:repeat(auto-fit, minmax(220px,1fr)); gap:12px; margin:10px 0; }
.card { background:var(--panel); border:1px solid var(--line); border-radius:10px; padding:14px; } .card p { margin:6px 0 0; }
.card .k { font-weight:600; }
ol.flow { counter-reset:f; list-style:none; padding:0; }
ol.flow > li { counter-increment:f; position:relative; padding:10px 14px 10px 50px; background:var(--panel); border:1px solid var(--line); border-radius:8px; margin-bottom:8px; }
ol.flow > li::before { content:counter(f); position:absolute; left:14px; top:10px; width:24px; height:24px; border-radius:50%; background:var(--accent); color:#fff; font-size:13px; display:grid; place-items:center; }
ol.flow > li ul { margin:6px 0 0; }
pre.sample, pre.tree { background:var(--code-bg); border:1px solid var(--line); border-radius:8px; padding:12px 14px; overflow:auto; line-height:1.5; }
.arch { display:grid; grid-template-columns:1fr 170px 1fr; gap:12px; align-items:center; margin:8px 0 18px; }
.proc { background:var(--panel); border:1px solid var(--line); border-radius:10px; padding:12px; } .proc.cpp { background:var(--cpp); }
.proc .ph { font-weight:600; margin-bottom:8px; } .box { border:1px solid var(--line); background:var(--bg); border-radius:6px; padding:6px 10px; margin:6px 0; font-size:14px; }
.box small { display:block; color:var(--muted); font-size:12px; }
.wire { text-align:center; font-size:12px; color:var(--muted); display:grid; gap:6px; } .wire .mono { color:var(--ink); }
details { background:var(--panel); border:1px solid var(--line); border-radius:8px; padding:10px 14px; margin:8px 0; }
summary { cursor:pointer; font-weight:600; } details p { margin:8px 0 2px; }
.chain-h { font-weight:600; font-size:17px; margin:30px 0 10px; padding-top:18px; border-top:1px solid var(--line); } .chain-h small { font-weight:400; color:var(--muted); margin-left:8px; }
ol.chain { list-style:none; padding:0; margin:0 0 18px; }
ol.chain li + li::before { content:"↓"; display:block; text-align:center; color:var(--accent); font-size:16px; line-height:1; margin:3px 0; }
ol.chain .row { display:flex; gap:6px; align-items:stretch; } ol.chain .row a.node { flex:1; }
a.peek { display:grid; place-items:center; padding:0 12px; border:1px solid var(--line); border-radius:10px; background:var(--panel); font-size:12px; color:var(--muted); }
a.peek:hover { border-color:var(--accent); color:var(--accent); text-decoration:none; }
.codehead a.open { font-size:13px; font-weight:600; }
a.node { display:grid; grid-template-columns:28px 1fr auto; gap:12px; align-items:center; padding:9px 12px; border:1px solid var(--line);
  border-radius:10px; background:var(--panel); color:var(--ink); }
a.node:hover { border-color:var(--accent); text-decoration:none; box-shadow:0 1px 4px rgba(0,0,0,.06); }
a.node .k { width:26px; height:26px; border-radius:50%; background:var(--accent); color:#fff; display:grid; place-items:center; font-size:13px; }
a.node .t b { display:block; } a.node .t small { color:var(--muted); font-size:13px; }
a.node .where { font-family:ui-monospace, Menlo, monospace; font-size:12px; color:var(--accent); white-space:nowrap; }
details.more { margin-top:8px; } details.more > summary { font-weight:600; }
.stepper { display:grid; grid-template-columns:auto 1fr auto; gap:12px; align-items:center; background:var(--accent-soft); border:1px solid var(--line);
  border-radius:10px; padding:10px 14px; margin-bottom:10px; }
.stepper small { display:block; color:var(--muted); font-size:12px; } .stepper a { white-space:nowrap; font-weight:600; }
.refs { margin-top:30px; border-top:1px solid var(--line); padding-top:16px; }
.refs h3 { margin-top:0; }
.ref { display:flex; justify-content:space-between; gap:12px; padding:8px 12px; border:1px solid var(--line); background:var(--panel); border-radius:8px; margin:6px 0; color:var(--ink); }
.ref:hover { border-color:var(--accent); text-decoration:none; } .ref .where { font-family:ui-monospace, Menlo, monospace; font-size:12px; color:var(--accent); white-space:nowrap; }
.pager { display:flex; justify-content:space-between; margin-top:34px; gap:12px; }
.pager a { flex:1; border:1px solid var(--line); background:var(--panel); border-radius:10px; padding:12px 16px; }
.pager a.next { text-align:right; } .pager small { display:block; color:var(--muted); }
/* code browser */
.codewrap { display:grid; grid-template-columns:250px minmax(0, 1fr); gap:16px; }
.filelist { font-size:13px; position:sticky; top:16px; max-height:calc(100vh - 40px); overflow:auto; }
.filelist .g { color:var(--muted); font-size:11px; text-transform:uppercase; letter-spacing:.05em; margin:12px 0 4px; }
.filelist a { display:flex; justify-content:space-between; padding:3px 8px; border-radius:5px; color:var(--ink); }
.filelist a.on { background:var(--accent); color:#fff; } .filelist a span { opacity:.6; font-size:11px; }
.codehead { display:flex; align-items:center; gap:10px; margin-bottom:10px; flex-wrap:wrap; }
.codehead .path { font-family:ui-monospace, Menlo, monospace; font-weight:600; }
.codehead input { margin-left:auto; padding:6px 10px; border:1px solid var(--line); border-radius:6px; background:var(--panel); color:var(--ink); width:220px; }
.code { background:var(--code-bg); border:1px solid var(--line); border-radius:8px; overflow:auto; max-height:calc(100vh - 140px); }
.code table { border:none; border-radius:0; background:none; margin:0; width:auto; min-width:100%; }
.code td { border:none; padding:0 12px; font-family:ui-monospace, Menlo, monospace; font-size:12.5px; line-height:1.55; white-space:pre; }
.code td.n { color:var(--muted); text-align:right; user-select:none; padding-right:10px; border-right:1px solid var(--line); position:sticky; left:0; background:var(--code-bg); }
.code td.n a { color:inherit; }
.code tr.hl td { background:var(--hl); } .code tr.hl td.n { background:var(--hl); }
.code tr.match td:last-child { outline:1px solid var(--accent); }
.code .c { color:var(--comment); }
.back { font-size:13px; }
@media (max-width: 1150px) { .layout { grid-template-columns:220px minmax(0, 1fr); } main { padding:24px 24px 60px; }
  .codewrap { grid-template-columns:minmax(0, 1fr); } .filelist { position:static; max-height:170px; columns:2; column-gap:16px; }
  .filelist .g { break-after:avoid; } .code { max-height:calc(100vh - 290px); } .arch { grid-template-columns:1fr; } .wire { grid-auto-flow:column; } }
nav .toggle { display:none; }
@media (max-width: 700px) { a.node { grid-template-columns:28px 1fr; } a.node .where { grid-column:2; } .stepper { grid-template-columns:1fr 1fr; }
  .stepper > div { grid-column:1 / -1; grid-row:1; }
  .layout { grid-template-columns:minmax(0, 1fr); } nav { position:sticky; top:0; z-index:5; height:auto; max-height:100vh; padding:8px 12px; }
  nav .toggle { display:block; width:100%; text-align:left; font:inherit; font-weight:600; padding:8px 10px; border:1px solid var(--line); border-radius:8px; background:var(--bg); color:var(--ink); }
  nav .navlist { display:none; padding-top:6px; } nav.open .navlist { display:block; } main { padding:16px; }
  .filelist { columns:1; } }
</style>
</head>
<body>
<div class="layout">
<nav id="nav"></nav>
<main id="main"></main>
</div>
<script id="data" type="application/json">${json}</script>
<script>
const D = JSON.parse(document.getElementById("data").textContent);
const $ = (s) => document.querySelector(s);
const esc = (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
let lastSection = 1;
// A link that opens a repo file at a line in VS Code (works from a normal browser, which asks once).
const editor = (file, line) => "vscode://file" + encodeURI(D.root + "/" + file) + ":" + line;

function renderNav(active) {
  const current = active === "code" ? "Code browser" : (D.sections.find((s) => "s" + s.n === active) || {}).title;
  let html = '<button class="toggle" onclick="this.parentNode.classList.toggle(\\'open\\')">☰ Sections · ' + (current || "") + '</button>' +
    '<div class="navlist"><h1>Harness walkthrough</h1><div class="sub">Big picture first, C++ last. Every link opens the exact lines.</div>';
  let level = "";
  for (const s of D.sections) {
    if (s.level !== level) { level = s.level; html += '<div class="lvl">' + level + '</div>'; }
    html += '<a class="item' + (active === "s" + s.n ? " on" : "") + '" href="#s-' + s.n + '"><span class="num">' + s.n + '</span><span>' + s.title + '</span></a>';
  }
  html += '<div class="lvl">Source</div><a class="item' + (active === "code" ? " on" : "") + '" href="#code"><span class="num">{ }</span><span>Code browser</span></a></div>';
  $("#nav").innerHTML = html;
}

function renderSection(n) {
  const s = D.sections[n - 1]; if (!s) return renderSection(1);
  lastSection = n;
  const prev = D.sections[n - 2], next = D.sections[n];
  let html = '<div class="crumb">' + s.level + ' · ' + n + ' of ' + D.sections.length + '</div><h2>' + s.title + '</h2><p class="gist">' + s.gist + '</p>';
  html += s.html;
  if (s.flow.length) {
    html += '<div class="chain-h">' + (n === 3 ? 'Read it in this order' : 'What runs, in order') + ' <small>click a step to open it in VS Code · peek shows it here</small></div><ol class="chain">';
    s.flow.forEach((st, i) => {
      html += '<li><div class="row"><a class="node" href="' + editor(st.file, st.line) + '" title="Open in VS Code"><span class="k">' + (i + 1) +
        '</span><span class="t"><b>' + esc(st.label) + '</b><small>' + esc(st.detail) + '</small></span><span class="where">' +
        st.file.split("/").pop() + ':' + st.line + '</span></a><a class="peek" href="#step-' + n + '-' + (i + 1) + '" title="Show the code on this page">peek</a></div></li>';
    });
    html += '</ol>';
  }
  html += '<div class="pager">' + (prev ? '<a href="#s-' + prev.n + '"><small>← ' + prev.n + '</small>' + prev.title + '</a>' : '<span></span>') +
    (next ? '<a class="next" href="#s-' + next.n + '"><small>' + (next.level !== s.level ? 'Go deeper: ' + next.level : 'Next') + ' →</small>' + next.n + '. ' + next.title + '</a>' : '<a class="next" href="#code"><small>Then →</small>Browse all the code</a>') + '</div>';
  $("#main").innerHTML = html; renderNav("s" + n); window.scrollTo(0, 0);
}

function highlight(line) {
  const t = line.trimStart();
  if (t.startsWith("//") || t.startsWith("#") || t.startsWith("/*") || t.startsWith("* ") || t === "*" || t.startsWith("*/")) return '<span class="c">' + esc(line) + '</span>';
  const i = line.indexOf(" // ");
  if (i > 0 && !/["'\`]/.test(line.slice(i))) return esc(line.slice(0, i)) + '<span class="c">' + esc(line.slice(i)) + '</span>';
  return esc(line);
}

function renderCode(file, line, at) {
  if (!file || !(file in D.files)) file = "ts/agent.ts";
  const lines = D.files[file].split("\\n");
  let list = '';
  for (const [g, paths] of D.groups) {
    list += '<div class="g">' + g + '</div>';
    for (const p of paths) list += '<a class="' + (p === file ? "on" : "") + '" href="#code:' + p + '"><b>' + p.split("/").pop() + '</b><span>' + D.files[p].split("\\n").length + '</span></a>';
  }
  let rows = '';
  const from = line ? line : 0, to = line ? line + 11 : 0;
  lines.forEach((text, i) => {
    const n = i + 1;
    rows += '<tr id="L' + n + '"' + (n >= from && n <= to && line ? ' class="hl"' : '') + '><td class="n"><a href="#code:' + file + ':' + n + '">' + n + '</a></td><td>' + (highlight(text) || " ") + '</td></tr>';
  });
  let stepper = '';
  if (at) {
    const flow = D.sections[at.n - 1].flow, st = flow[at.k - 1];
    const go = (k, label) => k >= 1 && k <= flow.length ? '<a href="#step-' + at.n + '-' + k + '">' + label + '</a>' : '<span></span>';
    stepper = '<div class="stepper">' + go(at.k - 1, '← Step ' + (at.k - 1)) + '<div><small>Section ' + at.n + ' · step ' + at.k +
      ' of ' + flow.length + '</small><b>' + esc(st.label) + '</b> ' + esc(st.detail) + '</div>' +
      (at.k < flow.length ? go(at.k + 1, 'Step ' + (at.k + 1) + ' →') : '<a href="#s-' + at.n + '">Done: back to section ' + at.n + '</a>') + '</div>';
  }
  $("#main").innerHTML = '<div class="codewrap"><div class="filelist">' + list + '</div><div>' + stepper +
    '<div class="codehead"><a class="back" href="#s-' + lastSection + '">← Back to section ' + lastSection + '</a><span class="path">' + file + '</span>' +
    '<span class="crumb">' + lines.length + ' lines</span><a class="open" href="' + editor(file, line || 1) + '">Open in VS Code</a><input id="find" placeholder="Find in file (Enter for next)"></div>' +
    '<div class="code" id="code"><table>' + rows + '</table></div></div></div>';
  renderNav("code");
  const target = line && document.getElementById("L" + Math.max(1, line - 4));
  if (target) target.scrollIntoView({ block: "start" }); else $("#code").scrollTop = 0;
  window.scrollTo(0, 0);
  let hits = [], pos = -1;
  $("#find").addEventListener("keydown", (e) => {
    if (e.key !== "Enter") return;
    const q = e.target.value.toLowerCase();
    document.querySelectorAll("tr.match").forEach((r) => r.classList.remove("match"));
    hits = q ? lines.map((t, i) => (t.toLowerCase().includes(q) ? i + 1 : 0)).filter(Boolean) : [];
    if (!hits.length) return;
    pos = (pos + 1) % hits.length;
    hits.forEach((n) => document.getElementById("L" + n).classList.add("match"));
    document.getElementById("L" + hits[pos]).scrollIntoView({ block: "center" });
  });
}

// Links are handled here rather than by the browser, so they also work where the page has no real URL
// (an embedded preview). In a normal browser the address bar still updates and Back works.
function route(hash) {
  const h = decodeURIComponent((hash ?? location.hash).replace(/^#/, ""));
  const stepHit = h.match(/^step-(\\d+)-(\\d+)$/);
  if (stepHit) {
    const n = Number(stepHit[1]), k = Number(stepHit[2]), st = D.sections[n - 1]?.flow[k - 1];
    if (st) { lastSection = n; return renderCode(st.file, st.line, { n, k }); }
  }
  if (h.startsWith("code")) {
    const [, file, line] = h.match(/^code:?([^:]*):?(\\d*)$/) || [];
    renderCode(file, line ? Number(line) : 0);
  } else renderSection(Number((h.match(/^s-(\\d+)$/) || [])[1]) || 1);
}
document.addEventListener("click", (e) => {
  const a = e.target.closest('a[href^="#"]');
  if (!a) return;
  e.preventDefault();
  const hash = a.getAttribute("href");
  try { history.pushState(null, "", hash); } catch {}
  $("#nav").classList.remove("open");
  route(hash);
});
window.addEventListener("popstate", () => route());
route();
</script>
</body>
</html>
`;
const out = join(ROOT, "notes", "walkthrough", "index.html");
writeFileSync(out, page);
console.log(`Wrote ${out}: ${SECTIONS.length} sections, ${Object.keys(files).length} files, ${SECTIONS.reduce((n, s) => n + s.flow.length, 0)} steps linked to code`);
