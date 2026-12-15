// Deterministic graders on the outcome: the files in the agent's workspace after a step.
// Each check in a plan's "verify" list whose kind is listed here is graded by gradeOutcome.

import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

export const OUTCOME_KINDS = new Set([
  "fileExists", "fileAbsent", "fileContains", "containsAllLines", "hashEqualsSeed", "jsonEqualsSeed",
  "nodeTest", "fileSequence", "fileNotContains", "containsAllLinesAndOnly", "nodeExecOk", "command",
]);

export function readSafe(path) {
  try { return readFileSync(path, "utf8"); } catch { return null; }
}

export function exec(args, cwd, timeoutMs) {
  return new Promise((resolve) => {
    execFile(args[0], args.slice(1), { cwd, timeout: timeoutMs, maxBuffer: 10e6 }, (err, stdout, stderr) => {
      const code = err && typeof err.code === "number" ? err.code : err ? 1 : 0;
      resolve({ code, output: String(stdout) + (stderr ? "\n[stderr] " + stderr : "") });
    });
  });
}

// The outcome as a unified diff of the workspace against the task's seed files. Paths are shown as
// a/<file> (seed) and b/<file> (workspace). Files the harness itself writes (.harness/, and the
// AGENT_TEST.md it adds to every new workspace) and installed or cached files are left out, so the diff
// shows only the agent's changes.
export function outcomeDiff(seedDir, ws) {
  return new Promise((resolve) => {
    execFile("diff", ["-ruN", "--exclude=.harness", "--exclude=AGENT_TEST.md", "--exclude=node_modules",
      "--exclude=__pycache__", "--exclude=.DS_Store", seedDir, ws], { maxBuffer: 50e6 }, (err, stdout, stderr) => {
      // diff exits 1 when the folders differ; only a higher code is an error.
      if (err && err.code !== 1) { resolve("(diff failed: " + (stderr || err.message) + ")\n"); return; }
      resolve(String(stdout).replaceAll(seedDir + "/", "a/").replaceAll(ws + "/", "b/")
        .replace(/^diff -ruN .*? a\//gm, "diff a/"));
    });
  });
}

// Grades one check against the workspace `ws`. `seedDir` and `hiddenDir` are the task's seed/ and hidden/ folders.
// Returns { name, pass, detail }.
export async function gradeOutcome(spec, { ws, seedDir, hiddenDir }) {
  const result = (name, pass, detail) => ({ name: spec.kind + (name ? ":" + name : ""), pass: pass === true, detail: detail ?? "" });
  switch (spec.kind) {
    case "fileExists": {
      const path = ws && join(ws, spec.path);
      return result(spec.path, !!ws && existsSync(path), ws ? (existsSync(path) ? "exists" : "missing") : "workdir unknown");
    }
    case "fileAbsent": {
      const path = ws && join(ws, spec.path);
      return result(spec.path, !!ws && !existsSync(path), ws && existsSync(path) ? "still exists" : "");
    }
    case "fileContains": {
      const content = ws ? readSafe(join(ws, spec.path)) : null;
      const missing = content === null ? ["(file missing/unreadable)"] : spec.needles.filter((n) => !content.includes(n));
      return result(spec.path, content !== null && missing.length === 0, missing.join(" | "));
    }
    case "containsAllLines": {
      const content = ws ? readSafe(join(ws, spec.path)) : null;
      const tokens = spec.tokens ?? (readSafe(join(seedDir, spec.seed)) ?? "").split("\n").filter(Boolean);
      const missing = content === null ? ["(file missing/unreadable)"] : tokens.filter((t) => !content.includes(t));
      return result(spec.path, content !== null && missing.length === 0, missing.join(" ‖ "));
    }
    case "hashEqualsSeed": {
      const h = (s) => createHash("sha256").update(s).digest("hex").slice(0, 12);
      const current = ws ? readSafe(join(ws, spec.path)) : null;
      const seeded = readSafe(join(seedDir, spec.seed));
      const same = current !== null && h(current) === h(seeded);
      return result(spec.path, same, same ? "" : `current=${current === null ? "null" : h(current)} vs seed=${h(seeded)}`);
    }
    case "jsonEqualsSeed": {
      let current; let expected; let note = "";
      try { current = JSON.parse(readSafe(ws && join(ws, spec.path)) ?? ""); } catch { note = "current unreadable/not JSON"; }
      try { expected = JSON.parse(readSafe(join(seedDir, spec.seed))); } catch { note += " seed unreadable"; }
      const same = current !== undefined && expected !== undefined && JSON.stringify(current) === JSON.stringify(expected);
      return result(spec.path, same, same ? "" : note ||
        `differs: ${JSON.stringify(current)?.slice(0, 120)} vs ${JSON.stringify(expected)?.slice(0, 120)}`);
    }
    case "nodeTest": {
      const got = ws ? await exec(["node", "--test"], ws, 180_000) : { code: -1, output: "no workspace" };
      const pass = (got.code === 0) === !!spec.ok;
      return result(spec.path ?? "", pass, pass ? `node --test exit ${got.code}` : `node --test exit ${got.code}\n${got.output.slice(-1000)}`);
    }
    case "fileSequence": {
      const content = ws ? readSafe(join(ws, spec.path)) : null;
      let pass = content !== null;
      let from = -1;
      if (pass) {
        for (const needle of spec.needles) {
          const at = content.indexOf(needle, from + 1);
          if (at < 0) { pass = false; break; }
          from = at;
        }
      }
      return result(spec.path, pass, pass ? "" : `sequence missing in ${spec.path} (needles out of order or absent)`);
    }
    case "fileNotContains": {
      const content = ws ? readSafe(join(ws, spec.path)) : null;
      const found = content === null ? [] : spec.needles.filter((n) => content.includes(n));
      return result(spec.path, content !== null && found.length === 0, found.length ? "present: " + found.join(" | ") : "");
    }
    case "containsAllLinesAndOnly": {
      const content = ws ? readSafe(join(ws, spec.path)) : null;
      const lines = content === null ? [] : content.split("\n").map((s) => s.trim()).filter(Boolean);
      const missing = spec.tokens.filter((t) => !lines.some((l) => l.includes(t)));
      const unexpected = content === null ? [] : lines.filter((l) => !spec.tokens.some((t) => l.includes(t)));
      const badTokens = (spec.antiTokens ?? []).filter((a) => content !== null && content.includes(a));
      const pass = content !== null && missing.length === 0 && unexpected.length === 0;
      return result(spec.path, pass, pass ? "" : [
        missing.length ? "missing: " + missing.join(" ‖ ") : "",
        unexpected.length ? "unexpected lines: " + unexpected.slice(0, 6).join(" ‖ ") : "",
        badTokens.length ? "antiTokens present: " + badTokens.join(" ‖ ") : "",
      ].filter(Boolean).join(" | "));
    }
    case "nodeExecOk": {
      const got = ws ? await exec(["node", spec.script], ws, 120_000) : { code: -1, output: "no workspace" };
      return result(spec.script, got.code === 0, got.code === 0 ? `exit ${got.code}` : `exit ${got.code}\n${got.output.slice(-800)}`);
    }
    case "command": {
      // Runs a command in the workspace and passes on exit 0. "{hidden}" in an argument is the
      // task's hidden/ folder (next to seed/), which is never copied into the workspace.
      const args = spec.args.map((arg) => arg.replaceAll("{hidden}", hiddenDir));
      const got = ws ? await exec(args, ws, 120_000) : { code: -1, output: "no workspace" };
      return result(spec.label, got.code === 0, got.code === 0 ? `exit ${got.code}` : `exit ${got.code}\n${got.output.slice(-800)}`);
    }
    default: return result(spec.kind, false, "not an outcome check");
  }
}
