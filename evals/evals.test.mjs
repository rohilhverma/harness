// The harness evals, as Vitest tests: one test per task (suite, listed in suites.txt), one trial each with
// sampling seed 1. A test passes when every step ran, every deterministic check passed and, with JUDGE=1,
// the judge passed every rubric criterion. Each test notes its hiccups and where its results are. After
// the run, results/summary.json lists every task's result.
// Run: npm --prefix ts/src/dependencies run evals   (add -- -t <name> for one task; JUDGE=1 for the judge)
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { RESULTS, Suite, SUITES } from "./driver.mjs";

const names = readFileSync(join(import.meta.dirname, "suites.txt"), "utf8").split("\n")
  .filter((line) => line && !line.startsWith("#"));
const summary = [];

for (const [index, name] of names.entries()) {
  const plan = JSON.parse(readFileSync(join(SUITES, name, "plan.json"), "utf8"));
  test(name, async ({ annotate }) => {
    const suite = new Suite(plan, index + 1);
    const verdict = await suite.run();
    const { judge } = suite.grades;
    const hiccups = Object.entries(verdict.hiccups).map(([kind, found]) => `${kind}×${found.count}`).join(", ");
    await annotate(`hiccups: ${hiccups || "none"}; results: ${suite.resDir}`);
    // What went wrong, so a failed test names the step, check or criterion instead of only "false".
    const problems = [
      ...verdict.steps.flatMap((step) => [
        ...(step.error ? [`step ${step.index + 1} (${step.label}): ${step.error}`] : []),
        ...step.checks.filter((check) => !check.ok && !check.soft)
          .map((check) => `step ${step.index + 1} (${step.label}): ${check.name}: ${check.detail.slice(0, 200)}`),
      ]),
      ...(judge.criteria ?? []).filter((c) => c.verdict === "fail").map((c) => `judge ${c.id}: ${c.reason}`),
    ];
    if (verdict.status !== "completed" && !problems.length) problems.push(verdict.status);
    summary.push({ task: name, passed: suite.grades.passed, status: verdict.status, seconds: Math.round(verdict.seconds),
      judge: judge.skipped ? "skipped" : `${judge.criteria.filter((c) => c.verdict === "pass").length}/${judge.criteria.length} passed`,
      problems });
    expect(problems).toEqual([]);
  });
}

afterAll(() => {
  if (!summary.length) return;
  writeFileSync(join(RESULTS, "summary.json"), JSON.stringify(summary, null, 2) + "\n");
  console.log("\nTask results:\n" + summary.map((row) =>
    `  ${row.passed ? "PASS" : "FAIL"}  ${row.task.padEnd(28)} judge ${row.judge.padEnd(10)} ${row.seconds}s` +
    row.problems.map((problem) => "\n        - " + problem.slice(0, 160)).join("")).join("\n"));
});
