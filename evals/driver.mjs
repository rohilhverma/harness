// Runs one eval task (a suite) against the real harness; evals.test.mjs (Vitest) calls it for each suite.
//
// Per run (one trial, sampling seed 1): wipes a fresh launch dir, copies the seed files (the
// environment), spawns the real harness CLI (tsx ts/main.ts + C++ sidecar), feeds tasks and /commands,
// grades each step with the deterministic graders (graders/outcome.mjs, graders/transcript.mjs), and
// scans everything for hiccup patterns. After the run it keeps the transcript and the outcome, and with
// JUDGE=1 has the Haiku judge (graders/judge.mjs) grade the rubric criteria. Writes results/<suite>/:
//   transcript.log, sidecar.log, model.log   the raw transcript
//   history.jsonl                            the structured transcript (the harness's saved conversation)
//   outcome.diff                             the workspace's files compared with seed/
//   grades.json                              every grader's result, and whether the task passed
//   verdict.json                             the run record: steps, timings, hiccups
//
// Environment:
//   JUDGE=1          run the Haiku judge through Claude Code (sends the task, diff, tool calls and answers to Anthropic).
//   CODE_DIR=path    run the harness from a frozen copy of the repo's ts/ folder (default: this repo).
//   EVAL_OUT=path    folder for runs-auto/ and results/ (default: evals/).

import { spawn } from "node:child_process";
import {
  appendFileSync, copyFileSync, cpSync, existsSync, mkdirSync, readdirSync,
  rmSync, statSync, writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { OUTCOME_KINDS, exec, gradeOutcome, outcomeDiff } from "./graders/outcome.mjs";
import { TRANSCRIPT_KINDS, gradeTranscript } from "./graders/transcript.mjs";
import { judge, readRubric } from "./graders/judge.mjs";

const REPO = join(fileURLToPath(new URL(".", import.meta.url)), "..");
const EVALS = join(REPO, "evals");
export const SUITES = join(EVALS, "suites");
const OUT = process.env.EVAL_OUT ?? EVALS;
const RUNS = join(OUT, "runs-auto");
export const RESULTS = join(OUT, "results");
// One trial per task, always with this sampling seed, so a run can be repeated exactly.
const SEED = 1;
const CODE = process.env.CODE_DIR ?? REPO;
const NODE = process.execPath;
const TSX = join(CODE, "ts/src/dependencies/node_modules/tsx/dist/cli.mjs");
const MAIN = join(CODE, "ts/main.ts");
const TSCONFIG = join(CODE, "ts/tsconfig.json");
const SIDECAR = process.env.SIDECAR_EXECUTABLE ?? join(REPO, "notes/c/build-release/harness-sidecar");
const MODEL = process.env.LLAMA_MODEL_PATH ??
  "/Users/rohilverma/models/qwen2.5-coder-7b/Qwen2.5-Coder-7B-Instruct-Q4_K_M.gguf";

const PROMPT = ">> ";
const READY = /Enter a task or \/help\./;
const DEFAULT_TIMEOUTS = { startup: 240, task: 1500, command: 90, followPrompt: 240 };

const HICCUP_PATTERNS = [
  ["unparsable-output", /unparsable output/gi],
  ["reply-rejected", /reply rejected/gi],
  ["repeated-call", /Repeated call:/g],
  ["no-op-edit", /Not applied: lines? \d+/g],
  ["identical-edit-note", /changed nothing|identical to lines?/gi],
  ["code-block-answer-note", /answer has a code block but no tool call/g],
  ["final-check-reject", /harness check before finishing/gi],
  ["final-check-still-failed", /Harness checks still report/g],
  ["compaction-event", /Compacted context/g],
  ["compaction-failed", /Compaction failed/g],
  ["context-overflow", /ContextOverflow|no longer fits the context window/gi],
  ["read-required", /The file changed since it was read|Read the target content again\./g],
  ["unknown-tool-or-arg", /Unknown tool: |Unknown argument /g],
  ["budget-exhausted", /budget exhausted/gi],
  ["model-call-limit", /did not return a final answer within \d+ calls/g],
  ["model-provider-error", /ModelProviderError/g],
  ["sidecar-transport", /SidecarTransportError|Sidecar exited|Sidecar stdout reached EOF|Sidecar request .+ timed out\./g],
  ["preparation-failed", /preparation failed|Conversation preparation failed/gi],
  ["transition-failed", /Did not switch|Transition stopped/g],
  ["command-failed", /Command failed:/g],
  ["task-stopped", /^Task stopped:/gm],
  ["checkpoint-save-failed", /checkpoint save failed/gi],
  ["npm-test-failed", /npm test failed/gi],
  ["invalid-sidecar-response", /Invalid sidecar|Invalid or uncorrelated/gi],
];

const okMark = "✓", badMark = "✗";
const HIC = (text) => (text.length > 150 ? text.slice(0, 150) + "…" : text).replace(/\s+/g, " ");

class HiccupTracker {
  constructor() {
    this.counts = {}; this.examples = {}; this.scanPos = {};
    for (const [name] of HICCUP_PATTERNS) { this.counts[name] = 0; this.scanPos[name] = 0; this.examples[name] = []; }
  }
  scan(text) {
    const len = text.length;
    for (const [name, re] of HICCUP_PATTERNS) {
      const region = text.slice(Math.max(0, this.scanPos[name] - 128));
      re.lastIndex = 0;
      let m;
      while ((m = re.exec(region)) !== null) {
        this.counts[name]++;
        if (this.examples[name].length < 3) {
          this.examples[name].push(HIC(region.slice(Math.max(0, m.index - 40), m.index + 120)));
        }
        if (m.index === re.lastIndex) re.lastIndex++;
      }
      this.scanPos[name] = len;
    }
  }
  snapshot() {
    const out = {};
    for (const [name] of HICCUP_PATTERNS) {
      if (this.counts[name] > 0) out[name] = { count: this.counts[name], examples: this.examples[name] };
    }
    return out;
  }
}

function newestSessionWorkspace(runDir) {
  let best = null;
  try {
    for (const id of readdirSync(join(runDir, "sessions"))) {
      const ws = join(runDir, "sessions", id, "workspace");
      if (statSync(ws).isDirectory() && (!best || statSync(ws).mtimeMs > best.mtime)) best = { ws, mtime: statSync(ws).mtimeMs };
    }
  } catch { /* no sessions yet */ }
  return best?.ws ?? null;
}

function detectWorkspace(text, runDir) {
  const printed = [...text.matchAll(/Coding workspace: (.+)/g)].at(-1);
  return printed ? printed[1].trim() : newestSessionWorkspace(runDir);
}

async function runPreflight(specs, seedDir, log) {
  for (const spec of specs ?? []) {
    const cwd = spec.cwd ? join(seedDir, spec.cwd) : seedDir;
    const got = await exec(spec.args, cwd, 120_000);
    const pass = (got.code === 0) === (spec.expectExit === 0);
    log(`preflight "${spec.label}": exit ${got.code} — ${pass ? okMark + " expected" : badMark + " unexpected"}`);
    if (!pass) return false;
  }
  return true;
}

export class Suite {
  constructor(plan, index) {
    this.plan = plan;
    this.index = index;
    this.seed = SEED;
    this.runDir = join(RUNS, plan.name);
    this.resDir = join(RESULTS, plan.name);
    this.taskDir = join(SUITES, plan.name);
    this.seedDir = join(this.taskDir, "seed");
    this.transcriptPath = join(this.resDir, "transcript.log");
    this.sidecarPath = join(this.resDir, "sidecar.log");
    this.hiccups = new HiccupTracker();
    this.steps = [];
  }

  log(line) {
    const stamp = "[".concat(((Date.now() - this.t0) / 1000).toFixed(1).padStart(6), "s] ");
    console.log(`    ${stamp}${line}`);
    appendFileSync(this.transcriptPath, `\n[driver ${stamp}] ${line}\n`);
  }
  appendTranscript(chunk) {
    this.transcript += chunk;
    appendFileSync(this.transcriptPath, chunk);
    let idx = Math.max(0, this.promptScanPos - PROMPT.length + 1);
    let found;
    while ((found = this.transcript.indexOf(PROMPT, idx)) >= 0) { this.promptCount++; idx = found + 1; }
    this.promptScanPos = this.transcript.length;
    this.hiccups.scan(this.transcript);
  }

  workspace() { return detectWorkspace(this.transcript, this.runDir); }

  captureConversation() {
    const ms = [...this.transcript.matchAll(/Conversation: .{0,60}?([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/g)];
    return ms.length ? ms.at(-1)[1] : undefined;
  }

  start(extraArgs = []) {
    const env = {
      ...process.env, TERM: "dumb",
      LLAMA_MODEL_PATH: MODEL, SIDECAR_EXECUTABLE: SIDECAR, HARNESS_APPROVE: "off",
      HARNESS_MODEL_LOG: join(this.resDir, "model.log"), HARNESS_SEED: String(this.seed),
    };
    this.child = spawn(NODE, [TSX, "--tsconfig", TSCONFIG, MAIN, ...extraArgs], { cwd: this.runDir, env, stdio: ["pipe", "pipe", "pipe"] });
    // Prompt tracking restarts per process; the transcript itself continues so
    // forensics see both processes in one file.
    this.promptCount = 0;
    this.promptScanPos = this.transcript.length;
    this.exited = false;
    this.exitCode = null;
    this.exitSignal = null;
    this.child.stdout.setEncoding("utf8");
    this.child.stderr.setEncoding("utf8");
    this.child.stdout.on("data", (c) => this.appendTranscript(c));
    this.child.stderr.on("data", (c) => { appendFileSync(this.sidecarPath, c); this.hiccups.scan(c); });
    this.child.on("exit", (code, signal) => { this.exitCode = code; this.exitSignal = signal; this.exited = true; });
    this.child.on("error", (e) => { this.spawnError = e.message; this.exited = true; });
  }

  async waitFor(what, timeoutS, matcher) {
    const t0 = Date.now();
    for (;;) {
      const result = matcher();
      if (result !== undefined && result !== false) return result;
      if (this.exited) throw new Error(`harness exited while waiting for ${what}`);
      if (Date.now() - t0 > timeoutS * 1000) throw new Error(`timeout (${timeoutS}s) waiting for ${what}`);
      await new Promise((r) => setTimeout(r, 120));
    }
  }

  launch() {
    this.t0 = Date.now();
    mkdirSync(this.resDir, { recursive: true });
    writeFileSync(this.transcriptPath, "");
    writeFileSync(this.sidecarPath, "");
    this.transcript = "";
    this.start([]);
  }

  async runStep(step, stepIndex) {
    const started = Date.now();
    const entry = { index: stepIndex, type: step.type, label: step.label ?? step.line?.slice(0, 60) ?? "",
      ok: null, error: undefined, conclusion: undefined, checks: [] };
    const task = step.type === "task";
    try {
      this.stepStartPos = this.transcript.length;
      this.promptBase = this.promptCount;
      if (task || step.type === "command") {
        this.child.stdin.write(step.line + "\n");
      }
      if (task) {
        await this.waitFor("model conclusion", step.timeout ?? DEFAULT_TIMEOUTS.task, () => {
          const region = this.transcript.slice(this.stepStartPos);
          return /^Task stopped:/m.test(region) || /\nConclusion: /.test(region) ? true : undefined;
        });
        entry.conclusion = (this.transcript.slice(this.stepStartPos).match(/\nConclusion: (.*)/) ?? [])[1]?.trim() ??
          (/^Task stopped: (.*)/m.exec(this.transcript.slice(this.stepStartPos)) ?? [])[1];
        await this.waitFor("prompt after task", DEFAULT_TIMEOUTS.followPrompt,
          () => (this.promptCount > this.promptBase ? true : undefined));
      } else if (step.type === "command") {
        await this.waitFor("prompt after command", step.timeout ?? DEFAULT_TIMEOUTS.command,
          () => (this.promptCount > this.promptBase ? true : undefined));
      } else if (step.type === "exit") {
        this.capturedConversationId = this.captureConversation();
        try { this.child.stdin.write("c\n"); } catch { /* gone */ }
        await this.waitFor("harness exit on close", 20, () => (this.exited ? true : undefined));
        if (!this.exited) {
          this.log("harness did not exit after 'c'; terminating");
          try { this.child.kill("SIGTERM"); } catch { /* gone */ }
          await new Promise((r) => setTimeout(r, 2000));
          if (!this.exited) { try { this.child.kill("SIGKILL"); } catch { /* gone */ } await new Promise((r) => setTimeout(r, 1000)); }
        }
      } else if (step.type === "resume") {
        const id = step.conversation === "captured" ? this.capturedConversationId : step.conversation;
        if (!id) throw new Error("no captured conversation id to resume.");
        this.resumedId = id;
        this.start(["--resume", id]);
        this.log("resumed conversation " + id);
        this.promptBase = 0; // the new process's prompts count from zero
        await this.waitFor("harness ready banner after resume", DEFAULT_TIMEOUTS.startup, () =>
          this.child.exitCode !== null ? false : READY.test(this.transcript) ? true : undefined);
        await this.waitFor("prompt after resume", DEFAULT_TIMEOUTS.followPrompt,
          () => (this.promptCount > this.promptBase ? true : undefined));
      } else if (step.type === "wait") {
        await new Promise((r) => setTimeout(r, (step.seconds ?? 1) * 1000));
      }
      if (step.verify) entry.checks = await this.runVerify(step.verify, task);
      const hardFails = entry.checks.filter((c) => !c.soft && c.ok === false);
      entry.ok = hardFails.length === 0;
    } catch (error) {
      entry.ok = false;
      entry.error = error.message;
    }
    entry.seconds = (Date.now() - started) / 1000;
    this.steps.push(entry);
    const modelCalls = (this.transcript.slice(this.stepStartPos).match(/^\[turn \d+\] /gm) ?? []).length;
    const checkSummary = entry.checks.map((c) => (c.ok ? okMark : c.soft ? "~" : badMark) + " " + c.name + (c.ok ? "" : ` (${c.detail.slice(0, 80)})`)).join("  ");
    this.log(`step ${stepIndex + 1} (${step.type}: ${entry.label}) ${entry.ok ? okMark : badMark} ${entry.seconds.toFixed(0)}s, model-calls~${modelCalls}` +
      (entry.conclusion !== undefined ? `, conclusion="${entry.conclusion}"` : "") +
      (checkSummary ? `\n          checks: ${checkSummary}` : "") +
      (entry.error ? `\n          error: ${entry.error}` : ""));
    return entry;
  }

  // Grades a step's checks: outcome checks on the workspace's files, transcript checks on the output.
  async runVerify(specs, taskStep) {
    const ws = this.workspace();
    const out = [];
    for (const spec of specs) {
      const grader = OUTCOME_KINDS.has(spec.kind) ? "outcome" : TRANSCRIPT_KINDS.has(spec.kind) ? "transcript" : "unknown";
      const got = grader === "outcome" ? await gradeOutcome(spec, { ws, seedDir: this.seedDir, hiddenDir: join(this.taskDir, "hidden") })
        : grader === "transcript" ? gradeTranscript(spec, { transcript: this.transcript, stepStartPos: this.stepStartPos, taskStep,
          lastConversationId: this.captureConversation(), resumedId: this.resumedId })
        : { name: spec.kind, pass: false, detail: "unknown check kind" };
      out.push({ name: got.name, grader, ok: got.pass, soft: spec.soft === true, detail: got.detail });
    }
    return out;
  }

  async run() {
    console.log(`\n[setup] suite ${this.index}: ${this.plan.name} (seed ${this.seed})`);
    rmSync(this.runDir, { recursive: true, force: true });
    rmSync(this.resDir, { recursive: true, force: true });
    mkdirSync(this.runDir, { recursive: true });
    if (existsSync(this.seedDir)) {
      cpSync(this.seedDir, this.runDir, { recursive: true, filter: (src) => !src.endsWith(".DS_Store") });
    } else {
      mkdirSync(this.seedDir, { recursive: true });
    }
    this.launch();
    console.log("  run dir: " + this.runDir);

    const preflightOk = await runPreflight(this.plan.preflight, this.seedDir, (l) => this.log(l));
    let ready = false;
    if (preflightOk) {
      try {
        await this.waitFor("harness ready banner", DEFAULT_TIMEOUTS.startup, () =>
          this.child.exitCode !== null ? false : READY.test(this.transcript) ? true : undefined);
        ready = true;
      } catch (e) { this.log("harness never became ready: " + e.message); }
      if (ready) {
        const ws = this.workspace();
        if (ws) this.log("workspace: " + ws);
      }
    }

    let aborted = false;
    if (preflightOk && ready) {
      for (const [i, step] of this.plan.steps.entries()) {
        const entry = await this.runStep(step, i);
        const next = this.plan.steps[i + 1];
        if (!entry.ok && step.type !== "exit") { aborted = true; break; }
        if (this.exited && next?.type !== "resume") { aborted = true; break; }
      }
      this.status = aborted ? "step-failed" : "completed";
    } else {
      this.status = !preflightOk ? "preflight-failed" : "not-ready";
    }

    if (!this.exited) {
      try { this.child.stdin.write("c\n"); } catch { /* gone */ }
      await Promise.race([
        new Promise((r) => setTimeout(r, 20_000)),
        this.waitFor("graceful exit", 20, () => (this.exited ? true : undefined)),
     ]).catch(() => {});
      if (!this.exited) { try { this.child.kill("SIGTERM"); } catch { /* gone */ } await new Promise((r) => setTimeout(r, 2000)); if (!this.exited) try { this.child.kill("SIGKILL"); } catch { /* gone */ } }
    }

    const verdict = {
      name: this.plan.name, description: this.plan.description, seed: this.seed,
      startedAt: new Date(this.t0).toISOString(),
      seconds: (Date.now() - this.t0) / 1000,
      status: this.status,
      exit: { code: this.exitCode ?? null, signal: this.exitSignal ?? null },
      steps: this.steps,
      stepsPassed: this.steps.filter((s) => s.ok === true).length,
      stepsTotal: this.plan.steps.length,
      hiccups: this.hiccups.snapshot(),
    };
    writeFileSync(join(this.resDir, "verdict.json"), JSON.stringify(verdict, null, 2) + "\n");

    // Keep the structured transcript and the outcome: the harness's saved conversation, and the workspace
    // compared with the seed files.
    const ws = this.workspace();
    const history = join(this.resDir, "history.jsonl");
    if (ws && existsSync(join(dirname(ws), "history.jsonl"))) copyFileSync(join(dirname(ws), "history.jsonl"), history);
    const diff = ws ? await outcomeDiff(this.seedDir, ws) : "(no workspace: the harness never started the task)\n";
    writeFileSync(join(this.resDir, "outcome.diff"), diff);

    // The judge grades the rubric criteria when JUDGE=1 and the task ran. A task passes when every step
    // ran and passed its deterministic checks, and the judge (if it ran) passed every criterion.
    const ran = this.status === "completed" || this.status === "step-failed";
    const judged = process.env.JUDGE !== "1" ? { skipped: "JUDGE=1 not set" }
      : !ran ? { skipped: `the task never ran (${this.status})` }
      : await judge({ tasks: this.plan.steps.filter((s) => s.type === "task").map((s) => s.line),
        criteria: readRubric(this.taskDir), diff, historyPath: existsSync(history) ? history : undefined });
    this.grades = {
      task: this.plan.name,
      passed: this.status === "completed" && judged.passed !== false,
      status: this.status,
      checks: this.steps.flatMap((step) => step.checks.map((check) => ({ step: step.index + 1, ...check }))),
      judge: judged,
    };
    writeFileSync(join(this.resDir, "grades.json"), JSON.stringify(this.grades, null, 2) + "\n");

    const flagged = Object.entries(verdict.hiccups).map(([k, v]) => `${k}×${v.count}`).join(", ") || "none";
    const judgeSummary = judged.skipped ? "judge skipped" :
      `judge ${judged.criteria.filter((c) => c.verdict === "pass").length}/${judged.criteria.length}`;
    console.log(`  => ${this.plan.name}: ${this.grades.passed ? "PASS" : "FAIL"} (${verdict.status}), steps ${verdict.stepsPassed}/${verdict.stepsTotal}, ` +
      `${judgeSummary}, ${verdict.seconds.toFixed(0)}s, hiccups: ${flagged}`);
    return verdict;
  }
}

