import { existsSync, readFileSync, statSync } from "node:fs";
import { relative, resolve } from "node:path";
import { Agent, ModelProviderError } from "../agent.js";
import { ConversationMemory } from "./interfaces.js";
import type { ModelConfiguration, ModelProvider, ToolDefinition } from "./interfaces.js";
import { CHILD_SYSTEM_PROMPT } from "./prompts.js";
import { READ_ONLY_TOOLS } from "./providers/chatModel.js";
import * as z from "zod";

// Children evaluate in their own cache sequence so the parent's cached prompt survives delegation.
const CHILD_SEQUENCE = 1;

export const SUBAGENT_TOOL: Omit<ToolDefinition, "execute"> = {
  name: "delegate",
  description: "Run one foreground Reader or Writer on a bounded assignment. The parent waits. Reader searches/reads; Writer also creates/edits/deletes in this workspace. No child commands, tests or further delegation. Partial edits remain on failure; returned claims need verification.",
  parameters: {
    type: "object",
    properties: {
      profile: { type: "string", enum: ["reader", "writer"] },
      task: { type: "string", minLength: 1, maxLength: 2000, description: "Requested outcome and acceptance criteria." },
      context: { type: "string", maxLength: 6000, description: "Relevant constraints, source hints and explicitly labeled assumptions." },
    },
    required: ["profile", "task"],
    additionalProperties: false,
  },
};

// The child's report. Other keys are dropped.
const REPORT = z.object({
  status: z.enum(["completed", "blocked", "failed"]),
  summary: z.string().max(1600).refine((summary) => summary.trim() !== ""),
  evidence: z.array(z.string().max(240)).max(6),
  unresolvedQuestions: z.array(z.string().max(240)).max(4),
});
type Report = z.infer<typeof REPORT>;

function parseReport(text: string): Report {
  if (Buffer.byteLength(text) > 4096) throw new Error("Child report exceeds 4 KiB.");
  // A Reader returned its report inside a ```json fence, and the whole survey was discarded as unparsable.
  // Text around the fence, or a missing closing fence, is dropped too.
  const value: unknown = JSON.parse(!text.includes("```") ? text :
    text.replace(/^[\s\S]*?```[\w-]*\n/, "").replace(/\n?```[\s\S]*$/, ""));
  const report = REPORT.safeParse(value);
  if (!report.success) throw new Error("Child returned an invalid status/summary/evidence/unresolvedQuestions report.");
  return report.data;
}

// Parents passed a spec's path as context ("context": "spec/page.md") and the child, given no content,
// answered blocked. Existing workspace files named in the task or context go into the brief, within a size
// limit; the child still reads a file before editing it.
const PATH = /(?<![\w./-])(?:[\w.-]+\/)*[\w-]+(?:\.[\w-]+)*\.[A-Za-z0-9]{1,8}\b(?![\w/-])/g;
function namedFiles(root: string | undefined, text: string): Record<string, string> {
  if (!root) return {};
  const files: Record<string, string> = {};
  let total = 0;
  for (const named of new Set(text.match(PATH) ?? [])) {
    const path = resolve(root, named);
    const inside = relative(root, path);
    if (inside.startsWith("..") || !existsSync(path) || !statSync(path).isFile() || statSync(path).size > 4000) continue;
    const content = readFileSync(path, "utf8");
    if (content.includes("\u0000") || total + content.length > 6000) continue;
    files[inside] = content;
    total += content.length;
  }
  return files;
}

export function createSubagentTool(
  provider: ModelProvider<unknown>, model: ModelConfiguration, tools: ToolDefinition[], root?: string,
): ToolDefinition {
  return {
    ...SUBAGENT_TOOL,
    async execute(args, context) {
      const { profile, task, context: hints = "" } = args;
      if (context.depth !== 0) throw new Error("Only the parent may delegate.");
      if ((profile !== "reader" && profile !== "writer") ||
          typeof task !== "string" || !task.trim() || task.length > 2000 ||
          typeof hints !== "string" || hints.length > 6000 ||
          Object.keys(args).some((key) => !["profile", "task", "context"].includes(key))) {
        throw new Error("Use reader/writer, a nonempty task up to 2000 characters and context up to 6000 characters.");
      }
      // The assignment is the child's whole scope. Given the parent's request as an equal field, each Writer of
      // a two-part task answered blocked because it "only had" one of the two specs.
      const files = namedFiles(root, task + "\n" + hints);
      const brief = JSON.stringify({ assignment: task, context: hints,
        ...(Object.keys(files).length ? { files } : {}),
        background: { userRequest: context.userTask, note: "The parent's whole request, for background only. " +
          "Other parts of it are handled elsewhere; do only the assignment." } });
      if (Buffer.byteLength(brief) > 12 * 1024) throw new Error("Child brief exceeds 12 KiB; reduce the supplied context.");
      if (context.budget.delegations <= 0 || context.budget.modelCalls <= 2) {
        throw new Error("No delegation budget remains, and delegate is no longer offered in this request. Do the " +
          "assignment yourself with read_file, create_file and edit_file.");
      }
      context.budget.delegations--;
      const operations: { tool: string; path?: string; ok: boolean }[] = [];
      let omittedOperations = 0;
      const wrote = () => operations.some((operation) => operation.ok &&
        ["create_file", "edit_file", "delete_file"].includes(operation.tool));
      // A Reader gets only tools that read; a Writer also creates, edits and deletes files. Neither runs commands.
      const allowed = profile === "reader" ? READ_ONLY_TOOLS : [...READ_ONLY_TOOLS, "create_file", "edit_file", "delete_file"];
      const childTools = tools.filter((tool) => allowed.includes(tool.name)).map((tool) => ({
        ...tool,
        async execute(args: Record<string, unknown>, childContext: Parameters<ToolDefinition["execute"]>[1]) {
          let result: unknown;
          try { result = await tool.execute(args, childContext); return result; }
          finally {
            const operation = { tool: tool.name, path: typeof args.path === "string" ? args.path : undefined,
              ok: !!result && typeof result === "object" && "ok" in result && result.ok === true };
            if (Buffer.byteLength(JSON.stringify([...operations, operation])) <= 4096) operations.push(operation);
            else omittedOperations++;
          }
        },
      }));
      const instructions = (profile === "writer" ? CHILD_SYSTEM_PROMPT :
        "You are a read-only code investigator. Use search/read_file to discover and inspect relevant files. Check limited search results and page reads when needed.") + `
You are a ${profile} child working on one assignment. Do the assignment within the supplied constraints; context may contain assumptions. "files" holds the current text of files the assignment names; read a file before you edit it. The background user request is for understanding only: other parts of it are handled elsewhere, so do not report blocked because of them. Discover relevant files and report contrary evidence and unresolved questions. Neither run commands nor delegate. Writer edits are live in the shared workspace; no automatic rollback occurs.
Return only JSON, with status completed, blocked or failed. Example: {"status":"completed","summary":"...","evidence":["path:line and finding"],"unresolvedQuestions":[]}. Summary: at most 1600 characters; evidence: at most 6 strings of 240 characters; questions: at most 4 strings of 240 characters. Entire report: at most 4 KiB. State that checks were not run. Completed means the assignment is prepared, not independently verified.`;
      const childProvider: ModelProvider<unknown> = {
        createClient: () => provider.createClient(),
        generate: (request) => provider.generate({ ...request, sequence: CHILD_SEQUENCE }),
      };
      const child = new Agent({ identity: { name: profile, systemPrompt: instructions },
        model: { ...model, maxTokens: Math.min(model.maxTokens ?? 2048, 1024) },
        tools: childTools, memory: new ConversationMemory() }, childProvider);
      let report: Report;
      try {
        // A fixed 6 calls ran out on assignments with several files: 6, plus 2 for each file the assignment
        // names, up to 12. The calls still come from the parent's shared budget.
        const named = new Set(task.match(PATH) ?? []).size;
        const limit = Math.min(12, 6 + 2 * named);
        const response = await child.run(brief, context.budget, limit);
        if (response.conclusion !== "success") throw new Error("Child ended with " + response.conclusion + ".");
        report = parseReport(response.output.content);
        // A writer child reported "completed" in its first reply without making any call. It is told so once
        // and continues; the check below fails a writer that still changed nothing.
        if (profile === "writer" && report.status === "completed" && !wrote()) {
          const again = await child.run("Harness note (from the harness, not the child's assignment): you reported " +
            "completed, but no file was changed: you made no create_file, edit_file or delete_file call that succeeded. " +
            "Make the calls the assignment needs now, then return your JSON report again.", context.budget, limit);
          if (again.conclusion !== "success") throw new Error("Child ended with " + again.conclusion + ".");
          report = parseReport(again.output.content);
        }
      } catch (error) {
        if (error instanceof ModelProviderError) throw error;
        report = { status: "failed", summary: (error instanceof Error ? error.message : String(error)).slice(0, 1600),
          evidence: [], unresolvedQuestions: [] };
      } finally {
        if (profile === "writer") context.readRanges.clear();
      }
      try { await provider.release?.(CHILD_SEQUENCE); } catch (error) { throw new ModelProviderError(error); }
      // A writer child made no tool call at all and reported "completed" with the file's text as evidence; the
      // parent trusted it, then its re-delegation was refused as a repeat. A writer that still changed no file
      // after being told so failed.
      if (profile === "writer" && report.status === "completed" && !wrote()) {
        report = { ...report, status: "failed", summary: "The child reported completed, but it changed no file: it " +
          "made no create_file, edit_file or delete_file call that succeeded, so nothing it describes was written. " +
          "Its report: " + report.summary.slice(0, 1200) };
      }
      // A parent re-sent the identical delegation after each failed child, interleaved with other calls so the
      // repeat rule never fired. A failed child closes delegation for this request; the agent then stops
      // offering the tool.
      // After a blocked child the parent re-read the spec until the repeat stop, so it is told what is left.
      // A blocked child closes delegation too: parents re-sent the blocked assignment until the repeat stop.
      if (report.status === "blocked") {
        context.budget.delegations = 0;
        return { ...report, operations, omittedOperations, checks: "not_run",
          note: "The child was blocked, so delegation is closed for this request and delegate is no longer offered. " +
            "Do this assignment yourself with read_file, create_file and edit_file: " + task.replace(/\s+/g, " ").slice(0, 300) };
      }
      if (report.status !== "failed") return { ...report, operations, omittedOperations, checks: "not_run" };
      context.budget.delegations = 0;
      return { ...report, operations, omittedOperations, checks: "not_run", note: "The child failed, so delegation " +
        "is closed for this request and delegate is no longer offered. Do the assignment yourself with read_file, " +
        "create_file and edit_file: " + task.replace(/\s+/g, " ").slice(0, 300) };
    },
  };
}
