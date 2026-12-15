#!/usr/bin/env node
// Checks the generated suites for mistakes in the suite itself, before a run blames the harness:
// a file the prompt names that is missing from the seed, while a seed file has a nearly identical
// name (suite 31 asked for spec/datum.md while the seed had spec/data.md).
//
// Usage: node evals/lint.mjs   (exit code 1 when any suite has a problem)

import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const SUITES = join(fileURLToPath(new URL(".", import.meta.url)), "suites");
const PATH = /(?<![\w./-])(?:[\w.-]+\/)*[\w-]+(?:\.[\w-]+)*\.(?:md|json|js|mjs|cjs|ts|py|html|css|txt|log|csv|toml|yaml|yml)\b/g;

function files(dir, root = dir) {
  if (!existsSync(dir)) return [];
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? files(path, root) : [relative(root, path)];
  });
}

function distance(a, b) {
  const row = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    let previous = row[0];
    row[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const current = row[j];
      row[j] = Math.min(row[j] + 1, row[j - 1] + 1, previous + (a[i - 1] === b[j - 1] ? 0 : 1));
      previous = current;
    }
  }
  return row[b.length];
}

let problems = 0;
for (const suite of readdirSync(SUITES).sort()) {
  const planPath = join(SUITES, suite, "plan.json");
  if (!existsSync(planPath)) continue;
  const plan = JSON.parse(readFileSync(planPath, "utf8"));
  const seed = files(join(SUITES, suite, "seed"));
  // Files the suite expects to exist only after a run (its checks name them) are not seed files.
  const made = new Set(plan.steps.flatMap((step) => (step.verify ?? []).map((check) => check.path).filter(Boolean)));
  for (const [index, step] of plan.steps.entries()) {
    for (const named of new Set(step.line?.match(PATH) ?? [])) {
      if (seed.includes(named) || made.has(named) || seed.some((file) => file.endsWith("/" + named))) continue;
      const near = seed.filter((file) => distance(file, named) <= 2);
      if (near.length) {
        problems++;
        console.log(`${suite} step ${index + 1}: the prompt names ${named}, which is not in the seed; the seed has ${near.join(", ")}`);
      }
    }
  }
}
console.log(problems ? `${problems} problem(s)` : "No suite problems found.");
process.exitCode = problems ? 1 : 0;
