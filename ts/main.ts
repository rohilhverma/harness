import { appendFileSync, existsSync, mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { createInterface } from "node:readline";
import { Agent, AgentLimitError } from "./agent.js";
import { SYSTEM_PROMPT } from "./src/prompts.js";
import { CONTEXT_TOKENS, SidecarProvider } from "./src/providers/sidecar.js";
import { ConversationMemory } from "./src/interfaces.js";
import type { ApprovalDecision, ToolDefinition } from "./src/interfaces.js";
import { createSubagentTool, SUBAGENT_TOOL } from "./src/subagents.js";
import { UPDATE_NOTES_TOOL } from "./src/notes.js";
import { ConversationStore, diskUsage } from "./src/conversationStore.js";
import { createReadFileTool } from "./src/tools/readFile.js";
import { createSearchTool } from "./src/tools/search.js";
import { createEditFileTool } from "./src/tools/editFile.js";
import { createCreateFileTool } from "./src/tools/createFile.js";
import { createDeleteFileTool } from "./src/tools/deleteFile.js";
import { createExecTools } from "./src/tools/exec.js";

async function main() {
  // Calls that change files, run programs or start a Writer wait for the user's approval, unless --no-approve or
  // HARNESS_APPROVE=off (the evals) turns that off.
  const approving = !process.argv.includes("--no-approve") && process.env.HARNESS_APPROVE !== "off";
  const args = process.argv.slice(2).filter((arg) => arg !== "--no-approve");
  if (args.length !== 0 && (args.length !== 2 || args[0] !== "--resume")) {
    throw new Error("Usage: runner [--resume <conversation-id>] [--no-approve]");
  }
  const modelPath = process.env.LLAMA_MODEL_PATH;
  if (!modelPath) throw new Error("Set LLAMA_MODEL_PATH");
  const workspace = process.cwd();
  const diagnosticsPath = resolve(process.env.HARNESS_MODEL_LOG ?? resolve(workspace, "logs",
    "model-" + new Date().toISOString().replace(/[:.]/g, "-") + "-" + process.pid + ".log"));
  mkdirSync(dirname(diagnosticsPath), { recursive: true });
  appendFileSync(diagnosticsPath, "");
  let diagnosticsFailed = false;
  function diagnostics(text: string) {
    if (!diagnosticsFailed) {
      try { appendFileSync(diagnosticsPath, text); return; }
      catch (error) {
        diagnosticsFailed = true;
        console.error("Model log failed; diagnostics will appear here:", error);
      }
    }
    process.stderr.write(text);
  }
  console.log("Model diagnostics:", diagnosticsPath);
  const tools = [createReadFileTool(workspace), createSearchTool(workspace, true),
    createEditFileTool(workspace), ...createExecTools(workspace).tools,
    createCreateFileTool(workspace), createDeleteFileTool(workspace)];
  const configuration = {
    // HARNESS_SEED fixes the sampling seed, so an eval run can be repeated; unset, llama.cpp picks one.
    workspace, modelPath, generation: { temperature: 0.2, maxTokens: 4096,
      ...(process.env.HARNESS_SEED ? { seed: Number(process.env.HARNESS_SEED) } : {}) },
    tools: [...[...tools, UPDATE_NOTES_TOOL].map(({ name, description, parameters }) => ({ name, description, parameters })), SUBAGENT_TOOL],
  };
  type Opened = Awaited<ReturnType<typeof ConversationStore.open>>;

  function selectTools<T extends Pick<ToolDefinition, "name" | "description" | "parameters">>(
    available: T[], descriptors: typeof configuration.tools,
  ): T[] {
    return descriptors.map((descriptor) => {
      const tool = available.find((candidate) => JSON.stringify({ name: candidate.name,
        description: candidate.description, parameters: candidate.parameters }) === JSON.stringify(descriptor));
      if (!tool) throw new Error("Saved tool is unavailable or changed: " + descriptor.name);
      return tool;
    });
  }

  async function openConversation(selection: Parameters<typeof ConversationStore.open>[0]) {
    const selected = selection.mode === "create" ? configuration : {
      ...configuration,
      tools: (await ConversationStore.inspect(workspace, selection.conversationId)).header.configuration.tools,
    };
    selectTools([...tools, UPDATE_NOTES_TOOL, SUBAGENT_TOOL], selected.tools);
    return ConversationStore.open(selection, selected);
  }

  function owner(opened: Opened) {
    const toolRoot = opened.store.workingDirectory;
    const provider = new SidecarProvider(opened.configuration.modelPath, undefined, undefined, diagnostics);
    const programs = createExecTools(toolRoot);
    const available = [createReadFileTool(toolRoot), createSearchTool(toolRoot, true), createEditFileTool(toolRoot),
      ...programs.tools, createCreateFileTool(toolRoot), createDeleteFileTool(toolRoot), UPDATE_NOTES_TOOL];
    // The saved tools must match today's exactly, so the saved prompt stays valid. Children get the same file
    // tools (never update_notes).
    const base = selectTools(available, opened.configuration.tools.filter((tool) => tool.name !== SUBAGENT_TOOL.name));
    const ownerTools = selectTools([...base,
      createSubagentTool(provider, opened.configuration.generation, base, toolRoot)], opened.configuration.tools);
    const memory = new ConversationMemory();
    for (const message of opened.messages) memory.add(message);
    diagnostics("\n[conversation] " + opened.store.conversationId + "\n");
    const agent = new Agent({ identity: { name: "main agent",
      systemPrompt: opened.messages[0]?.content ?? SYSTEM_PROMPT },
      model: opened.configuration.generation, tools: ownerTools, memory, compaction: opened.compaction,
      workspace: toolRoot, programs: programs.list, approve: approving ? ask : undefined }, provider, diagnostics);
    return { ...opened, memory, provider, agent, tools: ownerTools, programs, stopping: false, closed: false,
      preparationFailure: undefined as unknown, preparation: undefined as Promise<void> | undefined };
  }
  type Owner = ReturnType<typeof owner>;

  async function close(current: Owner) {
    if (current.closed) return;
    current.stopping = true;
    current.closed = true;
    current.programs.stopAll(); // exec programs end with their conversation.
    try { await current.provider.shutdown(); } finally { await current.store.close(); }
  }

  async function start(opened: Opened) {
    const current = owner(opened);
    try {
      if (opened.messages.length && opened.messages[0]?.role !== "system") {
        throw new Error("Saved conversation is missing its initial system message.");
      }
      await current.provider.createClient();
      return current;
    } catch (error) { await close(current); throw error; }
  }

  let active = await start(await openConversation(
    args.length ? { mode: "resume", conversationId: args[1]! } : { mode: "create" }));
  let input: ReturnType<typeof createInterface> | undefined;
  let lines: AsyncIterator<string> | undefined; // The terminal's lines, read by the task loop and by ask.
  // Asks the user about one call: a approves it, e and a JSON object runs it with those arguments, r and an
  // optional reason rejects it.
  async function ask(request: { name: string; args: Record<string, unknown> }): Promise<ApprovalDecision> {
    console.log("Approval needed:", request.name, JSON.stringify(request.args));
    for (;;) {
      console.log("a = approve, e {json} = run with these arguments instead, r [reason] = reject");
      const next = await lines?.next();
      if (!next || next.done) return { type: "reject", message: "The terminal closed before the user answered." };
      const answer = next.value.trim();
      if (answer === "a") return { type: "approve" };
      if (answer === "r" || answer.startsWith("r ")) {
        return { type: "reject", message: "The user rejected this call" + (answer.length > 2 ? ": " + answer.slice(2).trim() : ".") };
      }
      if (answer.startsWith("e ")) {
        try {
          const edited: unknown = JSON.parse(answer.slice(2));
          if (edited && typeof edited === "object" && !Array.isArray(edited)) {
            return { type: "edit", edited_action: { name: request.name, args: edited as Record<string, unknown> } };
          }
        } catch { /* Asked again below. */ }
        console.log("The edited arguments must be one JSON object.");
      }
    }
  }
  function prepare(current: Owner) {
    if (!current.messages.length) return;
    console.log("Preparing context… You can type your next message.");
    const messages = current.agent.view();
    current.preparation = current.provider.prepare({ messages, tools: current.tools }).then((result) => {
      current.agent.measure(result.prompt_tokens, messages.length);
    }, (error: unknown) => {
      if (current.stopping) return;
      current.preparationFailure = error;
      current.stopping = true;
      process.exitCode = 1;
      console.error("Conversation preparation failed:", current.store.conversationId, error);
      input?.close();
    });
  }
  function label(current: Owner) {
    return current.store.header.label ??
      (current.store.conversationId === current.store.rootConversationId ? "main" : current.store.conversationId.slice(0, 8));
  }
  // A saved conversation by name, full UUID, or main (the first conversation of the active family).
  async function findConversation(name: string): Promise<string> {
    const rows = await ConversationStore.list(workspace);
    const id = name === "main" ? active.store.rootConversationId :
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(name) ? name : undefined;
    if (id !== undefined) {
      if (!rows.some((row) => row.conversationId === id)) throw new Error("No saved conversation " + (name === "main" ? "main, " : "") + id);
      return id;
    }
    const matches = rows.filter((row) => !row.unavailable && row.header?.label === name);
    if (matches.length !== 1) throw new Error(matches.length ?
      "Ambiguous name; use a UUID: " + matches.map((row) => row.conversationId).join(", ") : "No saved conversation named " + name);
    return matches[0]!.conversationId;
  }
  const storage = (bytes: number) => bytes < 1e6 ? Math.ceil(bytes / 1e3) + " KB" : (bytes / 1e6).toFixed(1) + " MB";
  function prompt() {
    // Estimated next prompt / prompt limit (context minus the output allowance, plus one).
    const limit = CONTEXT_TOKENS - active.configuration.generation.maxTokens + 1;
    const k = (tokens: number) => (tokens / 1000).toFixed(1) + "K";
    input?.setPrompt(label(active) + " " + k(active.agent.contextTokens()) + "/" + k(limit) + " >> ");
    input?.prompt();
  }
  function showActive() {
    console.log("Conversation:", label(active), active.store.conversationId);
    console.log("Coding workspace:", active.store.workingDirectory);
    if (existsSync(resolve(active.store.workingDirectory, "AGENT_TEST.md"))) console.log("Test file: AGENT_TEST.md");
  }
  function help() {
    console.log("/checkpoints | /show N | /rewind N | /fork N NAME | /conversations | /switch NAME_OR_UUID | /delete NAME_OR_UUID");
    console.log("/ps | /attach ID | /stop ID: programs the agent started with exec. While attached, your lines go to the program until /detach or Ctrl-C.");
    console.log("Transitions accept --discard-unsaved. Names use lowercase letters/digits/hyphens/underscores (1–64), excluding main/UUIDs.");
    console.log("Select unnamed conversations by the full UUID shown beside their short display label.");
    console.log("Use // to send a prompt beginning /. c and Enter exits. Rewind restores this workspace; fork creates an independent workspace. #0 is the initial state.");
  }

  async function transition(selection: Parameters<typeof ConversationStore.open>[0], discard: boolean) {
    if (selection.mode === "resume" && selection.conversationId === active.store.conversationId) {
      console.log("Already active:", active.store.conversationId);
      return;
    }
    if (!discard && active.store.hasUnsavedMessages(active.memory.messages())) {
      throw new Error("Unsaved attempts would be dropped. Add --discard-unsaved to this transition to discard them.");
    }
    // Acquire/validate the target before closing the original. No target inference starts yet.
    const target = await openConversation(selection);
    if ((target.messages.length && target.messages[0]?.role !== "system") || active.stopping) {
      if (active.stopping) console.log(selection.mode === "branch" ?
        "Created " + target.store.conversationId + ", but did not switch because preparation failed." :
        "Did not switch to " + target.store.conversationId + " because preparation failed.");
      await target.store.close();
      if (active.stopping) return;
      throw new Error("Saved conversation is missing its initial system message.");
    }
    const originalId = active.store.conversationId;
    try {
      await close(active);
      active = await start(target);
    } catch (error) {
      try { await target.store.close(); } catch (cleanupError) {
        console.error("Target cleanup failed:", target.store.conversationId, cleanupError);
      }
      throw new Error("Transition stopped. Saved original " + originalId + "; target " + target.store.conversationId + ".", { cause: error });
    }
    showActive();
    if (target.sourceCheckpoint) console.log((target.messages.length ? "Child checkpoint #1" : "Child baseline #0") + " from source checkpoint #" + target.sourceCheckpoint.ordinal,
      target.sourceCheckpoint.id);
    prepare(active);
  }

  async function rewind(ordinal: number, discard: boolean) {
    if (!discard && active.store.hasUnsavedMessages(active.memory.messages())) {
      throw new Error("Unsaved attempts would be dropped. Add --discard-unsaved to discard their messages; current files will be captured before rewind.");
    }
    const view = await ConversationStore.inspect(workspace, active.store.conversationId, ordinal);
    if (!view.checkpoint.tree) throw new Error("Checkpoint #" + ordinal + " has no file snapshot; rewind to another checkpoint.");
    const store = active.store;
    active.stopping = true;
    active.programs.stopAll(); // The files under them are about to be restored.
    try {
      await active.provider.shutdown(); // Keep the store and its writer lock throughout restoration.
      const restored = await store.rewind(ordinal);
      active = await start({ store, ...restored, configuration: store.header.configuration });
    } catch (error) {
      await close(active);
      throw error;
    }
    showActive();
    console.log("Rewound to checkpoint #" + ordinal + " in the same workspace. Later checkpoints remain saved.");
    prepare(active);
  }

  let attached: string | undefined; // While the user is attached to a program, typed lines go to it.
  function detach(text: string) {
    active.programs.detach();
    attached = undefined;
    console.log(text);
    prompt();
  }

  try {
    input = createInterface({ input: process.stdin, output: process.stdout });
    // Ctrl-C detaches from a program; otherwise it closes the input, as readline does without a listener.
    input.on("SIGINT", () => attached ? detach("Detached from " + attached + "; it keeps running.") : input?.close());
    prepare(active);
    showActive();
    console.log("Enter a task or /help. Type c and press Enter to exit.");
    prompt();
    lines = input[Symbol.asyncIterator]();
    for (let next = await lines.next(); !next.done; next = await lines.next()) {
      const line = next.value;
      if (active.stopping) break;
      if (attached) {
        if (line.trim() === "/detach") detach("Detached from " + attached + "; it keeps running.");
        else { const problem = active.programs.send(line); if (problem) console.log(problem); }
        continue;
      }
      let task = line.trim();
      if (task === "c") break;
      if (!task) { prompt(); continue; }
      if (task.startsWith("//")) {
        task = task.slice(1);
      } else if (task.startsWith("/")) {
        try {
          const parts = task.split(/\s+/);
          const command = parts.shift();
          const discard = parts.at(-1) === "--discard-unsaved";
          if (discard) parts.pop();
          if (discard && !["/rewind", "/fork", "/switch"].includes(command!)) {
            throw new Error("--discard-unsaved applies only to transitions.");
          }
          if (command === "/help" && !parts.length) {
            help();
          } else if (command === "/conversations" && !parts.length) {
            for (const row of await ConversationStore.list(workspace)) {
              const label = row.header?.label ?? (row.conversationId === active.store.rootConversationId ? "main" : row.conversationId.slice(0, 8));
              console.log(label, row.conversationId, row.unavailable ? "unavailable: " + row.unavailable : row.checkpoints + " checkpoints",
                storage(await diskUsage(resolve(workspace, "sessions", row.conversationId))),
                row.conversationId === active.store.conversationId ? "(active)" : "");
            }
            console.log("snapshots.git, shared by all conversations:", storage(await diskUsage(resolve(workspace, "snapshots.git"))));
          } else if (command === "/checkpoints" && !parts.length) {
            const view = await ConversationStore.inspect(workspace, active.store.conversationId);
            if (view.header.origin) {
              const origin = view.header.origin;
              try {
                const source = await ConversationStore.inspect(workspace, origin.conversationId);
                const from = source.checkpoints.find((checkpoint) => checkpoint.id === origin.checkpointId);
                console.log("From source checkpoint", from ? "#" + from.ordinal : origin.checkpointId, origin.conversationId);
              } catch { console.log("Origin source unavailable:", origin.conversationId, origin.checkpointId); }
            }
            for (const checkpoint of view.checkpoints) {
              const after = (checkpoint.messages ?? view.messages.slice(0, checkpoint.messageCount)).slice().reverse()
                .find((message) => message.role === "user")?.content;
              console.log("#" + checkpoint.ordinal, "messages=" + checkpoint.messageCount, checkpoint.id,
                checkpoint.tree ? "files=" + checkpoint.tree.slice(0, 12) : "history only",
                checkpoint.id === view.checkpoint.id ? "(active)" : "",
                "saved after: " + (after === undefined ? "(no user message)" : after.replace(/\s+/g, " ").trim().slice(0, 120)));
            }
          } else if (["/show", "/rewind", "/fork"].includes(command!) &&
              parts.length === (command === "/fork" ? 2 : 1) && /^(?:0|[1-9][0-9]*)$/.test(parts[0]!)) {
            const ordinal = Number(parts[0]);
            if (command === "/show") {
              const view = await ConversationStore.inspect(workspace, active.store.conversationId, ordinal);
              console.log("Checkpoint #" + ordinal + " (" + view.checkpoint.messageCount + " messages)");
              for (const message of view.messages) {
                console.log("\n" + message.role.toUpperCase());
                console.log(message.content);
                if (message.toolCallId !== undefined) console.log("Tool result ID:", message.toolCallId);
                for (const call of message.toolCalls ?? []) {
                  console.log("Tool call:", call.name, "ID:", call.id);
                  console.log("Arguments:\n" + call.arguments);
                }
              }
            } else if (command === "/rewind") {
              await rewind(ordinal, discard);
            } else {
              await transition({ mode: "branch", conversationId: active.store.conversationId,
                checkpointOrdinal: ordinal, ...(command === "/fork" ? { label: parts[1]! } : {}) }, discard);
            }
          } else if (command === "/ps" && !parts.length) {
            const rows = active.programs.list();
            for (const row of rows) console.log(row.process_id, row.state, row.seconds + " s:", row.command, "(cwd: " + row.cwd + ")");
            if (!rows.length) console.log("No programs.");
          } else if (command === "/attach" && parts.length === 1) {
            const { recent, end } = active.programs.attach(parts[0]!, detach);
            if (!end) console.log("Attached to " + parts[0] + ". Your lines go to it; /detach or Ctrl-C returns here.");
            process.stdout.write(recent);
            if (end) console.log(end);
            else { attached = parts[0]; input.setPrompt(""); }
          } else if (command === "/stop" && parts.length === 1) {
            console.log(await active.programs.stop(parts[0]!));
          } else if (command === "/switch" && parts.length === 1) {
            await transition({ mode: "resume", conversationId: await findConversation(parts[0]!) }, discard);
          } else if (command === "/delete" && (parts.length === 1 || (parts.length === 2 && parts[1] === "--confirm"))) {
            const id = await findConversation(parts[0]!);
            if (id === active.store.conversationId) throw new Error("This conversation is active; switch to another one before deleting it.");
            const header = (await ConversationStore.list(workspace)).find((row) => row.conversationId === id)?.header;
            const name = (header?.label ?? (id === active.store.rootConversationId ? "main" : id.slice(0, 8))) + " " + id;
            const bytes = await diskUsage(resolve(workspace, "sessions", id));
            if (parts.length === 1) {
              console.log("This permanently deletes " + name + ": its history, checkpoints and workspace, about " + storage(bytes) +
                ". Enter /delete " + parts[0] + " --confirm to proceed.");
            } else {
              await ConversationStore.delete(workspace, id);
              console.log("Deleted " + name + ", about " + storage(bytes) + ". Snapshot objects it shared stay in snapshots.git.");
            }
          } else {
            throw new Error("Unknown command or usage. Enter /help.");
          }
        } catch (error) {
          if (active.closed) throw error; // Once original owners stopped, a transition failure is fatal.
          console.error("Command failed:", error);
        }
      }
      if (line.trim().startsWith("/") && !line.trim().startsWith("//")) {
        if (!active.stopping && !attached) prompt();
        continue;
      }
      let response;
      await active.preparation; // The exact prepared count keeps the compaction check accurate.
      try { response = await active.agent.run(task); } catch (error) {
        if (active.preparationFailure !== undefined && error instanceof Error &&
            error.name === "ModelProviderError" && error.cause === active.preparationFailure) break;
        if (!(error instanceof AgentLimitError)) throw error;
        console.log("Task stopped:", error.message);
      }
      const conclusion = response?.conclusion ?? "stopped";
      console.log("Conclusion:", conclusion === "success" && active.agent.unresolved ?
        "answered, but the harness checks above still report problems" : conclusion);
      try { console.log("Saved checkpoint:", await active.store.checkpoint(active.memory.messages(), active.agent.compaction)); }
      catch (error) { throw new Error("Turn completed, but checkpoint save failed. Stopping before another task.", { cause: error }); }
      prompt();
    }
  } finally {
    active.stopping = true;
    input?.close();
    await close(active);
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1
})
