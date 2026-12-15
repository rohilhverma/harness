import { ToolMessage } from "@langchain/core/messages";
import { DynamicStructuredTool } from "@langchain/core/tools";
import { isGraphInterrupt } from "@langchain/langgraph";
import { ModelProviderError } from "../errors.js";
import { argumentProblem } from "../guards.js";
import type { Message, ToolDefinition, ToolExecutionContext } from "../interfaces.js";

// The harness's tools as LangChain tools that run themselves: createAgent's tool step calls them with the task's
// ToolExecutionContext as LangChain's runtime `context` (budget, read records, baselines).
//
// LangChain checks a tool's input against its schema strictly, before the tool runs. The harness checks more
// forgivingly (update_notes cuts an over-long note instead of rejecting it) and words its errors for a 7B model,
// so LangChain gets an open schema, and the real one rides in `metadata.parameters`, where the prompt renderer
// reads it. The rendered prompt is unchanged.
export function toLangChainTools(tools: ToolDefinition[]): DynamicStructuredTool[] {
  return tools.map((tool) => new DynamicStructuredTool({
    name: tool.name,
    description: tool.description,
    schema: { type: "object" },
    metadata: { parameters: tool.parameters },
    func: async (input: Record<string, unknown>, _run, runtime) => {
      // createAgent's tool step passes the run's context, the call's ID and the graph state.
      const config = (runtime ?? {}) as { context?: unknown; toolCallId?: string;
        state?: { messages?: { additional_kwargs?: { harness_message?: Message } }[] } };
      const context = config.context as ToolExecutionContext;
      // A user who edited the call in the approval prompt changed its arguments; the saved call shows the edit.
      const saved = config.state?.messages?.flatMap((message) => message.additional_kwargs?.harness_message?.toolCalls ?? [])
        .find((call) => call.id === config.toolCallId);
      if (saved && JSON.stringify(input) !== JSON.stringify(JSON.parse(saved.arguments))) {
        saved.arguments = JSON.stringify(input);
        console.log(`${tool.name} arguments edited by the user:`, saved.arguments);
      }
      let result: unknown;
      try {
        const problem = argumentProblem(tool, input);
        result = problem ? { ok: false, error: problem } : await tool.execute(input, context);
      } catch (error) {
        if (error instanceof ModelProviderError || isGraphInterrupt(error)) throw error;
        result = { ok: false, error: error instanceof Error ? error.message : String(error) };
      }
      return new ToolMessage({ content: toolContent(tool.name, result), tool_call_id: config.toolCallId ?? "", artifact: result });
    },
  }));
}

// What the model sees for a tool result: its JSON. For read_file and edit_file the file text follows the JSON
// line as-is, so the model sees the file's own quotes instead of JSON escapes.
export function toolContent(name: string, result: unknown): string {
  const text = name === "read_file" || name === "edit_file" ? (result as { content?: unknown } | undefined)?.content : undefined;
  return typeof text === "string" ? JSON.stringify({ ...(result as object), content: undefined }) + "\n" + text :
    JSON.stringify(result) ?? "null";
}
