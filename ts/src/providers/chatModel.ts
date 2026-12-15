import { AIMessage, HumanMessage, SystemMessage, ToolMessage, type AIMessageChunk, type BaseMessage } from "@langchain/core/messages";
import type { BaseLanguageModelInput } from "@langchain/core/language_models/base";
import type { Runnable } from "@langchain/core/runnables";
import { BaseChatModel, type BaseChatModelCallOptions } from "@langchain/core/language_models/chat_models";
import type { ChatResult } from "@langchain/core/outputs";
import type { DynamicStructuredTool } from "@langchain/core/tools";
import type { Message, ModelProvider, ModelResponse, ToolDefinition } from "../interfaces.js";
import { toLangChainTools } from "../tools/langchain.js";

// Tools that only read the workspace. Reader children get only these (subagents.ts).
export const READ_ONLY_TOOLS = ["read_file", "search"];

export interface SidecarCallOptions extends BaseChatModelCallOptions {
  tools?: DynamicStructuredTool[];
  maxTokens?: number;
  temperature?: number;
  seed?: number;
  sequence?: number;
}

// Harness messages to LangChain messages and back, without loss: the raw call arguments and a tool message's
// missing call ID survive the round trip, so the rendered prompt and history.jsonl stay byte-identical.
export function toLangChain(messages: Message[]): BaseMessage[] {
  return messages.map((message) => {
    switch (message.role) {
      case "system": return new SystemMessage(message.content);
      case "user": return new HumanMessage(message.content);
      case "tool": return new ToolMessage({ content: message.content, tool_call_id: message.toolCallId ?? "",
        additional_kwargs: { harness_message: message } });
      case "assistant": return new AIMessage({ content: message.content,
        tool_calls: (message.toolCalls ?? []).map((call) => ({ id: call.id, name: call.name, args: objectArgs(call.arguments), type: "tool_call" as const })),
        additional_kwargs: { harness_message: message } });
    }
  });
}

export function fromLangChain(messages: BaseMessage[]): Message[] {
  return messages.map((message) => {
    const kept = message.additional_kwargs?.harness_message as Message | undefined;
    if (kept) return kept;
    const content = typeof message.content === "string" ? message.content : message.text;
    if (SystemMessage.isInstance(message)) return { role: "system", content };
    if (HumanMessage.isInstance(message)) return { role: "user", content };
    if (ToolMessage.isInstance(message)) return { role: "tool", content, toolCallId: message.tool_call_id };
    const calls = AIMessage.isInstance(message) ? message.tool_calls ?? [] : [];
    return { role: "assistant", content, ...(calls.length ? { toolCalls: calls.map((call) =>
      ({ id: call.id ?? "", name: call.name, arguments: JSON.stringify(call.args) })) } : {}) };
  });
}

// LangChain needs object arguments; a call whose arguments are not an object keeps its raw text in the harness
// message, where the agent's checks read it.
function objectArgs(text: string): Record<string, unknown> {
  try {
    const value: unknown = JSON.parse(text);
    return value !== null && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
  } catch { return {}; }
}

// The harness's model as a LangChain chat model. Rendering, the tool-call grammar and parsing stay in
// SidecarProvider and qwen.ts; this only translates messages and options. The full ModelResponse rides on the
// AIMessage (additional_kwargs.harness_response), so the agent sees exactly what the provider returned.
export class SidecarChatModel extends BaseChatModel<SidecarCallOptions> {
  constructor(private readonly provider: ModelProvider<unknown>) {
    // No retries: a context overflow is handled by the agent, and a transport failure stops the runner.
    super({ maxRetries: 0 });
  }

  _llmType(): string { return "harness-sidecar"; }

  override bindTools(tools: unknown[], kwargs?: Partial<SidecarCallOptions>): Runnable<BaseLanguageModelInput, AIMessageChunk, SidecarCallOptions> {
    return this.withConfig({ ...kwargs, tools: tools as DynamicStructuredTool[] });
  }

  async _generate(messages: BaseMessage[], options: this["ParsedCallOptions"]): Promise<ChatResult> {
    // The real schemas ride in metadata (see tools/langchain.ts); the prompt is rendered from them.
    const tools = (options.tools ?? []).map((tool) => ({ name: tool.name, description: tool.description,
      parameters: tool.metadata?.parameters as Record<string, unknown>, execute: async () => undefined }));
    const response: ModelResponse = await this.provider.generate({
      messages: fromLangChain(messages),
      tools: tools.length ? tools : undefined,
      maxTokens: options.maxTokens,
      temperature: options.temperature,
      seed: options.seed,
      sequence: options.sequence,
    });
    const [message] = toLangChain([response.output]) as [AIMessage];
    message.additional_kwargs.harness_response = response;
    message.usage_metadata = { input_tokens: response.usage.promptTokens, output_tokens: response.usage.generatedTokens,
      total_tokens: response.usage.promptTokens + response.usage.generatedTokens };
    return { generations: [{ text: response.output.content, message }] };
  }
}

// One model call with harness messages in and the provider's ModelResponse out.
export async function generateWith(model: SidecarChatModel, messages: Message[], tools: ToolDefinition[],
  options: Omit<SidecarCallOptions, "tools">): Promise<ModelResponse> {
  const bound = tools.length ? model.bindTools(toLangChainTools(tools), options) : model.withConfig(options);
  const reply = await bound.invoke(toLangChain(messages));
  return reply.additional_kwargs.harness_response as ModelResponse;
}
