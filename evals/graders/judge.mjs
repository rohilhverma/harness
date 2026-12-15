// The judge: Claude Haiku grades the rubric criteria that need judgement. Each criterion gets pass or
// fail and the reason. It runs through Claude Code's print mode (`claude -p`), so it uses your Claude
// plan's usage limits, not API credits. It runs only with JUDGE=1, because it sends the task, the outcome
// diff, the tool calls and the final answers to Anthropic; without it, runs stay on this machine.
//
// Criteria come from graders/shared-rubric.md (every task) and the task's own rubric.md, one per line:
// "- <id>: <what must be true to pass>".

import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

export const JUDGE_MODEL = "claude-haiku-5-5";
const SHARED_RUBRIC = join(import.meta.dirname, "shared-rubric.md");
// Each input section is cut to this many characters; the judge is told when one was cut.
const SECTION_LIMIT = 60_000;
const ARGUMENT_LIMIT = 400;
// Each tool result is cut to its first this many characters.
const RESULT_LIMIT = 2_000;

const SYSTEM = "You grade one run of a coding agent against rubric criteria. Decide each criterion pass or fail " +
  "from the evidence given: the task, the outcome diff (the workspace's files compared with the starting files), " +
  "the agent's tool calls with the start of each result, and its final answers. Fail a criterion when the evidence it needs is missing, and say " +
  "what is missing. Each reason is one or two sentences and points at the evidence: a file, a diff line, a tool " +
  "call or the final answer. Return one verdict for every criterion id, and no others.";

export function readRubric(taskDir) {
  const parse = (path) => !existsSync(path) ? [] : readFileSync(path, "utf8").split("\n")
    .map((line) => /^- ([\w-]+): (.+)$/.exec(line.trim())).filter(Boolean)
    .map(([, id, text]) => ({ id, text }));
  return [...parse(SHARED_RUBRIC), ...parse(join(taskDir, "rubric.md"))];
}

// The saved conversation (history.jsonl) as tool calls with their outcomes and the start of each result,
// and each task's final answer.
function conversation(historyPath) {
  if (!historyPath || !existsSync(historyPath)) {
    return { calls: "(no saved conversation: the run ended before a checkpoint was saved)", answers: "(none saved)" };
  }
  const messages = readFileSync(historyPath, "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line))
    .filter((record) => record.kind === "message").map((record) => record.message);
  const outcomes = new Map(messages.filter((m) => m.role === "tool").map((m) => {
    let ok;
    try { ok = JSON.parse(m.content.split("\n", 1)[0]).ok; } catch { /* not JSON */ }
    const result = m.content.length > RESULT_LIMIT ?
      m.content.slice(0, RESULT_LIMIT) + `…(cut: first ${RESULT_LIMIT} of ${m.content.length} characters)` : m.content;
    return [m.toolCallId, (ok === true ? "ok" : "failed") + "\n  result:\n  " + result.replaceAll("\n", "\n  ")];
  }));
  const calls = [];
  const answers = [];
  let task = 0;
  for (const message of messages) {
    if (message.role === "user") { task++; continue; }
    if (message.role !== "assistant") continue;
    if (message.toolCalls?.length) {
      for (const call of message.toolCalls) {
        const args = call.arguments.length > ARGUMENT_LIMIT ? call.arguments.slice(0, ARGUMENT_LIMIT) + "…(cut)" : call.arguments;
        calls.push(`task ${task}: ${call.name} ${args} -> ${outcomes.get(call.id) ?? "no result"}`);
      }
    } else if (message.content.trim()) {
      answers[task] = `task ${task}: ${message.content.trim()}`;
    }
  }
  return { calls: calls.join("\n\n") || "(no tool calls)", answers: answers.filter(Boolean).join("\n\n") || "(no final answer)" };
}

function section(name, text) {
  const cut = text.length > SECTION_LIMIT;
  return `<${name}${cut ? ` cut="first ${SECTION_LIMIT} of ${text.length} characters"` : ""}>\n` +
    (cut ? text.slice(0, SECTION_LIMIT) : text) + `\n</${name}>`;
}

// The judge's request for one run. `tasks` are the task lines sent to the agent.
export function judgeRequest({ tasks, criteria, diff, historyPath }) {
  const { calls, answers } = conversation(historyPath);
  const content = [
    section("task", tasks.map((line, i) => `task ${i + 1}: ${line}`).join("\n")),
    section("criteria", criteria.map((c) => `- ${c.id}: ${c.text}`).join("\n")),
    section("outcome_diff", diff.trim() || "(no file changed)"),
    section("tool_calls", calls),
    section("final_answers", answers),
  ].join("\n\n");
  return { system: SYSTEM, content };
}

// The shape Claude Code must return the verdicts in.
const VERDICTS_SCHEMA = {
  type: "object",
  properties: {
    criteria: {
      type: "array",
      items: {
        type: "object",
        properties: { id: { type: "string" }, verdict: { type: "string", enum: ["pass", "fail"] }, reason: { type: "string" } },
        required: ["id", "verdict", "reason"],
        additionalProperties: false,
      },
    },
  },
  required: ["criteria"],
  additionalProperties: false,
};

// Grades the criteria. Every criterion gets a verdict: if the judge cannot run or leaves one out, that
// criterion fails with the reason.
export async function judge({ tasks, criteria, diff, historyPath }) {
  const request = judgeRequest({ tasks, criteria, diff, historyPath });
  const graded = { model: JUDGE_MODEL, input: createHash("sha256").update(request.content).digest("hex").slice(0, 12) };
  let verdicts = [];
  try {
    // No tools, MCP servers or skills, and no saved session. It runs in the temp folder so it picks up
    // no project's CLAUDE.md.
    const run = spawnSync("claude", [
      "-p", "--model", JUDGE_MODEL, "--system-prompt", request.system,
      "--json-schema", JSON.stringify(VERDICTS_SCHEMA), "--output-format", "json",
      "--tools", "", "--strict-mcp-config", "--disable-slash-commands", "--no-session-persistence",
    ], { input: request.content, encoding: "utf8", cwd: tmpdir(), maxBuffer: 16 * 1024 * 1024, timeout: 300_000 });
    if (run.error) throw run.error;
    let result;
    try { result = JSON.parse(run.stdout); } catch {
      throw new Error(`claude exited with ${run.status ?? run.signal}: ${(run.stderr || run.stdout).trim()}`);
    }
    if (result.is_error || !result.structured_output) {
      throw new Error(`the judge returned no verdicts: ${result.result ?? result.subtype}`);
    }
    verdicts = result.structured_output.criteria;
  } catch (error) {
    graded.error = error instanceof Error ? error.message : String(error);
  }
  graded.criteria = criteria.map(({ id }) => {
    const found = verdicts.find((v) => v.id === id);
    return found ? { id, verdict: found.verdict, reason: found.reason } :
      { id, verdict: "fail", reason: graded.error ? "The judge could not run: " + graded.error : "The judge gave no verdict for this criterion." };
  });
  graded.passed = graded.criteria.every((c) => c.verdict === "pass");
  return graded;
}
