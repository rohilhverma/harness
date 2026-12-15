import { execFile } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { checkFile, newProblems } from "./checks.js";
import type { Message } from "./interfaces.js";
import { commandEnv } from "./tools/commands.js";

// What is still wrong before the agent may give its final answer, checked from the files rather than
// from the model's own claim: a change whose latest attempt failed, new problems in the files this
// request changed (syntax errors, unbalanced tags, undeclared names), and a failing `npm test`.
// `messages` are this request's messages; `baselines` maps each file the request changed to the
// problems it had before.
export async function finishingProblems(root: string, messages: Message[],
    baselines: Map<string, string[]>): Promise<string[]> {
  const calls = new Map(messages.flatMap((message) => message.toolCalls ?? []).map((call) => [call.id, call]));
  const latest = new Map<string, string | undefined>(); // Path -> error of its latest change attempt.
  for (const message of messages) {
    const made = message.role === "tool" ? calls.get(message.toolCallId ?? "") : undefined;
    if (!made || (made.name !== "create_file" && made.name !== "edit_file")) continue;
    try {
      const { path } = JSON.parse(made.arguments) as { path?: unknown };
      const outcome = JSON.parse(message.content.split("\n", 1)[0]!) as { ok?: boolean; error?: string };
      // A refused repeat or a no-op edit never touched the file, so the attempt before it stays the latest.
      if (/^Repeated call:|already contain exactly this text/.test(outcome.error ?? "")) continue;
      if (typeof path === "string") latest.set(path, outcome.ok === true ? undefined : String(outcome.error));
    } catch { /* Not a change result. */ }
  }
  const issues = [...latest].flatMap(([path, error]) =>
    error === undefined ? [] : [`Your latest change to ${path} failed, so it was not made: ${error}`]);
  const files = [...baselines].filter(([file]) => existsSync(file));
  for (const [file, baseline] of files) {
    const problems = newProblems(baseline, checkFile(file, readFileSync(file, "utf8"), root));
    issues.push(...problems.map((problem) => relative(root, file) + ": " + problem));
  }
  return files.length ? [...issues, ...await testProblems(root)] : issues;
}

// A package.json test script, run once the request changed files. No script, no check.
function testProblems(root: string): Promise<string[]> {
  let script: unknown;
  try { script = JSON.parse(readFileSync(join(root, "package.json"), "utf8")).scripts?.test; } catch { return Promise.resolve([]); }
  if (typeof script !== "string" || /no test specified/.test(script)) return Promise.resolve([]);
  return new Promise((done) => execFile("npm", ["test"], { cwd: root, env: commandEnv(root, root), timeout: 120_000,
    maxBuffer: 10_000_000 }, (error, stdout, stderr) => done(!error ? [] : ["npm test failed" +
      (error.killed ? " (stopped after 120 s)" : "") + ":\n" + (stdout + stderr).slice(-1500)])));
}
