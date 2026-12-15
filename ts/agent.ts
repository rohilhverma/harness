import { randomUUID } from "node:crypto";
import { realpathSync } from "node:fs";
import { Command, isGraphInterrupt, MemorySaver } from "@langchain/langgraph";
import { AIMessage, createAgent, createMiddleware, humanInTheLoopMiddleware, ToolMessage } from "langchain";
import { chooseCompaction, compactedView, toolRecord } from "./src/compaction.js";
import { AgentLimitError, ModelProviderError } from "./src/errors.js";
import { finishingProblems } from "./src/finishing.js";
import { namedFile } from "./src/guards.js";
import { notesMessage } from "./src/notes.js";
import { SUMMARY_INSTRUCTION } from "./src/prompts.js";
import { CONTEXT_TOKENS } from "./src/providers/sidecar.js";
import { fromLangChain, generateWith, SidecarChatModel, toLangChain } from "./src/providers/chatModel.js";
import { toLangChainTools, toolContent } from "./src/tools/langchain.js";
import type { AgentConfiguration, AgentIdentity, ApprovalDecision, Compaction, ConversationMemory, Message,
  ModelConfiguration, ModelProvider, ModelResponse, RunBudget, ToolDefinition, ToolExecutionContext } from "./src/interfaces.js";

export { AgentLimitError, ModelProviderError };

// Room kept for a reply when deciding to compact. Over 1,276 eval replies the longest was 706 tokens, so
// reserving the full 4,096-token output limit compacted at about 10K of a 16K context.
const REPLY_RESERVE = 1536;
// A grounding read larger than this is skipped, so one big file doesn't fill the prompt by turn three.
const GROUNDING_CHARACTERS = 4000;
// The task stops after this many identical calls in a row, each refused without running.
const MAX_REPEATS = 3;

// One agent: the main agent, or a Reader or Writer child (see subagents.ts). `run` does one task.
export class Agent implements AgentConfiguration {
  identity: AgentIdentity;
  model: ModelConfiguration;
  tools: ToolDefinition[];
  memory: ConversationMemory; // The saved conversation. A task works in LangGraph state and adds its messages here.
  compaction?: Compaction;
  workspace?: string;
  programs?: AgentConfiguration["programs"];
  approve?: AgentConfiguration["approve"];
  // The latest run's answer was accepted while the finishing checks still reported problems.
  unresolved = false;
  private readonly chatModel: SidecarChatModel;
  // Exact sidecar count for the view's first `messages` messages, from the latest generation.
  private measured?: { tokens: number; messages: number };

  constructor(configuration: AgentConfiguration, provider: ModelProvider<unknown>,
    private readonly log: (text: string) => void = () => {}) {
    this.identity = configuration.identity;
    this.model = configuration.model;
    this.tools = configuration.tools;
    this.memory = configuration.memory;
    this.compaction = configuration.compaction;
    this.workspace = configuration.workspace;
    this.programs = configuration.programs;
    this.approve = configuration.approve;
    this.chatModel = new SidecarChatModel(provider);
  }

  // One task, as a LangChain agent: createAgent runs the loop (model step, tool step, repeat) on LangGraph state
  // seeded with the saved conversation, the tools run themselves with the task's context, and the harness's rules
  // are middleware: `limits` and `prompt` around each model call, `answers` after it, `toolGuard` around each tool
  // call, and approval. A child passes its parent's budget and its own model-call limit.
  async run(userPrompt: string, parentBudget?: RunBudget, childCalls = 6): Promise<ModelResponse> {
    if (this.memory.messages().length === 0) this.memory.add({ role: "system", content: this.identity.systemPrompt });
    this.memory.add({ role: "user", content: userPrompt });

    const child = parentBudget !== undefined;
    const prefix = child ? `[subagent ${this.identity.name}] ` : "";
    this.unresolved = false;
    const budget = parentBudget ?? {
      modelCalls: 45,
      toolCalls: this.tools.some((tool) => tool.name === "delegate") ? 80 : Infinity,
      delegations: 3,
    };
    const maxCalls = child ? childCalls : 45;
    // What the tools get as LangChain's runtime context: the budget, the line ranges read, and each changed
    // file's problems before the task.
    const context: ToolExecutionContext = { budget, depth: child ? 1 : 0, userTask: userPrompt, turn: 0,
      readRanges: new Map(), baselines: new Map() };
    const request = this.memory.messages().length - 1; // Index of this task's user message.

    // Grounding: when the request names a workspace file, read its first page before the model's first turn.
    let turn = -1;
    const reader = this.tools.find((tool) => tool.name === "read_file");
    const named = this.workspace && reader ? namedFile(this.workspace, userPrompt) : undefined;
    if (named) {
      const args = { path: named };
      const result = await reader!.execute(args, context).catch(() => undefined) as { ok?: boolean; content?: unknown } | undefined;
      if (result?.ok && typeof result.content === "string" && result.content.length <= GROUNDING_CHARACTERS) {
        const call = { id: "call_" + randomUUID(), name: "read_file", arguments: JSON.stringify(args) };
        console.log(`${prefix}[turn 1] harness read for grounding: read_file arguments:`, call.arguments);
        this.memory.add({ role: "assistant", content: "", toolCalls: [call] });
        this.memory.add({ role: "tool", toolCallId: call.id, content: toolContent("read_file", result) });
        turn = 0; // The read is step 0; the model's steps follow.
      }
    }
    const first = turn + 1;
    const seeded = this.memory.messages().length; // State starts with these; later ones are this task's.

    // Per-task state the middleware share.
    let stop: string | undefined; // A limit was hit; the task stops before the next model call.
    let toolCalls = 0; // This agent's own tool calls (a child may make 20).
    let rejected = 0; // Unusable replies in a row.
    let checked = false; // Finishing problems are sent back once.
    let noted = false; // The note about a code block in an answer is given once.
    let answer: ModelResponse | undefined; // What run returns.
    const logged = new Set<string>(); // A call resumed after approval passes toolGuard again; log it once.

    // Before each model call: stop on a limit, count the call.
    const limits = createMiddleware({
      name: "limits",
      wrapModelCall: async (modelRequest, handler) => {
        if (stop) throw new AgentLimitError(stop);
        if (++turn >= maxCalls + first) throw new AgentLimitError(`The model did not return a final answer within ${maxCalls} calls.`);
        if (budget.modelCalls <= (child ? 2 : 0)) {
          throw new AgentLimitError("Task model-call budget exhausted; children reserve two calls for the parent.");
        }
        budget.modelCalls--;
        context.turn = turn;
        return handler(modelRequest);
      },
    });

    // The prompt the model sees: the conversation (compacted when it nears 16K) plus the notes block, with the
    // tools offered now and an output limit sized to the room left. A context overflow compacts and retries once.
    const prompt = createMiddleware({
      name: "prompt",
      wrapModelCall: async (modelRequest, handler) => {
        const messages = fromLangChain(modelRequest.messages);
        if (!child && this.contextTokens(messages) > CONTEXT_TOKENS - Math.min(this.model.maxTokens ?? 2048, REPLY_RESERVE) - 2048) {
          await this.compact(messages, context);
        }
        const call = () => {
          const view = this.prompt(messages);
          const limit = this.model.maxTokens ?? 2048;
          const room = CONTEXT_TOKENS - this.estimate(view, this.measured) - 512;
          const offered = this.offered(context).map((tool) => tool.name);
          return handler({ ...modelRequest, messages: toLangChain(view),
            tools: modelRequest.tools.filter((tool) => offered.includes(tool.name as string)),
            modelSettings: { maxTokens: Math.min(limit, Math.max(Math.min(limit, REPLY_RESERVE), room)),
              temperature: this.model.temperature, seed: this.model.seed } });
        };
        let reply: AIMessage;
        try { reply = await call() as AIMessage; } catch (error) {
          if (!(error instanceof Error && error.name === "ContextOverflowError")) throw new ModelProviderError(error);
          if (child || !await this.compact(messages, context)) throw new AgentLimitError("The conversation no longer fits the context window.");
          reply = await call() as AIMessage;
        }
        const response = reply.additional_kwargs.harness_response as ModelResponse;
        this.measured = { tokens: response.usage.promptTokens + response.usage.generatedTokens, messages: this.view(messages).length + 1 };
        return reply;
      },
    });

    // After each model call: accept the answer, ask the model again with a note, or go on to the tool call.
    const note = (text: string) => ({ messages: toLangChain([{ role: "system", content: text }]), jumpTo: "model" as const });
    const answers = createMiddleware({
      name: "answers",
      afterModel: {
        canJumpTo: ["model", "end"],
        hook: async (state) => {
          const response = state.messages.at(-1)!.additional_kwargs.harness_response as ModelResponse;
          switch (response.conclusion) {
            case "success": {
              // A code block in an answer is usually a call or an edit the model only wrote out; nothing ran.
              // Not for a child: its answer is a JSON report, which Qwen fences.
              if (!child && !noted && /^[ \t]*```/m.test(response.output.content)) {
                noted = true;
                console.log(`${prefix}[turn ${turn + 1}] harness note: answer has a code block but no tool call`);
                return note("Harness note (from the harness, not the user): your reply has a code block but no tool " +
                  'call, so nothing ran and no file changed. To act, make one tool call, for example:\n```json\n{"name": ' +
                  '"read_file", "arguments": {"path": "app.py"}}\n```\nTo change a file, call edit_file instead of ' +
                  "writing its new contents. If the work is finished, give your final answer without code blocks.");
              }
              // Before accepting an answer, check what this request changed. The model gets one chance to fix it.
              if (!child && this.workspace) {
                const issues = await finishingProblems(realpathSync(this.workspace),
                  fromLangChain(state.messages).slice(request), context.baselines);
                if (issues.length && !checked) {
                  checked = true;
                  console.log(`${prefix}[turn ${turn + 1}] harness check before finishing:`, issues);
                  return note("Harness check before your final answer (from the harness, not the user):\n- " +
                    issues.join("\n- ") + "\nFix these, then give your final answer. If one cannot be fixed, say so in the answer.");
                }
                if (issues.length) {
                  this.unresolved = true;
                  console.log("Harness checks still report:\n- " + issues.join("\n- "));
                }
              }
              if (!child) console.log(response.output.content);
              answer = response;
              return { jumpTo: "end" as const };
            }
            case "length":
              if (!child) console.log("Generation interrupted: output length limit reached.");
              answer = response;
              return { jumpTo: "end" as const };
            case "error":
              if (response.error) {
                // The reply could not be parsed. No call ran, so the reason goes back as a tool message without a call ID.
                console.log(`${prefix}[turn ${turn + 1}] reply rejected:`, response.error);
                if (++rejected > 2) stop = `Stopped after ${rejected} unusable replies in a row.`;
                return { messages: toLangChain([{ role: "tool", content: JSON.stringify({ ok: false, error: response.error }) }]),
                  jumpTo: "model" as const };
              }
              if (!child) console.log("Model returned an error outcome.");
              answer = response;
              return { jumpTo: "end" as const };
            case "tool_request":
              rejected = 0;
              return undefined;
          }
        },
      },
    });

    // Around each tool call: the tool budget, the JSON-object check and the repeat rule, then the call itself
    // (through approval and the tool). A refused call gets an {ok: false, error} result without running.
    const toolGuard = createMiddleware({
      name: "toolGuard",
      wrapToolCall: async (toolRequest, handler) => {
        const messages = fromLangChain(toolRequest.state.messages);
        const call = messages.at(-1)!.toolCalls!.find((made) => made.id === toolRequest.toolCall.id)!;
        if (!logged.has(call.id)) {
          logged.add(call.id);
          console.log(`${prefix}[turn ${turn + 1}] ${call.name} arguments:`, call.arguments);
        }
        const finish = (result: unknown) => {
          console.log(`${prefix}[turn ${turn + 1}] ${call.name}`, result);
          const content = toolContent(call.name, result);
          const saved: Message = { role: "tool", toolCallId: call.id, content };
          return new ToolMessage({ content, tool_call_id: call.id, additional_kwargs: { harness_message: saved } });
        };
        if (budget.toolCalls <= 0 || (child && toolCalls >= 20)) {
          stop = "Tool-call budget exhausted.";
          return finish({ ok: false, error: "Tool-call budget exhausted; this tool was not executed." });
        }
        if (!this.tools.some((tool) => tool.name === call.name)) return finish({ ok: false, error: `Unknown tool: ${call.name}` });
        let args: unknown;
        try { args = JSON.parse(call.arguments); } catch { /* Refused below. */ }
        if (args === null || typeof args !== "object" || Array.isArray(args)) return finish({ ok: false, error: "Tool arguments must be a JSON object." });
        // The repeat rule: the same call as the one just before it would return the same result, so it is refused
        // without running; the third refusal in a row stops the task. `process` is exempt, since polling a running
        // program repeats legitimately. Decided from the state alone, so a call resumed after approval decides the same.
        const signature = (made: { name: string; arguments: string }) => {
          try { return made.name + " " + JSON.stringify(JSON.parse(made.arguments)); } catch { return made.name + " " + made.arguments; }
        };
        const earlier = messages.slice(request, -1).flatMap((message) => message.toolCalls ?? []).map(signature);
        let repeats = 0;
        while (repeats < earlier.length && earlier[earlier.length - 1 - repeats] === signature(call)) repeats++;
        if (repeats && call.name !== "process") {
          if (repeats >= MAX_REPEATS) stop = `Stopped after the same tool call was repeated ${MAX_REPEATS} times in a row.`;
          return finish({ ok: false, error: "Repeated call: you just made this exact call, so making it again will not " +
            "change anything. Use its result above, make a different call, or give your final answer." });
        }
        const executed = await handler(toolRequest);
        budget.toolCalls--;
        toolCalls++;
        // A call the user rejected did not run; its message says why.
        return finish(ToolMessage.isInstance(executed) && executed.artifact !== undefined ? executed.artifact :
          { ok: false, error: ToolMessage.isInstance(executed) ? String(executed.content) : "The call did not run." });
      },
    });

    // With approval on, calls that change files, run programs or start a Writer pause for the user, one call at a
    // time. toolGuard comes first, so a refused call never reaches the user.
    const gate = { allowedDecisions: ["approve", "edit", "reject"] as ("approve" | "edit" | "reject")[] };
    const approval = this.approve && humanInTheLoopMiddleware({ interruptMode: "per_call", editNotice: null, interruptOn: {
      edit_file: gate, create_file: gate, delete_file: gate, exec: gate,
      process: { ...gate, when: (call) => ["send_input", "stop"].includes(String(call.toolCall.args.action)) },
      delegate: { ...gate, when: (call) => call.toolCall.args.profile === "writer" },
    } });

    // The task runs in LangGraph state, checkpointed in memory for this task only (approval pauses resume from it).
    // ConversationStore stays the record: the task's messages are added to memory when it ends, however it ends.
    const agent = createAgent({ model: this.chatModel, tools: toLangChainTools(this.tools), checkpointer: new MemorySaver(),
      middleware: approval ? [limits, prompt, answers, toolGuard, approval] : [limits, prompt, answers, toolGuard] });
    const config = { recursionLimit: 10_000, configurable: { thread_id: randomUUID() }, context };
    try {
      let state = await agent.invoke({ messages: toLangChain(this.memory.messages()) }, config);
      while (state.__interrupt__?.length) {
        const resume: Record<string, ApprovalDecision> = {};
        for (const pending of state.__interrupt__) {
          const asked = pending.value as { name: string; args: Record<string, unknown> };
          resume[pending.id!] = await this.approve!({ name: asked.name, args: asked.args });
        }
        state = await agent.invoke(new Command({ resume }), config);
      }
    } catch (error) {
      // createAgent wraps errors thrown in hooks; the harness's own errors go on as they were.
      let cause: unknown = error;
      while (cause instanceof Error && !(cause instanceof AgentLimitError || cause instanceof ModelProviderError) && cause.cause) {
        cause = cause.cause;
      }
      throw cause instanceof AgentLimitError || cause instanceof ModelProviderError ? cause : error;
    } finally {
      const { values } = await agent.graph.getState(config);
      for (const message of fromLangChain(values.messages ?? []).slice(seeded)) this.memory.add(message);
    }
    if (!answer) throw new Error("The agent ended without an answer.");
    return answer;
  }

  // Replaces older history in the prompt with a model-written summary. Memory keeps every message;
  // main.ts saves this.compaction with the next checkpoint.
  private async compact(messages: Message[], context: ToolExecutionContext): Promise<boolean> {
    const before = this.contextTokens(messages);
    let response: ModelResponse | undefined;
    try {
      // The prompt as last sent plus one instruction, so the cached prefix is reused. As a user message,
      // Qwen took the instruction for the user's request; a system message avoids that.
      response = await generateWith(this.chatModel, [...this.prompt(messages), { role: "system",
        content: toolRecord(messages) + SUMMARY_INSTRUCTION }], this.offered(context),
        { maxTokens: 1024, temperature: this.model.temperature, seed: this.model.seed });
    } catch (error) {
      if (!(error instanceof Error && error.name === "ContextOverflowError")) throw new ModelProviderError(error);
    }
    const summary = response?.conclusion === "success" ? response.output.content.trim() : "";
    if (!summary) {
      this.note("Compaction failed (" + (!response ? "capacity error" : response.conclusion === "success" ?
        "empty summary" : response.conclusion) + "); the prompt is unchanged.");
      return false;
    }
    this.compaction = chooseCompaction(messages, summary, this.compaction, (view) => this.estimate(view) <= CONTEXT_TOKENS / 2);
    this.measured = undefined;
    // Reads may have left the prompt, so edits need a fresh read.
    context.readRanges.clear();
    const k = (tokens: number) => (tokens / 1000).toFixed(1) + "K";
    this.note(`Compacted context: about ${k(before)} -> ${k(this.contextTokens(messages))} tokens; kept messages ` +
      `${this.compaction.boundary + 1}-${this.compaction.messageCount} and a ${summary.length}-character summary.`);
    return true;
  }

  private note(text: string): void {
    console.log(text);
    this.log("[compaction] " + text + "\n");
  }

  // The tools offered to the model. delegate is left out once the task's delegations are spent.
  private offered(context: ToolExecutionContext): ToolDefinition[] {
    return context.budget.delegations > 0 ? this.tools : this.tools.filter((tool) => tool.name !== "delegate");
  }

  // The conversation as the model sees it: the full history, or its compacted form.
  view(messages: Message[] = this.memory.messages()): Message[] {
    return compactedView(messages, this.compaction);
  }

  // The view plus, for the main agent, the notes block. At the end of the prompt a changed block
  // re-prefills only itself and the latest reply, never the history before them.
  private prompt(messages: Message[]): Message[] {
    const notes = this.tools.some((tool) => tool.name === "update_notes") ?
      notesMessage(messages, this.workspace, this.programs?.()) : undefined;
    return notes ? [...this.view(messages), notes] : this.view(messages);
  }

  // Records an exact count of the view's first `messages` messages, such as a preparation result.
  measure(tokens: number, messages: number): void {
    this.measured = { tokens, messages };
  }

  contextTokens(messages: Message[] = this.memory.messages()): number {
    return this.estimate(this.view(messages), this.measured);
  }

  // Estimated prompt: an exact count of the view's first messages, if known, plus the rest at 3 JSON
  // characters per token, which stays conservative (Qwen measured 3.3–4.4).
  private estimate(view: Message[], measured?: { tokens: number; messages: number }): number {
    const { tokens, messages } = measured ??
      { tokens: Math.ceil(JSON.stringify([this.identity.systemPrompt, this.tools]).length / 3), messages: 1 };
    return tokens + Math.ceil(JSON.stringify(view.slice(messages)).length / 3);
  }
}
