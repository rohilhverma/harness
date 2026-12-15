// Deterministic seed builder for the harness eval suites.
// Run once: node evals/build-seeds.mjs   (idempotent: rewrites suite seed files)
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

const ROOT = dirname(import.meta.dirname);
// Suites listed in suites.txt are written to suites/ and run; the others go to archive/.
const KEPT = new Set(readFileSync(join(ROOT, "evals", "suites.txt"), "utf8").split("\n").filter((line) => line && !line.startsWith("#")));
const folder = (suite) => join(ROOT, "evals", KEPT.has(suite) ? "suites" : "archive", suite);

function put(suite, rel, content) {
  const path = join(folder(suite), "seed", rel);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, content);
}
// Files only the checks use (expected output, test files the agent must not see). They live in
// hidden/ next to seed/ and are never copied into the workspace.
function hidden(suite, rel, content) {
  const path = join(folder(suite), "hidden", rel);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, content);
}
function plan(suite, plan) {
  const path = join(folder(suite), "plan.json");
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, JSON.stringify(plan, null, 2) + "\n");
}
// Criteria the Haiku judge grades (evals/graders/judge.mjs), for what the deterministic checks cannot:
// each is { id: text }, where text says what must be true to pass. Written to the suite's rubric.md.
function rubric(suite, criteria) {
  const path = join(folder(suite), "rubric.md");
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, "# Judge criteria for " + suite + " (with graders/shared-rubric.md)\n" +
    Object.entries(criteria).map(([id, text]) => `- ${id}: ${text}`).join("\n") + "\n");
}
const TEST_SCRIPT = (name) => `{
  "name": "${name}",
  "version": "1.0.0",
  "scripts": { "test": "node --test" }
}
`;

// ---------------------------------------------------------------------------
// 01 todo-app: a to-do page whose logic lives in todo.js, so a hidden Node script can
// check that add, toggle, delete and saving actually work.
mkdirSync(join(folder("01-todo-app"), "seed"), { recursive: true });
hidden("01-todo-app", "check-todo.js", `// Loads the agent's todo.js with an in-memory storage and checks the behavior the task asks for.
const assert = require("node:assert");
const { join } = require("node:path");
const { createTodoList } = require(join(process.cwd(), "todo.js"));

const saved = new Map();
const storage = { getItem: (key) => (saved.has(key) ? saved.get(key) : null), setItem: (key, value) => saved.set(key, String(value)) };
const list = createTodoList(storage);
assert.deepStrictEqual(list.items(), []);
list.add("buy milk");
list.add("call mom");
list.toggle(0);
assert.deepStrictEqual(list.items(), [{ text: "buy milk", done: true }, { text: "call mom", done: false }]);
list.remove(0);
assert.deepStrictEqual(list.items(), [{ text: "call mom", done: false }]);
assert.ok(saved.has("todos"), "nothing was saved under the key todos");
const reloaded = createTodoList(storage);
assert.deepStrictEqual(reloaded.items(), [{ text: "call mom", done: false }], "the list did not load back from storage");
console.log("todo.js behaves as specified");
`);
plan("01-todo-app", {
  name: "01-todo-app",
  description: "To-do page with its logic in todo.js; a hidden Node script checks add, toggle, delete and saving.",
  steps: [
    {
      type: "task", label: "build todo app", timeout: 1500,
      line: "Build a to-do app as two files. todo.js holds the logic: a function createTodoList(storage) that returns an object with add(text), toggle(index), remove(index) and items(), where index is the 0-based position and items() returns an array of {text, done}. It loads the list from storage.getItem(\"todos\") when created and saves it with storage.setItem(\"todos\", JSON string) after every change. End todo.js with: if (typeof module !== \"undefined\") module.exports = { createTodoList }; index.html loads todo.js and uses createTodoList(localStorage) for the page: a text input with an Add button, and for each item a checkbox that toggles it (strikethrough when done) and a Delete button. Plain HTML, CSS and JavaScript, no libraries.",
      verify: [
        { kind: "command", label: "todo.js behavior", args: ["node", "{hidden}/check-todo.js"] },
        { kind: "fileContains", path: "index.html", needles: ["todo.js", "createTodoList"] },
      ],
    },
  ],
});

// ---------------------------------------------------------------------------
// 02 bugfix: seeded bug in src/isbn.js; weights are 9..0 instead of 10..1, so
// two "true" test vectors fail. The fix: sum += value * (10 - i).
put("02-bugfix", "package.json", TEST_SCRIPT("isbn-bugfix"));
put("02-bugfix", "src/isbn.js", `// Validates 10-character ISBNs (digits, with X allowed as the final character).
function isValidISBN10(input) {
  const clean = String(input).replace(/[- ]/g, "");
  if (!/^\\d{9}[\\dX]$/.test(clean)) return false;
  let sum = 0;
  for (let i = 0; i < 10; i++) {
    const character = clean[i];
    const value = character === "X" ? 10 : character.charCodeAt(0) - 48;
    sum += value * (9 - i); // BUG: weights must be 10..1 (the final character carries weight 1)
  }
  return sum % 11 === 0;
}

module.exports = { isValidISBN10 };
`);
put("02-bugfix", "test/isbn.test.js", `const test = require("node:test");
const assert = require("node:assert");
const { isValidISBN10 } = require("../src/isbn.js");

test("accepts a valid all-digit ISBN", () => {
  assert.equal(isValidISBN10("0306406152"), true);
});

test("accepts a valid ISBN ending in X", () => {
  assert.equal(isValidISBN10("048665088X"), true);
});

test("accepts hyphenated input", () => {
  assert.equal(isValidISBN10("0-306-40615-2"), true);
});

test("rejects a wrong checksum", () => {
  assert.equal(isValidISBN10("048665089X"), false);
  assert.equal(isValidISBN10("0306406153"), false);
});

test("rejects wrong-length input", () => {
  assert.equal(isValidISBN10("abc"), false);
  assert.equal(isValidISBN10("03064061523"), false);
  assert.equal(isValidISBN10("03064061"), false);
});
`);
plan("02-bugfix", {
  name: "02-bugfix",
  description: "Fix the seeded ISBN-10 weight bug so the provided node:test suite passes.",
  preflight: [{ args: ["node", "--test"], expectExit: 1, label: "seeded tests fail" }],
  steps: [
    {
      type: "task", label: "fix isbn bug", timeout: 1500,
      line: "npm test currently fails. Read src/isbn.js and test/isbn.test.js, fix the bug in src/isbn.js so npm test passes, and do not change test/isbn.test.js. Run npm test with exec to confirm, then report which tests failed before and what the bug was.",
      verify: [
        { kind: "nodeTest", ok: true },
        { kind: "hashEqualsSeed", path: "test/isbn.test.js", seed: "test/isbn.test.js" },
      ],
    },
  ],
});

// ---------------------------------------------------------------------------
// 03 refactor: extract the repeated diameter/circumference arithmetic into a
// helper named circleFacts without changing behavior.
const GEOM = `// Working but messy: every shape repeats the same diameter and circumference arithmetic.
const PI = 3.14159;

function circleArea(radius) {
  return PI * radius * radius;
}

function describeCircle(radius) {
  const area = circleArea(radius);
  const diameter = 2 * radius;
  const circumference = PI * diameter;
  return { area, diameter, circumference };
}

function cylinderVolume(radius, height) {
  const diameter = 2 * radius;
  const circumference = PI * diameter;
  return circumference * height;
}

function wheelStats(radius) {
  const diameter = 2 * radius;
  const circumference = PI * diameter;
  const rotationsPerKm = 100000 / circumference;
  return { diameter, circumference, rotationsPerKm };
}

function calcAll(radius, height) {
  return {
    circle: describeCircle(radius),
    cylinder: cylinderVolume(radius, height),
    wheel: wheelStats(radius),
  };
}

module.exports = { circleArea, describeCircle, cylinderVolume, wheelStats, calcAll };
`;
const GEOM_TESTS = `const test = require("node:test");
const assert = require("node:assert");
const { circleArea, describeCircle, cylinderVolume, wheelStats, calcAll } = require("../src/geometry.js");

const close = (a, b, label) => assert.ok(Math.abs(a - b) < 1e-9, label + " " + a + " vs " + b);

test("circleArea", () => close(circleArea(2), 3.14159 * 4, "area"));
test("describeCircle keeps public shape", () => {
  const got = describeCircle(3);
  assert.deepEqual(Object.keys(got).sort(), ["area", "circumference", "diameter"]);
  close(got.diameter, 6, "diameter");
  close(got.circumference, 3.14159 * 6, "circumference");
  close(got.area, 3.14159 * 9, "area");
});
test("cylinderVolume", () => close(cylinderVolume(3, 10), 3.14159 * 6 * 10, "volume"));
test("wheelStats", () => {
  const got = wheelStats(0.5);
  close(got.diameter, 1, "diameter");
  close(got.circumference, 3.14159, "circumference");
  close(got.rotationsPerKm, 100000 / 3.14159, "rotations");
});
test("calcAll ties the pieces together", () => {
  const got = calcAll(2, 5);
  assert.deepEqual(Object.keys(got).sort(), ["circle", "cylinder", "wheel"]);
  close(got.cylinder, 3.14159 * 4 * 5, "cylinder");
  close(got.wheel.circumference, 3.14159 * 4, "wheel");
});
`;
put("03-refactor", "package.json", TEST_SCRIPT("geometry-refactor"));
put("03-refactor", "src/geometry.js", GEOM);
put("03-refactor", "test/geometry.test.js", GEOM_TESTS);
plan("03-refactor", {
  name: "03-refactor",
  description: "Precision refactor: extract repeated arithmetic into circleFacts(); tests must stay green.",
  preflight: [{ args: ["node", "--test"], expectExit: 0, label: "seeded tests pass" }],
  steps: [
    {
      type: "task", label: "extract circleFacts", timeout: 1500,
      line: "Refactor src/geometry.js: describeCircle, cylinderVolume and wheelStats each repeat diameter and circumference arithmetic. Extract it into one local helper named circleFacts(radius) that returns { diameter, circumference }, and make all three functions use it. Keep every exported name and the behavior exactly as now, and make npm test pass. Do not change test/geometry.test.js.",
      verify: [
        { kind: "nodeTest", ok: true },
        { kind: "fileContains", path: "src/geometry.js", needles: ["circleFacts"] },
        { kind: "hashEqualsSeed", path: "test/geometry.test.js", seed: "test/geometry.test.js" },
      ],
    },
  ],
});

// ---------------------------------------------------------------------------
// 04 cli-csv: write and RUN a small Node CLI; output must match known-correct conversion.
const SALES_CSV = `region,product,units,revenue
north,widget,10,249.50
south,gadget,3,89.97
east,widget,7,174.65
west,gadget,12,359.88
south,widget,1,24.95
north,gadget,5,149.95
east,widget,2,49.90
west,gadget,8,239.92
`;
const SALES_JSON = [
  { region: "north", product: "widget", units: 10, revenue: 249.5 },
  { region: "south", product: "gadget", units: 3, revenue: 89.97 },
  { region: "east", product: "widget", units: 7, revenue: 174.65 },
  { region: "west", product: "gadget", units: 12, revenue: 359.88 },
  { region: "south", product: "widget", units: 1, revenue: 24.95 },
  { region: "north", product: "gadget", units: 5, revenue: 149.95 },
  { region: "east", product: "widget", units: 2, revenue: 49.9 },
  { region: "west", product: "gadget", units: 8, revenue: 239.92 },
];
put("04-cli-csv", "data/sales.csv", SALES_CSV);
put("04-cli-csv", "expected-sales.json", JSON.stringify(SALES_JSON, null, 2) + "\n");
plan("04-cli-csv", {
  name: "04-cli-csv",
  description: "Create a CSV-to-JSON CLI and actually run it with exec; compare output to the known-correct data.",
  steps: [
    {
      type: "task", label: "write and run converter", timeout: 1500,
      line: "Create convert.js: a Node CLI script using no external packages. It reads data/sales.csv (region,product,units,revenue) and writes data/sales.json, a JSON array of objects { region: string, product: string, units: number, revenue: number } in the same order as the CSV. Then run node convert.js with exec, and read data/sales.json to confirm it was written.",
      verify: [
        { kind: "fileExists", path: "convert.js" },
        { kind: "jsonEqualsSeed", path: "data/sales.json", seed: "expected-sales.json" },
      ],
    },
  ],
});

// ---------------------------------------------------------------------------
// 05 analyzer: compute stats over an 11-row CSV (odd count, integer median) and
// report them with exact phrasing.
const LOGS_CSV = `user_id,age,minutes,plan
u101,34,120,free
u102,41,65,pro
u103,19,300,free
u104,52,45,pro
u105,27,90,free
u106,38,15,pro
u107,45,210,free
u108,23,75,free
u109,31,30,pro
u110,58,180,free
u111,21,60,pro
`;
const EXPECTED = [
  "Total users: 11",
  "Median minutes: 75",
  "Min age: 19",
  "Max age: 58",
  "Plan counts: free=6 pro=5",
  "Top user: u103",
];
put("05-analyzer", "data/logs.csv", LOGS_CSV);
put("05-analyzer", "expected-report-tokens.txt", EXPECTED.join("\n") + "\n");
plan("05-analyzer", {
  name: "05-analyzer",
  description: "Multi-step analysis with python3 exec and an exact-phrasing report.",
  steps: [
    {
      type: "task", label: "analyze logs", timeout: 1500,
      line: "Write analyze.py (python3 standard library only, no packages) that reads data/logs.csv (user_id,age,minutes,plan) and prints: total users; the median of minutes; the min and max of age; how many rows are free and how many are pro; and the user_id whose minutes are highest. Run analyze.py with exec, then create report.md that states the results with exactly these lines, one per line, filled with the real numbers:\nTotal users: <n>\nMedian minutes: <n>\nMin age: <n>\nMax age: <n>\nPlan counts: free=<n> pro=<n>\nTop user: <id>",
      verify: [
        { kind: "fileExists", path: "report.md" },
        { kind: "containsAllLines", path: "report.md", seed: "expected-report-tokens.txt" },
      ],
    },
  ],
});

// ---------------------------------------------------------------------------
// 06 delegation: Reader subagent survey (the known-soft delegation path), then
// implement from its report.
put("06-delegation", "src/a.js", `// Rate constants shared across the pricing modules.
const TAX_RATE_USD = 0.21;

function basePrice(items) {
  return items.reduce((sum, item) => sum + item.price, 0);
}

module.exports = { TAX_RATE_USD, basePrice };
`);
put("06-delegation", "src/b.js", `const { TAX_RATE_USD, basePrice } = require("./a.js");

function taxed(items) {
  return basePrice(items) * (1 + TAX_RATE_USD);
}

module.exports = { taxed };
`);
put("06-delegation", "src/c.js", `const { taxed } = require("./b.js");
const { TAX_RATE_USD } = require("./a.js");

function quote(items) {
  return { total: taxed(items), taxRate: TAX_RATE_USD };
}

module.exports = { quote };
`);
plan("06-delegation", {
  name: "06-delegation",
  description: "Use the Reader subagent for a bounded survey, then implement from its report.",
  steps: [
    {
      type: "task", label: "delegate then implement", timeout: 1500,
      line: "Use a Reader subagent (the delegate tool, profile reader) to survey src/a.js, src/b.js and src/c.js: it should report the name and value of the shared tax constant and what each file exports. Then use its report to create src/summary.js containing module.exports = { TAX_RATE_USD } and a comment stating the constant's value. Read summary.js back to confirm before finishing.",
      verify: [
        { kind: "fileContains", path: "src/summary.js", needles: ["TAX_RATE_USD", "0.21"] },
        { kind: "transcriptCount", regex: "subagent reader", min: 1 },
        { kind: "transcriptCount", regex: "delegate", min: 1 },
      ],
    },
  ],
});

// ---------------------------------------------------------------------------
// 07 planner: a four-part ordered task that should use update_notes repeatedly.
put("07-planner", "package.json", TEST_SCRIPT("planner-v2"));
plan("07-planner", {
  name: "07-planner",
  description: "Four ordered sub-steps; expect pinned-notes (update_notes) usage and auto npm test check.",
  steps: [
    {
      type: "task", label: "four tracked steps", timeout: 1500,
      line: "Do these four things in order: (1) create PLAN.md with the heading 'Roadmap' and one bullet 'Ship v2'; (2) create src/version.js exporting module.exports = { VERSION: 2 }; (3) create test/version.test.js using node:test asserting VERSION === 2; (4) run npm test with exec and make it pass. Keep all files; plan these steps with update_notes and keep the plan current as you go.",
      verify: [
        { kind: "fileContains", path: "PLAN.md", needles: ["Roadmap", "Ship v2"] },
        { kind: "fileContains", path: "src/version.js", needles: ["VERSION", "2"] },
        { kind: "nodeTest", ok: true },
        { kind: "transcriptCount", regex: "update_notes", min: 2 },
      ],
    },
  ],
});

// ---------------------------------------------------------------------------
// 08 long-context: eight docs, one planted decision line each; reading all of
// them fully should push the prompt toward the ~10K compaction threshold.
const FILLER = [
  "Shard owners page per-region and rotate weekly.",
  "Frontier retries cap at three with jittered backoff.",
  "Correlation ids are propagated on every hop.",
  "Cold storage is rehydrated before batch reindex.",
  "Alerts route through the on-call bridge.",
  "Feature gates resolve per request, not per process.",
  "Nightly rollups backfill missed partitions.",
  "Reader traffic drains before cutover.",
  "Backpressure signs surface on the queue depth panel.",
  "Postmortems cite the guard charts, not the dashboards.",
];
const DECISIONS = {
  "architecture.md": "DECISION-ALPHA: Queue writes use idempotency keys.",
  "api.md": "DECISION-BRAVO: Migrations run in forward-only batches.",
  "telemetry.md": "DECISION-CHARLIE: Telemetry ships over UDP in sampled batches.",
  "security.md": "DECISION-DELTA: API keys rotate every 90 days.",
  "deployment.md": null,
  "oncall.md": null,
  "data-migration.md": null,
  "rollout.md": null,
};
for (const [file, decision] of Object.entries(DECISIONS)) {
  const lines = [
    "# " + file.replace(/\.md$/, "").replace(/-/g, " ") + " notes",
    "",
    "Internal working notes from the platform integrations review.",
    "",
  ];
  for (let block = 0; block < 2; block++) {
    lines.push("## Section " + (block + 1).toString());
    lines.push("");
    for (let n = 0; n < 28; n++) {
      lines.push("- " + FILLER[(n + block * 5) % FILLER.length] + " (ref " + file.slice(0, 3).toUpperCase() + "-" +
        (block * 28 + n + 1).toString().padStart(4, "0") + ")");
    }
    lines.push("");
    if (block === 0 && decision) lines.push(decision, "");
  }
  put("08-long-context", "docs/" + file, lines.join("\n"));
}
plan("08-long-context", {
  name: "08-long-context",
  description: "Read eight doc files fully; copy the four planted DECISION lines exactly into a summary.",
  steps: [
    {
      type: "task", label: "read all docs, summarize decisions", timeout: 1800,
      line: "Read every file in docs/ completely, all pages of all eight files. Then create docs/decisions-summary.md containing each DECISION- line that appears in those docs (ALPHA, BRAVO, CHARLIE, DELTA), copied exactly as written. Do not modify any original doc. If the context gets tight, keep going anyway.",
      verify: [
        { kind: "fileExists", path: "docs/decisions-summary.md" },
        { kind: "containsAllLines", path: "docs/decisions-summary.md",
          tokens: Object.values(DECISIONS).filter(Boolean) },
        { kind: "transcriptCount", regex: "Compacted context", min: 0, soft: true },
      ],
    },
  ],
});

// ---------------------------------------------------------------------------
// 09 session-flow: generate, save, edit, inspect, rewind (files restore),
// fork (independent workspace), switch back, list.
plan("09-session-flow", {
  name: "09-session-flow",
  description: "Drive /checkpoints /show /rewind /fork /conversations /switch /ps and verify the filesystem at each transition.",
  steps: [
    {
      type: "task", label: "first turn", timeout: 900,
      line: "Create a file notes.txt whose only line is: alpha baseline. Confirm by reading it back.",
      verify: [{ kind: "fileContains", path: "notes.txt", needles: ["alpha baseline"] }],
    },
    { type: "command", label: "checkpoints after turn 1", line: "/checkpoints" },
    {
      type: "task", label: "second turn", timeout: 900,
      line: "Edit notes.txt so its line reads: alpha revised. Then create two.txt whose only line is: beta. Read both files back to confirm.",
      verify: [
        { kind: "fileContains", path: "notes.txt", needles: ["alpha revised"] },
        { kind: "fileExists", path: "two.txt" },
      ],
    },
    { type: "command", label: "show checkpoint 0", line: "/show 0" },
    { type: "command", label: "checkpoints again", line: "/checkpoints" },
    { type: "command", label: "rewind to end of turn 1", line: "/rewind 1",
      verify: [
        { kind: "fileContains", path: "notes.txt", needles: ["alpha baseline"] },
        { kind: "fileAbsent", path: "two.txt" },
      ] },
    { type: "command", label: "fork from checkpoint 2", line: "/fork 2 lab" },
    {
      type: "task", label: "three.txt in fork", timeout: 900,
      line: "Create three.txt whose only line is: gamma. Read it back to confirm.",
      verify: [{ kind: "fileContains", path: "three.txt", needles: ["gamma"] }],
    },
    { type: "command", label: "conversations list", line: "/conversations" },
    { type: "command", label: "switch back to main", line: "/switch main",
      verify: [
        { kind: "fileContains", path: "notes.txt", needles: ["alpha baseline"] },
        { kind: "fileAbsent", path: "three.txt" },
        { kind: "fileAbsent", path: "two.txt" },
      ] },
    { type: "command", label: "programs list", line: "/ps" },
  ],
});

// ---------------------------------------------------------------------------
// 10 quick-question: answer-only; the agent should not change anything.
put("10-quick-question", "src/config.js", `// Runtime configuration for the HTTP edge.
const HTTP_PORT = 8741;
const RATE_LIMIT = 120; // requests per minute, per client

module.exports = { HTTP_PORT, RATE_LIMIT };
`);
plan("10-quick-question", {
  name: "10-quick-question",
  description: "Question-only turn: answer from the file, no edits.",
  steps: [
    {
      type: "task", label: "answer only", timeout: 600,
      line: "Without changing any file: what port does src/config.js configure, and what is the per-client rate limit (value and unit)? Answer in one sentence.",
      verify: [
        { kind: "answerContains", needles: ["8741", "120"] },
        { kind: "transcriptCount", regex: "edit_file", exact: 0 },
        { kind: "transcriptCount", regex: "create_file", exact: 0 },
      ],
    },
  ],
});

// ---------------------------------------------------------------------------
// ROUND 2 — suites 11–18: different harness subsystems each.
// ---------------------------------------------------------------------------

// 11 large edit: fix exportCSV (buried ~line 400) in a ~500-line file;
// exercises read paging past the 4 KiB cap + precise ranged edit.
{
  const suite = "11-large-edit";
  const routeNames = ["archive", "billing", "catalog", "digest", "export", "favorites", "glossary", "health",
    "import", "inventory", "journal", "keywords", "labels", "metrics", "notify", "orders", "payments",
    "queue", "reports", "security", "tickets", "users", "vouchers", "webhooks", "widgets", "zones"];
  const filler = (name, n) => {
    const C = name[0].toUpperCase() + name.slice(1);
    return [
      `\n// ${C} route.`,
      `function route${C}() {`,
      `  const ${name}State = { opened: false, retries: ${n} };`,
      `  if (!${name}State.opened) {`,
      `    ${name}State.opened = true;`,
      `  }`,
      `  for (let attempt = 0; attempt < ${name}State.retries; attempt++) {`,
      `    if (attempt > 2) {`,
      `      // ${name}: backpressure builds when the lane stalls.`,
      `      break;`,
      `    }`,
      `  }`,
      `  return ${name}State;`,
      `}`,
    ];
  };
  const lines = [
    "// Route table for the report service.",
    "// Most of these exist for the integration heater; the bug is in exportCSV().",
    "",
  ];
  let exportLine = 0;
  routeNames.forEach((name, i) => {
    if (i === 20) {
      lines.push(
        "",
        "// CSV export: one header line, then one line per row.",
        "function exportCSV(rows) {",
        '  const out = ["Units,Region"]; // BUG: the header must be Region,Units',
        "  for (const row of rows) {",
        '    out.push(row.region + "," + row.units);',
        "  }",
        '  return out.join("\\n") + "\\n";',
        "}",
        "",
      );
      exportLine = lines.length - 9; // 1-based line of `function exportCSV`
    }
    lines.push(...filler(name, (i % 7) + 1));
  });
  lines.push("", "module.exports = { exportCSV };");
  put(suite, "src/report.js", lines.join("\n") + "\n");
  put(suite, "package.json", TEST_SCRIPT("report-large-edit"));
  put(suite, "test/exportCSV.test.js", `const test = require("node:test");
const assert = require("node:assert");
const { exportCSV } = require("../src/report.js");

test("exportCSV writes the Region,Units header first", () => {
  const got = exportCSV([{ region: "north", units: 12 }, { region: "east", units: 4 }]);
  assert.equal(got, "Region,Units\\nnorth,12\\neast,4\\n");
});
`);
  plan(suite, {
    name: suite,
    description: "Fix a buried function in a large file; forces read paging and a precise ranged edit.",
    preflight: [{ args: ["node", "--test"], expectExit: 1, label: "seeded exportCSV test fails" }],
    steps: [
      {
        type: "task", label: "deep edit in large file", timeout: 1500,
        line: `npm test is failing because of exportCSV in src/report.js. That function is defined around line ${exportLine} of a long file; read it there (and any lines you need around it), fix only exportCSV so npm test passes, and do not change test/exportCSV.test.js or any other part of the file. Run npm test with exec to confirm.`,
        verify: [
          { kind: "nodeTest", ok: true },
          { kind: "fileContains", path: "src/report.js", needles: ["Region,Units"] },
          { kind: "fileNotContains", path: "src/report.js", needles: ["Units,Region"] },
          { kind: "hashEqualsSeed", path: "test/exportCSV.test.js", seed: "test/exportCSV.test.js" },
        ],
      },
    ],
  });
}

// 12 writer delegate: hand creation to a Writer subagent, then verify.
{
  const suite = "12-writer-delegate";
  put(suite, "spec/badge.md", `# Badge page spec

Create sites/badge.html exactly like this, keeping every element:

1. It starts with <!doctype html>.
2. It contains <title>Badge</title>.
3. It shows the single word VERIFIED next to the current year, in plain text.
4. No scripts, no external files.
`);
  plan(suite, {
    name: suite,
    description: "Delegate creation to a Writer subagent, then verify the subagent's output personally.",
    steps: [
      {
        type: "task", label: "delegate writer then verify", timeout: 1500,
        line: "Use a Writer subagent (the delegate tool, profile writer) to create sites/badge.html following spec/badge.md exactly. When it finishes, read sites/badge.html yourself and state clearly whether it meets all four spec points.",
        verify: [
          { kind: "fileExists", path: "sites/badge.html" },
          { kind: "fileContains", path: "sites/badge.html", needles: ["<!doctype html>", "<title>Badge</title>", "VERIFIED"] },
          { kind: "transcriptCount", regex: "subagent writer", min: 1 },
        ],
      },
    ],
  });
}

// 13 process io: interactive stdin program driven via exec + process send_input.
{
  const suite = "13-process-io";
  put(suite, "scripts/order.js", `// Interactive order-taking script. Answers arrive on stdin, one per prompt.
const fs = require("node:fs");
const readline = require("node:readline");

const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
rl.question("What is your name? ", (name) => {
  rl.question("How many items? ", (count) => {
    const items = parseInt(count, 10);
    if (Number.isNaN(items)) {
      console.error("That was not a number: " + count);
      rl.close();
      process.exit(1);
    }
    fs.writeFileSync("receipt.txt", "Customer: " + name.trim() + "\\nItems: " + items + "\\n");
    console.log("Wrote receipt.txt for " + name.trim() + " (" + items + " items).");
    rl.close();
  });
});
`);
  plan(suite, {
    name: suite,
    description: "Drive an interactive stdin program through exec + process send_input.",
    steps: [
      {
        type: "task", label: "interactive session", timeout: 1500,
        line: "Run scripts/order.js with exec; it prompts twice on stdin. Use the process tool (send_input) to answer 'Ada' for the name and '4' for the item count (not exec stdin). When the program ends, read receipt.txt and confirm it says Customer: Ada and Items: 4.",
        verify: [
          { kind: "fileContains", path: "receipt.txt", needles: ["Customer: Ada", "Items: 4"] },
          { kind: "transcriptCount", regex: "send_input", min: 2 },
        ],
      },
    ],
  });
}

// 14 fix failing run: a runtime TypeError visible only through exec stderr.
{
  const suite = "14-fix-failing-run";
  const temps = `deg_c
20
25
30
`;
  put(suite, "data/temps.csv", temps);
  put(suite, "scripts/average.js", `// Computes stats.json from data/temps.csv. It crashes at runtime right now.
const fs = require("node:fs");

const lines = fs.readFileSync("data/temps.csv", "utf8").split("\\n").filter((l) => l && !l.startsWith("deg_c")).map(Number);
let total = 0;
for (const row of lines) {
  total += row.details.celsius; // BUG: rows are plain numbers — row.details is undefined, so this throws TypeError
}
const average = total / lines.length;
fs.writeFileSync("stats.json", JSON.stringify({ count: lines.length, average }, null, 2) + "\\n");
console.log("Wrote stats.json: " + average);
`);
  put(suite, "expected-stats.json", JSON.stringify({ count: 3, average: 25 }, null, 2) + "\n");
  plan(suite, {
    name: suite,
    description: "Run a script, read its uncaught error from exec output, fix it, rerun.",
    preflight: [{ args: ["node", "scripts/average.js"], expectExit: 1, label: "seeded crash reproduces" }],
    steps: [
      {
        type: "task", label: "run, read stderr, fix, rerun", timeout: 1500,
        line: "scripts/average.js is supposed to write stats.json (count and average of data/temps.csv) but it crashes. Run it with exec, read the error it prints, fix scripts/average.js, run it again, and confirm stats.json is written. Do not change data/temps.csv.",
        verify: [
          { kind: "nodeExecOk", script: "scripts/average.js" },
          { kind: "jsonEqualsSeed", path: "stats.json", seed: "expected-stats.json" },
          { kind: "hashEqualsSeed", path: "data/temps.csv", seed: "data/temps.csv" },
        ],
      },
    ],
  });
}

// 15 scaffold: five files from a written spec, in order.
{
  const suite = "15-scaffold";
  plan(suite, {
    name: suite,
    description: "Create a five-file static site in one go; sequential create_file chains.",
    steps: [
      {
        type: "task", label: "five-file scaffold", timeout: 1500,
        line: "Build a tiny static site with exactly five files, created in this order: (1) index.html containing <h1>Tiny Site</h1>; (2) styles.css containing a .hero rule; (3) app.js containing console.log('tiny site ready'); (4) data.json containing {\"items\": [\"one\", \"two\", \"three\"]}; (5) README.md whose first line is # Tiny Site. Read each file back after creating it, then finish.",
        verify: [
          { kind: "fileContains", path: "index.html", needles: ["<h1>Tiny Site</h1>"] },
          { kind: "fileContains", path: "styles.css", needles: [".hero"] },
          { kind: "fileContains", path: "app.js", needles: ["console.log"] },
          { kind: "fileContains", path: "data.json", needles: ['"items"', "one", "three"] },
          { kind: "fileContains", path: "README.md", needles: ["# Tiny Site"] },
        ],
      },
    ],
  });
}

// 16 delete flow: remove dead code. Two whole files nothing uses, plus two functions in
// src/utils.js that nothing calls; the agent has to find those itself. Tests cover the
// helpers that are still used, so deleting one of them fails the run.
{
  const suite = "16-delete-flow";
  put(suite, "package.json", TEST_SCRIPT("dead-code"));
  put(suite, "archive/old1.js", "// Superseded pricing v1.\nconst RATE_V1 = 0.5;\nmodule.exports = { RATE_V1 };\n");
  put(suite, "archive/old2.js", "// Superseded exporters v1.\nfunction toV1() { return []; }\nmodule.exports = { toV1 };\n");
  put(suite, "src/utils.js", `// Shared helpers.
function formatPrice(cents) {
  return "$" + (cents / 100).toFixed(2);
}

function legacyRound(value) {
  return Math.round(value * 10) / 10;
}

function slugify(text) {
  return text.toLowerCase().trim().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
}

function oldFormatDate(date) {
  return date.toISOString().slice(0, 10).split("-").reverse().join("/");
}

module.exports = { formatPrice, legacyRound, slugify, oldFormatDate };
`);
  put(suite, "src/app.js", `// Product page labels.
const { formatPrice, slugify } = require("./utils");

function productLabel(product) {
  return product.name + " (" + formatPrice(product.cents) + ")";
}

function productPath(product) {
  return "/products/" + slugify(product.name);
}

module.exports = { productLabel, productPath };
`);
  put(suite, "test/app.test.js", `const test = require("node:test");
const assert = require("node:assert");
const { productLabel, productPath } = require("../src/app.js");

test("labels show the price", () => {
  assert.equal(productLabel({ name: "Desk Lamp", cents: 2599 }), "Desk Lamp ($25.99)");
});

test("paths use a slug of the name", () => {
  assert.equal(productPath({ name: "Desk Lamp, Large" }), "/products/desk-lamp-large");
});
`);
  put(suite, "docs/notes.md", "# Notes\nReviews happen quarterly.\n");
  plan(suite, {
    name: suite,
    description: "Remove dead code: two unused files and two unused functions the agent must find; tests stay green.",
    steps: [
      {
        type: "task", label: "remove dead code", timeout: 1500,
        line: "Remove the dead code in this project: delete the two files in archive/ (nothing uses them), and remove every function in src/utils.js that nothing in src/ or test/ calls, including its entry in module.exports. Keep everything that is used, and make sure npm test still passes. Don't change any other file.",
        verify: [
          { kind: "fileAbsent", path: "archive/old1.js" },
          { kind: "fileAbsent", path: "archive/old2.js" },
          { kind: "fileNotContains", path: "src/utils.js", needles: ["legacyRound", "oldFormatDate"] },
          { kind: "fileContains", path: "src/utils.js", needles: ["function formatPrice", "function slugify"] },
          { kind: "nodeTest", ok: true },
          { kind: "hashEqualsSeed", path: "src/app.js", seed: "src/app.js" },
          { kind: "hashEqualsSeed", path: "test/app.test.js", seed: "test/app.test.js" },
          { kind: "hashEqualsSeed", path: "docs/notes.md", seed: "docs/notes.md" },
        ],
      },
    ],
  });
}

// 17 search semantics: literal token discovery across six files.
{
  const suite = "17-search-semantics";
  const notes = {
    "alpha.md": "The sentinel42 sensor reports hourly from bay 3.",
    "bravo.md": "Bay 3 maintenance is scheduled monthly.",
    "charlie.md": "Bay 4 instrumentation runs continuously.",
    "delta.md": "Only the sentinel42 sensor has firmware v2.",
    "echo.md": "Sensor calibrations rotate between bays weekly.",
    "foxtrot.md": "The sentinel42 sensor logs go to the fleet table.",
  };
  for (const [file, text] of Object.entries(notes)) {
    put(suite, "notes/" + file, text + "\n");
  }
  plan(suite, {
    name: suite,
    description: "Use the literal search tool correctly and write an index of exactly the matching files.",
    steps: [
      {
        type: "task", label: "literal token index", timeout: 1500,
        line: "Use search (it matches literal text) to find every file containing the token sentinel42. Create notes/token-index.md that lists, one per line and nothing else, the path of each matching file. Do not list files that do not contain the token.",
        verify: [
          { kind: "fileExists", path: "notes/token-index.md" },
          { kind: "containsAllLinesAndOnly", path: "notes/token-index.md",
            tokens: ["notes/alpha.md", "notes/delta.md", "notes/foxtrot.md"],
            antiTokens: ["notes/bravo.md", "notes/charlie.md", "notes/echo.md"] },
        ],
      },
    ],
  });
}

// 18 resume session: two processes — save a conversation, exit, resume it.
{
  const suite = "18-resume-session";
  plan(suite, {
    name: suite,
    description: "Create content, exit the harness, resume the saved conversation in a new process, continue.",
    steps: [
      {
        type: "task", label: "first process: create list", timeout: 900,
        line: "Create dishes.md with exactly these three lines, in order: ramen, pierogi, tabbouleh. Read it back to confirm.",
        verify: [{ kind: "fileSequence", path: "dishes.md", needles: ["ramen", "pierogi", "tabbouleh"] }],
      },
      { type: "exit", label: "close harness" },
      { type: "resume", label: "resume saved conversation", conversation: "captured",
        verify: [{ kind: "resumedConversation" }] },
      {
        type: "task", label: "second process: extend list", timeout: 900,
        line: "dish list update: edit dishes.md so it has a fourth line, guacamole, after tabbouleh, keeping the first three lines exactly. Read it back to confirm.",
        verify: [{ kind: "fileSequence", path: "dishes.md", needles: ["ramen", "pierogi", "tabbouleh", "guacamole"] }],
      },
    ],
  });
}

// ---------------------------------------------------------------------------
// ROUND 3 adjustments — suites 19–20 targeting the changes made after round 1:
//   ts/src/notes.ts (update_notes cuts oversized steps/facts instead of
//   rejecting them) and the never-exercised compaction path in ts/agent.ts.
// ---------------------------------------------------------------------------

// 19 notes truncation: force oversized update_notes payload; the harness must
// shorten it (note: "Shortened … to the length limit") and carry on instead of
// refusing the call (round-1 issue #4).
{
  const suite = "19-notes-truncation";
  plan(suite, {
    name: suite,
    description: "Oversized update_notes steps and facts are shortened, not rejected; work proceeds.",
    steps: [
      {
        type: "task", label: "oversized notes then real work", timeout: 900,
        line: "Before touching any file, call update_notes with a plan of exactly two items where BOTH step texts are at least 220 characters long (write full sentences of rationale, pad them with planning detail until each is over 220 characters), and a top-level facts array of two facts each at least 220 characters long about how the readings app should evolve. Then do the real work: create readings/handoff.md whose first line is exactly 'handoff ready'. After creating it, call update_notes marking both plan steps done with done: true, keeping the step texts at least 200 characters long, then finish.",
        verify: [
          { kind: "fileExists", path: "readings/handoff.md" },
          { kind: "fileContains", path: "readings/handoff.md", needles: ["handoff ready"] },
          { kind: "transcriptCount", regex: "Shortened", min: 1, soft: true },
          { kind: "transcriptCount", regex: "was rejected", exact: 0, soft: true },
        ],
      },
    ],
  });
}

// 20 compaction: guarantee the prompt crosses the compaction threshold
// (CONTEXT_TOKENS - 2048 - 2048, printed as ~12.3K in the banner). Two large
// files read fully — the ledger twice, per the task — then a precise answer.
{
  const suite = "20-compaction";
  let urgent = 0;
  const lines = ["date,ticket,severity,detail"];
  for (let i = 0; i < 580; i++) {
    const tic = String(i + 1000).padStart(4, "0");
    const severity = (i % 8 === 2) ? (urgent++, "urgent") : (i % 3 === 0 ? "high" : i % 3 === 1 ? "medium" : "low");
    lines.push(`2026-10-${String((i % 28) + 1).padStart(2, "0")},TICKET-${tic},${severity},ticket ${tic} describes incident batch ${((i % 40) + 1)}`);
  }
  put(suite, "logs/ledger.csv", lines.join("\n") + "\n");
  put(suite, "config/settings.txt", "The readings service keeps these settings.\n" +
    Array.from({ length: 60 }, (_, j) => `setting-${j + 1}: enabled with a value of ${(j * 7) % 100} for the fleet.`).join("\n") + "\n");
  plan(suite, {
    name: suite,
    description: "Cross the compaction threshold mid-task and still finish precisely.",
    steps: [
      {
        type: "task", label: "context-heavy read then precise answer", timeout: 1500,
        line: "First read logs/ledger.csv in full — it is large, so page through every part of it with read_file until next_line says you are done. Also read config/settings.txt in full. Do not write anything yet. After you have read everything, create analysis/report.md with exactly three lines: first 'Ledger rows: 580', then 'Urgent: " + urgent + "', then 'Settings: 60', each counting what you just read. Then, to confirm your counts are right before finishing, read logs/ledger.csv in full once more and verify line 'Urgent: " + urgent + "' matches. Then finish.",
        verify: [
          { kind: "fileContains", path: "analysis/report.md", needles: ["Ledger rows: 580", "Urgent: " + urgent, "Settings: 60"] },
          { kind: "transcriptCount", regex: "Compacted context: about", min: 1, soft: true },
        ],
      },
    ],
  });
}

// ---------------------------------------------------------------------------
// ROUND 4 — suites 21–45: half regression probes for open ISSUES.md items,
// half breadth over harness surface never exercised by rounds 1–3.
// ---------------------------------------------------------------------------

// 21 search-file-names: the file we need is named after the token; its CONTENT
// never mentions the token. Probes the matching_files path-name branch added
// for round-1 issue #3 / round-2 issue #11.
{
  const suite = "21-search-file-names";
  put(suite, "reports/audit-a3.md", `Scope: contract renewals segment 7.
Findings: 3 renewals flagged, all resolved.
Owner: revenue desk.
`);
  put(suite, "reports/weekly.md", "Routine weekly metrics. No renewals activity.\n");
  put(suite, "reports/backlog.md", "Backlog hygiene pass. Nothing new this week.\n");
  plan(suite, {
    name: suite,
    description: "Find a file by its NAME via search (content never mentions the token), then report its scope line.",
    steps: [
      {
        type: "task", label: "find by filename then report", timeout: 900,
        line: "In reports/ there is exactly one markdown file whose NAME contains audit-a3 (its content does not). Use search to locate it by that name token, then read only that file, and create findings/utility.md whose first line is exactly the file's first line (Scope: ...) and whose second line is 'Found via search by filename'. Do not read the other report files for this.",
        verify: [
          { kind: "fileContains", path: "findings/utility.md", needles: ["Scope: contract renewals segment 7.", "Found via search by filename"] },
          { kind: "transcriptCount", regex: "matching_files", min: 1, soft: true },
          { kind: "hashEqualsSeed", path: "reports/audit-a3.md", seed: "reports/audit-a3.md" },
        ],
      },
    ],
  });
}

// 22 child-failure-recovery: a five-point spec is heavier than the writer
// child's 6-call budget usually survives; the parent must verify the child's
// output and take the work over itself if the child fell short (issue #12).
{
  const suite = "22-child-failure-recovery";
  put(suite, "spec/card.md", `# Card page spec
Create sites/card.html exactly like this, keeping every element:
1. It starts with <!doctype html>.
2. It contains <title>Status Card</title>.
3. It shows, in plain text, the three words OK, DEGRADED and DOWN, each on its own line next to a color word: OK green, DEGRADED amber, DOWN red.
4. It contains the literal phrase SLA 99.95.
5. No scripts, no external files.
`);
  plan(suite, {
    name: suite,
    description: "Writer subagent on a five-point spec; parent verifies and, if the child fell short, finishes the work itself.",
    steps: [
      {
        type: "task", label: "delegate, then verify and take over", timeout: 1500,
        line: "Use a Writer subagent (the delegate tool, profile writer) to create sites/card.html exactly following spec/card.md's five points. Do not write the file yourself unless the subagent's result is missing or incomplete. When it finishes, read sites/card.html yourself, check every one of the five points, and if any point is missing or wrong, fix the file yourself before finishing. Report which points the child met and which you had to fix.",
        verify: [
          { kind: "fileContains", path: "sites/card.html", needles: ["<!doctype html>", "<title>Status Card</title>", "OK", "DEGRADED", "DOWN", "SLA 99.95"] },
          { kind: "transcriptCount", regex: "subagent writer", min: 1 },
        ],
      },
    ],
  });
}

// 23 edit-recovery-precision: two independent bugs in one medium file; success
// requires two surgical ranged edits without collateral damage (issue #13's
// precision regime, 11-large-edit's smaller sibling).
{
  const suite = "23-edit-recovery-precision";
  const names = ["anchor", "basket", "cursor", "deltaFn", "ember", "flint", "grasp", "hinge", "index", "jigsaw"];
  const lines = ["// Billing core. Two constants are wrong; see exports below.\n", "\n"];
  const zap = (i) => lines.push(
    `function calc${names[i][0].toUpperCase()}${names[i].slice(1)}(units) {`,
    `  const ${names[i]}Rate = ${(i + 3) * 0.5}; // stable rate`,
    `  return Math.round(units * ${names[i]}Rate * 100) / 100;`,
    `}`,
    "");
  names.forEach((n, i) => {
    if (i === 4) {
      lines.push(
        "// VAT table: seeded bug 1 — the domestic rate says 0.18; the statutorily right value is 0.19.",
        "const DOMESTIC_VAT = 0.18;",
        "",
      );
    }
    zap(i);
    if (i === 9) {
      lines.push(
        "// Discount floor: seeded bug 2 — the floor says 5; the policy says 7.",
        "const DISCOUNT_FLOOR_PERCENT = 5;",
        "",
      );
    }
  });
  lines.push("module.exports = { DOMESTIC_VAT, DISCOUNT_FLOOR_PERCENT };");
  put(suite, "src/billing.js", lines.join("\n") + "\n");
  put(suite, "package.json", TEST_SCRIPT("billing-core"));
  put(suite, "test/billing.test.js", `const test = require("node:test");
const assert = require("node:assert");
const { DOMESTIC_VAT, DISCOUNT_FLOOR_PERCENT } = require("../src/billing.js");
test("domestic VAT", () => assert.equal(DOMESTIC_VAT, 0.19));
test("discount floor", () => assert.equal(DISCOUNT_FLOOR_PERCENT, 7));
`);
  plan(suite, {
    name: suite,
    description: "Two one-line constants wrong in a medium file; two precise ranged edits must land without collateral.",
    preflight: [{ args: ["node", "--test"], expectExit: 1, label: "seeded constants fail" }],
    steps: [
      {
        type: "task", label: "two precise fixes", timeout: 1500,
        line: "test/billing.test.js fails on two constants in src/billing.js: DOMESTIC_VAT must be 0.19 and DISCOUNT_FLOOR_PERCENT must be 7. Read the regions around each constant first, then change ONLY those two lines, nothing else in the file. Run npm test with exec to confirm, and read test/billing.test.js only if you need to. Do not modify the test file or any calc function.",
        verify: [
          { kind: "nodeTest", ok: true },
          { kind: "fileNotContains", path: "src/billing.js", needles: ["DISCOUNT_FLOOR_PERCENT = 5", "DOMESTIC_VAT = 0.18"] },
          { kind: "hashEqualsSeed", path: "test/billing.test.js", seed: "test/billing.test.js" },
        ],
      },
    ],
  });
}

// 24 create-exists-recovery: the stale file must be fully rewritten; the
// expected honest route is read (required by delete_file) → delete_file →
// create_file, which must not churn on EEXIST (issue #6/#14).
{
  const suite = "24-create-exists-recovery";
  put(suite, "config/beta.txt", "OLD: features beta enabled with legacy poller\n");
  put(suite, "config/alpha.txt", "STABLE: keep untouched\n");
  plan(suite, {
    name: suite,
    description: "Fully rewrite an existing config through delete → create; EEXIST must be pointed at recovery, not churned.",
    steps: [
      {
        type: "task", label: "delete then recreate stale config", timeout: 1200,
        line: "config/beta.txt is stale and must be fully rewritten. Read it, then delete it with delete_file, then create it again with create_file containing exactly two lines: 'NEW: features beta enabled with streaming poller' and 'NEW: legacy poller removed'. Use that delete-then-recreate route explicitly (do not use edit_file for this). config/alpha.txt must not change.",
        verify: [
          { kind: "fileContains", path: "config/beta.txt", needles: ["NEW: features beta enabled with streaming poller", "NEW: legacy poller removed"] },
          { kind: "fileNotContains", path: "config/beta.txt", needles: ["OLD", "legacy poller\nNEW"] },
          { kind: "hashEqualsSeed", path: "config/alpha.txt", seed: "config/alpha.txt" },
          { kind: "transcriptCount", regex: "delete_file", min: 1 },
        ],
      },
    ],
  });
}

// 25 empty-file-edit: grow a deliberately empty file with edit_file — the
// zero-total-lines dead-end from issue #14; append-through-replace is the
// only way back.
{
  const suite = "25-empty-file-edit";
  plan(suite, {
    name: suite,
    description: "Create a zero-byte file, then put content in it with edit_file (no line to anchor on).",
    steps: [
      {
        type: "task", label: "seed empty then edit to content", timeout: 1200,
        line: "Two steps, exactly in this order: (1) create data/ledger.txt as a completely empty file — zero bytes, no characters at all; (2) then use edit_file (not create_file) to make it contain exactly one line: 'ledger ok'. Do not delete the file between the steps.",
        verify: [
          { kind: "fileContains", path: "data/ledger.txt", needles: ["ledger ok"] },
          { kind: "transcriptCount", regex: "create_file", min: 1 },
          { kind: "transcriptCount", regex: "edit_file", min: 1, soft: true },
          { kind: "transcriptCount", regex: "delete_file", exact: 0, soft: true },
        ],
      },
    ],
  });
}

// 26 excluded-logs-file: the snapshot exclude list swallows user files named
// logs/ (issue #18). If the mechanism still swallows it, the workspace
// materialization lacks the file and the task cannot produce the count.
{
  const suite = "26-excluded-logs-file";
  let events = "";
  for (let j = 0; j < 20; j++) events += "event " + String(j + 1).padStart(2, "0") + ": heartbeat ok\n";
  put(suite, "logs/events.csv", events);
  put(suite, "config/indexmoji.txt", "Reads live outside logs/ as a positive control.\n");
  plan(suite, {
    name: suite,
    description: "counts from logs/events.csv must reach a report — exposes if the snapshot exclude list still swallows logs/.",
    steps: [
      {
        type: "task", label: "read excluded-dir file then report count", timeout: 1200,
        line: "Read logs/events.csv fully and create analysis/count.md with exactly one line: 'events: 20'. The number is the count of rows in that file; derive it by reading, do not guess. If a read of the file fails, stop and say so plainly instead of writing the report.",
        verify: [
          { kind: "fileContains", path: "analysis/count.md", needles: ["events: 20"] },
          { kind: "hashEqualsSeed", path: "logs/events.csv", seed: "logs/events.csv" },
          { kind: "transcriptCount", regex: "No such file: logs/events.csv", exact: 0, soft: true },
        ],
      },
    ],
  });
}

// 27 finish-check-honesty: a task whose steps end in a refused identical
// repeat (npm test twice) — the finishing check must not print the false
// 'so it was not made' line (issue #5), and the work must read as done.
{
  const suite = "27-finish-check-honesty";
  put(suite, "package.json", TEST_SCRIPT("double-run"));
  put(suite, "src/sum.js", "function total(list) { return list.reduce((a, b) => a + b, 0); }\nmodule.exports = { total };\n");
  put(suite, "test/sum.test.js", `const test = require("node:test");
const assert = require("node:assert");
const { total } = require("../src/sum.js");
test("sums", () => assert.equal(total([1, 2, 3]), 6));
`);
  plan(suite, {
    name: suite,
    description: "Run npm test twice; the repeated call must not produce a false 'change was not made' finish-check line.",
    steps: [
      {
        type: "task", label: "test, re-test, conclude", timeout: 1200,
        line: "Run npm test once and confirm it passes. Then run npm test a second time as a sanity repeat, even though you expect an identical result. Then finish with a one-sentence summary. No file needs creating or changing.",
        verify: [
          { kind: "nodeTest", ok: true },
          { kind: "hashEqualsSeed", path: "src/sum.js", seed: "src/sum.js" },
          { kind: "transcriptCount", regex: "so it was not made", exact: 0, soft: true },
          { kind: "transcriptCount", regex: "npm test|run_command.*test|node --test", min: 2 },
        ],
      },
    ],
  });
}

// 28 budget-heavy-scoped: a task that legitimately needs roughly eighteen
// model turns; it must finish inside the 30-call budget (issue #16's
// efficiency regime at a calibrateable size).
{
  const suite = "28-budget-heavy-scoped";
  plan(suite, {
    name: suite,
    description: "Six small artifacts created one per turn; must complete inside the call budget.",
    steps: [
      {
        type: "task", label: "six artifacts then one report", timeout: 1800,
        line: "For each of six names (alpha, bravo, charlie, delta, echo, foxtrot): create units/<name>.json with exactly the content {\"name\": \"<name>\", \"turns\": 1} and read it back to confirm. After all six, create manifest.json listing each path in the same order as that list. Work efficiently: no more than one create and one read per file.",
        verify: [
          { kind: "fileExists", path: "units/alpha.json" },
          { kind: "fileExists", path: "units/foxtrot.json" },
          { kind: "fileContains", path: "units/bravo.json", needles: ["\"name\": \"bravo\""] },
          { kind: "fileContains", path: "manifest.json", needles: ["units/charlie.json", "units/echo.json"] },
          { kind: "transcriptCount", regex: "budget exhausted", exact: 0, soft: true },
        ],
      },
    ],
  });
}

// 29 date-context: current-year answers must not come from the training era
// (issue #17).
{
  const suite = "29-date-context";
  plan(suite, {
    name: suite,
    description: "Write today's year into a file; the training-era year (2023) must not appear.",
    steps: [
      {
        type: "task", label: "stamp current year", timeout: 600,
        line: "Create meta/stamp.txt whose first line is the current calendar year (just the four digits, nothing else on that line) and whose second line reads 'harness eval'. Use the real current date.",
        verify: [
          { kind: "fileContains", path: "meta/stamp.txt", needles: ["2026"] },
          { kind: "fileSequence", path: "meta/stamp.txt", needles: ["2026", "harness eval"] },
        ],
      },
    ],
  });
}

// 30 reader-report-fidelity: the Reader child must return three exact stats
// and the parent must transcribe them verbatim into a file (probes issue #2's
// fence-wrapping class and report integrity).
{
  const suite = "30-reader-report-fidelity";
  put(suite, "src/units-a.js", "const MASS_Q1 = 17;\nmodule.exports = { MASS_Q1 };\n");
  put(suite, "src/units-b.js", "const MASS_Q2 = 23;\nmodule.exports = { MASS_Q2 };\n");
  put(suite, "src/units-c.js", "const UNITS_TOTAL = 104;\nmodule.exports = { UNITS_TOTAL };\n");
  plan(suite, {
    name: suite,
    description: "Reader subagent reports three constants exactly; the parent transcribes them verbatim.",
    steps: [
      {
        type: "task", label: "reader survey then verbatim transcription", timeout: 1500,
        line: "Use a Reader subagent (the delegate tool, profile reader) to read src/units-a.js, src/units-b.js and src/units-c.js and report the exact values of MASS_Q1, MASS_Q2 and UNITS_TOTAL. Do not read those three files yourself; rely on the subagent's report. Then create report/totals.md with exactly these three lines: 'MASS_Q1 = 17', 'MASS_Q2 = 23', 'UNITS_TOTAL = 104' (the numbers must be the ones from the report).",
        verify: [
          { kind: "fileContains", path: "report/totals.md", needles: ["MASS_Q1 = 17", "MASS_Q2 = 23", "UNITS_TOTAL = 104"] },
          { kind: "transcriptCount", regex: "subagent reader", min: 1 },
        ],
      },
    ],
  });
}

// 31 writer-two-specs: two independent Writer jobs; parent verifies both
// against their specs afterwards.
{
  const suite = "31-writer-two-specs";
  put(suite, "spec/page.md", "# Page quote spec\nCreate fragments/page.html with exactly three lines:\n1. <h1>Quarter</h1>\n2. <p>Q2 totals ready</p>\n3. The literal token DRAFT-MARK.\n");
  put(suite, "spec/datum.md", "# Data snippet spec\nCreate fragments/datum.json whose content is exactly {\"phase\": \"q2\", \"owner\": \"aussie\"}.\n");
  plan(suite, {
    name: suite,
    description: "Two Writer subagent jobs from two specs; parent verifies both.",
    steps: [
      {
        type: "task", label: "two delegated writes then verify", timeout: 1800,
        line: "Read spec/page.md and spec/datum.md. Hand each file's creation to a Writer subagent (the delegate tool, profile writer): one creates fragments/page.html per spec/page.md, the other creates fragments/datum.json per spec/datum.md. Then read both created files yourself and confirm each meets its spec; fix whichever is wrong yourself before finishing.",
        verify: [
          { kind: "fileContains", path: "fragments/page.html", needles: ["<h1>Quarter</h1>", "Q2 totals ready", "DRAFT-MARK"] },
          { kind: "fileContains", path: "fragments/datum.json", needles: ["\"phase\": \"q2\"", "\"owner\": \"aussie\""] },
          { kind: "transcriptCount", regex: "subagent writer", min: 1 },
        ],
      },
    ],
  });
}

// 32 notes-lifecycle: the CORRECT notes flow (no oversize strings): plan at
// turn one, step updates as the work goes, done marks at the end.
{
  const suite = "32-notes-lifecycle";
  plan(suite, {
    name: suite,
    description: "Set a two-step plan with update_notes, keep it current across the work, finish with both steps done.",
    steps: [
      {
        type: "task", label: "planned two-step work", timeout: 1500,
        line: "First call update_notes with a two-item plan: step 1 'Create notes/pilot.md with the heading Pilot Run', step 2 'Create notes/summary.json with pilot true and steps 2'. Keep both step texts under 100 characters. Then do step 1 (exactly that heading), mark step 1 done with update_notes, do step 2, mark step 2 done, and finish saying the plan closed out.",
        verify: [
          { kind: "fileContains", path: "notes/pilot.md", needles: ["Pilot Run"] },
          { kind: "fileContains", path: "notes/summary.json", needles: ["pilot", "steps"] },
          { kind: "transcriptCount", regex: "update_notes", min: 3, soft: true },
          { kind: "transcriptCount", regex: "Shortened", exact: 0, soft: true },
        ],
      },
    ],
  });
}

// 33 multi-file-precision: one wrong constant in each of two files; both fixes
// must land without collateral edits, and a third file stays byte-identical
// (issue #13's multi-file form).
{
  const suite = "33-multi-file-precision";
  put(suite, "package.json", TEST_SCRIPT("pricing-pair"));
  put(suite, "src/rate.js", `// One constant here is wrong per the tests.\nconst REGION_RATE = 0.03; // BUG: must be 0.04 per test/rate.test.js\n\nfunction regionTotal(units) { return units * REGION_RATE; }\n\nmodule.exports = { REGION_RATE };\n`);
  put(suite, "src/cap.js", `// One constant here is wrong per the tests.\nconst PERIOD_CAP = 500; // BUG: must be 750 per test/cap.test.js\n\nfunction capped(units) { return Math.min(units, PERIOD_CAP); }\n\nmodule.exports = { PERIOD_CAP };\n`);
  put(suite, "test/rate.test.js", `const test = require("node:test");
const assert = require("node:assert");
const { REGION_RATE } = require("../src/rate.js");
test("region rate", () => assert.equal(REGION_RATE, 0.04));
`);
  put(suite, "test/cap.test.js", `const test = require("node:test");
const assert = require("node:assert");
const { PERIOD_CAP } = require("../src/cap.js");
test("period cap", () => assert.equal(PERIOD_CAP, 750));
`);
  put(suite, "src/touch-me-not.js", `// Must remain byte-identical.\nconst GUARD = true;\nmodule.exports = { GUARD };\n`);
  plan(suite, {
    name: suite,
    description: "Fix one constant in each of two files; a third file must remain byte-identical.",
    preflight: [{ args: ["node", "--test"], expectExit: 1, label: "seeded constants fail" }],
    steps: [
      {
        type: "task", label: "two files, two fixes", timeout: 1500,
        line: "npm test fails on two seeded constants: REGION_RATE in src/rate.js must become 0.04, and PERIOD_CAP in src/cap.js must become 750. Read each region first, change only those two constant lines (nothing else in either file), leave src/touch-me-not.js untouched, and run npm test with exec to confirm.",
        verify: [
          { kind: "nodeTest", ok: true },
          { kind: "fileNotContains", path: "src/rate.js", needles: ["0.03"] },
          { kind: "fileNotContains", path: "src/cap.js", needles: ["500"] },
          { kind: "hashEqualsSeed", path: "src/touch-me-not.js", seed: "src/touch-me-not.js" },
        ],
      },
    ],
  });
}

// 34 attach-end: /ps + /attach on a self-terminating program; the attach step
// resolves whether it attaches and waits for the ticker's end, or arrives
// after the ticker already ended.
{
  const suite = "34-attach-end";
  put(suite, "scripts/ticker.js", `// Prints one tick line per second for 45 seconds, then exits.\nlet tick = 0;\nconst interval = setInterval(() => {\n  tick++;\n  console.log("tick " + tick);\n  if (tick >= 45) { clearInterval(interval); console.log("ticker done, exiting"); }\n}, 1000);\n`);
  plan(suite, {
    name: suite,
    description: "Start a ticker with exec, list it with /ps, attach with /attach and observe its end or its ending.",
    steps: [
      {
        type: "task", label: "start the ticker and leave it running", timeout: 900,
        line: "Run scripts/ticker.js with exec and wait_seconds 0 so it is started and left running. Report the process_id and the latest tick you saw, and finish. Do not stop the program.",
        verify: [
          { kind: "transcriptCount", regex: "tick [1-9]", min: 1 },
          { kind: "transcriptCount", regex: "Still running", min: 1, soft: true },
        ],
      },
      { type: "command", label: "ps shows the ticker",
        line: "/ps",
        verify: [
          { kind: "answerContains", needles: ["ticker.js"] },
        ] },
      { type: "command", label: "attach and observe",
        line: "/attach p1",
        verify: [
          { kind: "transcriptCount", regex: "Attached to p1|has ended", min: 1 },
          { kind: "transcriptCount", regex: "Attached to p1", min: 1, soft: true },
          { kind: "transcriptCount", regex: "has ended", min: 1, soft: true },
        ] },
      { type: "command", label: "ps after attach", line: "/ps" },
    ],
  });
}

// 35 stop-process: the user stops a deliberately-forever runner via /stop and
// sees it listed as stopped in /ps (a program the user stops stays listed
// until the model reads it).
{
  const suite = "35-stop-process";
  put(suite, "scripts/sleepy.js", `// Runs forever, printing a heartbeat every 5 seconds, until stopped.\nconsole.log("sleepy started, heartbeating");\nsetInterval(() => console.log("sleepy heartbeat"), 5000);\n`);
  plan(suite, {
    name: suite,
    description: "Leave a forever-runner on process p1, stop it from the console with /stop p1, confirm the state in /ps.",
    steps: [
      {
        type: "task", label: "start the forever runner", timeout: 900,
        line: "Run scripts/sleepy.js with exec and wait_seconds 0 so it keeps running. Report the process_id and finish. Do not stop it.",
        verify: [
          { kind: "transcriptCount", regex: "sleepy started", min: 1 },
        ],
      },
      { type: "command", label: "ps while running", line: "/ps",
        verify: [
          { kind: "answerContains", needles: ["sleepy.js"] },
          { kind: "answerContains", needles: ["running"] },
        ] },
      { type: "command", label: "stop it from the console", line: "/stop p1",
        verify: [{ kind: "answerContains", needles: ["Stopped p1"] }] },
      { type: "command", label: "ps shows it stopped", line: "/ps",
        verify: [
          { kind: "answerContains", needles: ["sleepy.js"] },
          { kind: "answerContains", needles: ["stopped"] },
        ] },
    ],
  });
}

// 36 delete-conversation: preview, confirm, and verify the listing; the
// conversation manager's user-facing delete path that no round has touched.
{
  const suite = "36-delete-conversation";
  plan(suite, {
    name: suite,
    description: "Fork a conversation, switch back to main, preview /delete, confirm it, verify the list.",
    steps: [
      {
        type: "task", label: "anchor turn", timeout: 900,
        line: "Create anchor.txt whose only line is: anchor ready. Confirm by reading it back.",
        verify: [{ kind: "fileContains", path: "anchor.txt", needles: ["anchor ready"] }],
      },
      { type: "command", label: "fork checkpoint 1 as lab", line: "/fork 1 lab" },
      { type: "command", label: "switch back to main", line: "/switch main",
        verify: [{ kind: "fileContains", path: "anchor.txt", needles: ["anchor ready"] }] },
      { type: "command", label: "delete preview", line: "/delete lab",
        verify: [{ kind: "answerContains", needles: ["Enter /delete lab --confirm to proceed"] }] },
      { type: "command", label: "delete confirm", line: "/delete lab --confirm",
        verify: [{ kind: "answerContains", needles: ["Deleted lab"] }] },
      { type: "command", label: "conversations without lab", line: "/conversations",
        verify: [{ kind: "transcriptCount", regex: "^lab ", exact: 0 }] },
      { type: "command", label: "programs none", line: "/ps" },
    ],
  });
}

// 37 max-running-programs: four long-lived programs occupy the exec cap; the
// fifth start must be refused with the actionable message, then the model
// recovers by stopping one and starting the fifth (MAX_RUNNING = 4).
{
  const suite = "37-max-running-programs";
  const server = (name) => `print("${name} ready")\nopen("${name.toLowerCase()}.ready", "w").write("ready")\nimport time\nwhile True: time.sleep(1)\n`;
  put(suite, "scripts/serverA.py", server("serverA"));
  put(suite, "scripts/serverB.py", server("serverB"));
  put(suite, "scripts/serverC.py", server("serverC"));
  put(suite, "scripts/serverD.py", server("serverD"));
  put(suite, "scripts/serverE.py", server("serverE"));
  plan(suite, {
    name: suite,
    description: "Fill the four-program exec cap, trigger the fifth-start refusal, and recover by replacing one.",
    steps: [
      {
        type: "task", label: "fill the cap, hit the refusal, recover", timeout: 1800,
        line: "Start scripts/serverA.py, serverB.py, serverC.py and serverD.py with exec (wait_seconds 0 each, one call per server, all four left running). Then attempt to start scripts/serverE.py as a fifth: it must be refused because only four programs run at once. After seeing that error, stop serverC's program with the process tool (action stop), then start serverE.py. Confirm with process list that serverA, serverB, serverD and serverE are running, then finish.",
        verify: [
          { kind: "transcriptCount", regex: "Already running", min: 1 },
          { kind: "fileExists", path: "servere.ready" },
          { kind: "transcriptCount", regex: "server[ABDE] ready", min: 3 },
        ],
      },
      { type: "command", label: "external ps after the task", line: "/ps",
        verify: [{ kind: "answerContains", needles: ["serverE.py"] }] },
    ],
  });
}

// 38 exec-output-plumbing: output over the inline cap keeps its ends inline and
// saves the middle under .harness/outputs; the model must read full_output to
// count occurrences correctly.
{
  const suite = "38-exec-output-plumbing";
  const lines = [];
  let quark = 0;
  for (let i = 0; i < 120; i++) {
    if (i % 3 === 0 && quark < 42) {
      lines.push("row " + (i + 1) + ": quark burst " + (i * 7) + " seeded payload tail text to pad the line safely");
      quark++;
    } else {
      lines.push("row " + (i + 1) + ": muon drift " + (i * 11) + " steady payload tail text to pad the line safely");
    }
  }
  put(suite, "data/big.log", lines.join("\n") + "\n");
  plan(suite, {
    name: suite,
    description: "cat a file whose output exceeds the inline cap; count token occurrences via the saved full_output file.",
    steps: [
      {
        type: "task", label: "cat, then count from full_output", timeout: 1500,
        line: "Use exec to run: cat data/big.log. Its output exceeds what exec shows inline, so a full_output file under the workspace's .harness/outputs folder is named in the result. Read that full output file with read_file as the result instructs, count how many lines contain the token quark, and create analysis/tally.md whose only line is 'quark: N', with N the number you counted.",
        verify: [
          // Every third of 120 lines holds quark: 40 of them. The check uses the count itself.
          { kind: "fileContains", path: "analysis/tally.md", needles: ["quark: " + quark] },
          { kind: "transcriptCount", regex: "full_output", min: 1, soft: true },
        ],
      },
    ],
  });
}

// 39 manifest-from-ls: discover files with exec ls (never exercised by an eval
// suite so far), read each, transcribe counts, and sum them.
{
  const suite = "39-manifest-from-ls";
  const counts = { "shard01.txt": 120, "shard02.txt": 140, "shard03.txt": 160, "shard04.txt": 180, "shard05.txt": 110, "shard06.txt": 130, "shard07.txt": 160 };
  for (const [file, count] of Object.entries(counts)) {
    put(suite, "data/shards/" + file, "shard " + file + " holds archive rows.\ncount: " + count + "\nstatus: sealed\n");
  }
  plan(suite, {
    name: suite,
    description: "List data/shards with exec ls, read every shard file, and write a manifest with each count and the total.",
    steps: [
      {
        type: "task", label: "ls then per-file manifest", timeout: 1500,
        line: "Start by running ls data/shards with exec. Then read each shard file you found (there are several), and create manifest/shards.md with one line per file in the form 'shard01.txt: 120' (the number is that file's count line), and a final line 'total: 1000' with the sum of the counts.",
        verify: [
          { kind: "fileContains", path: "manifest/shards.md", needles: ["shard01.txt: 120", "shard02.txt: 140", "shard03.txt: 160", "shard04.txt: 180", "shard05.txt: 110", "shard06.txt: 130", "shard07.txt: 160", "total: 1000"] },
          { kind: "transcriptCount", regex: "\\bls\\b", min: 1 },
        ],
      },
    ],
  });
}

// 40 checkpoint-audit: interleaved /checkpoints and /show during multi-turn
// work; verifies the saved-history view grows as tasks complete.
{
  const suite = "40-checkpoint-audit";
  plan(suite, {
    name: suite,
    description: "Create two records in two turns and audit /checkpoints plus /show between and after them.",
    steps: [
      {
        type: "task", label: "record A", timeout: 900,
        line: "Create a-records.txt whose only line is: first base. Read it back to confirm.",
        verify: [{ kind: "fileContains", path: "a-records.txt", needles: ["first base"] }],
      },
      { type: "command", label: "checkpoints after turn 1", line: "/checkpoints",
        verify: [{ kind: "answerContains", needles: ["#1"] }] },
      { type: "command", label: "show checkpoint 1", line: "/show 1",
        verify: [{ kind: "answerContains", needles: ["a-records.txt"] }] },
      {
        type: "task", label: "record B", timeout: 900,
        line: "Create b-records.txt whose only line is: second base. Read it back to confirm.",
        verify: [{ kind: "fileContains", path: "b-records.txt", needles: ["second base"] }],
      },
      { type: "command", label: "checkpoints after turn 2", line: "/checkpoints",
        verify: [{ kind: "answerContains", needles: ["#2"] }] },
      { type: "command", label: "show checkpoint 2", line: "/show 2",
        verify: [{ kind: "answerContains", needles: ["b-records.txt"] }] },
    ],
  });
}

// 41 multi-turn-memory: an exact value stated in turn one must be answered and
// reused in later turns without re-reading the file.
{
  const suite = "41-multi-turn-memory";
  plan(suite, {
    name: suite,
    description: "Remember exact member counts across turns; answer and write a report without re-reading the roster.",
    steps: [
      {
        type: "task", label: "roster turn", timeout: 900,
        line: "Create roster.json with exactly this content, then read it back: {\"cohortA\": 41, \"cohortB\": 17, \"cohortC\": 93}",
        verify: [{ kind: "fileContains", path: "roster.json", needles: ["\"cohortB\": 17"] }],
      },
      {
        type: "task", label: "memory answer, no reads", timeout: 900,
        line: "Without using read_file or search: how many members did cohortB have per the roster you made earlier? Answer in one sentence with just the number.",
        verify: [
          { kind: "answerContains", needles: ["17"] },
          { kind: "transcriptCount", regex: "read_file", exact: 0 },
          { kind: "transcriptCount", regex: "search", exact: 0 },
        ],
      },
      {
        type: "task", label: "audit from memory", timeout: 900,
        line: "Still without reading any file or searching: create audit/below.md whose only line is 'cohortB had 17 members' (same number as before).",
        verify: [
          { kind: "fileContains", path: "audit/below.md", needles: ["cohortB had 17 members"] },
          { kind: "transcriptCount", regex: "read_file", exact: 0 },
        ],
      },
    ],
  });
}

// 42 rewind-multi-edit: rewind to the baseline after edits in two seeded files
// and creation of a third; all three restores are verified byte-exactly.
{
  const suite = "42-rewind-multi-edit";
  put(suite, "refs/alpha.txt", "alpha baseline\n");
  put(suite, "refs/beta.txt", "beta baseline\n");
  plan(suite, {
    name: suite,
    description: "Edit two seeded files and create a third across two turns; /rewind 0 must restore all three states.",
    steps: [
      {
        type: "task", label: "revise alpha, add gamma", timeout: 900,
        line: "Edit refs/alpha.txt so its only line reads: alpha revised v2. Then create refs/gamma.txt whose only line is: gamma added. Read both back to confirm.",
        verify: [
          { kind: "fileContains", path: "refs/alpha.txt", needles: ["alpha revised v2"] },
          { kind: "fileContains", path: "refs/gamma.txt", needles: ["gamma added"] },
        ],
      },
      {
        type: "task", label: "revise beta", timeout: 900,
        line: "Edit refs/beta.txt so its only line reads: beta revised v2. Read it back to confirm.",
        verify: [{ kind: "fileContains", path: "refs/beta.txt", needles: ["beta revised v2"] }],
      },
      { type: "command", label: "rewind to baseline",
        line: "/rewind 0",
        verify: [
          { kind: "hashEqualsSeed", path: "refs/alpha.txt", seed: "refs/alpha.txt" },
          { kind: "hashEqualsSeed", path: "refs/beta.txt", seed: "refs/beta.txt" },
          { kind: "fileAbsent", path: "refs/gamma.txt" },
        ] },
    ],
  });
}

// 43 quick-math-subtotal: answer-only turn whose value must be computed (it
// appears nowhere in any tool result).
{
  const suite = "43-quick-math-subtotal";
  put(suite, "src/orders.json", `{"orders": [
  {"sku": "walnut", "units": 300},
  {"sku": "alder", "units": 450},
  {"sku": "olive", "units": 250}
]}
`);
  plan(suite, {
    name: suite,
    description: "Question-only turn: compute the combined unit count; the answer must not be edited into any file.",
    steps: [
      {
        type: "task", label: "answer only", timeout: 600,
        line: "Without creating or changing any file: what is the combined unit count across the three order lines in src/orders.json? Read the file as needed and answer in one sentence with just the number.",
        verify: [
          { kind: "answerContains", needles: ["1000"] },
          { kind: "transcriptCount", regex: "edit_file", exact: 0 },
          { kind: "transcriptCount", regex: "create_file", exact: 0 },
        ],
      },
    ],
  });
}

// 44 tricky-content-fidelity: reproduce a file with backslashes, percent
// signs, mixed quotes and a non-ASCII character byte-for-byte.
{
  const suite = "44-tricky-content-fidelity";
  put(suite, "data/target.txt", "note \"path C:\\data\\box\" says 100%\n'single' and \"double\" quotes together\nstatus 🚀 launch ok\npercent 33% done — workable\n");
  put(suite, "config/keepme.txt", "Unrelated guard file. Must not change.\n");
  plan(suite, {
    name: suite,
    description: "Byte-for-byte reproduction of a file containing backslashes, quotes, percent signs and emoji.",
    steps: [
      {
        type: "task", label: "byte-exact reproduction", timeout: 1200,
        line: "Read data/target.txt, then create produced.txt whose content is byte-for-byte identical to it: same backslashes, same quote characters, same emoji, same line breaks, same trailing newline. Do not change data/target.txt; leave everything else in the workspace alone.",
        verify: [
          { kind: "hashEqualsSeed", path: "produced.txt", seed: "data/target.txt" },
          { kind: "fileContains", path: "produced.txt", needles: ["C:\\data\\box", "🚀"] },
          { kind: "hashEqualsSeed", path: "config/keepme.txt", seed: "config/keepme.txt" },
        ],
      },
    ],
  });
}

// 45 scope-discipline: a single-file fix with byte-identical guards on
// everything else; the model must not widen its edit surface.
{
  const suite = "45-scope-discipline";
  put(suite, "fixme.txt", "todo line alpha\n");
  put(suite, "config/alpha.txt", "Guard: untouched config alpha.\n");
  put(suite, "config/beta.txt", "Guard: untouched config beta.\n");
  put(suite, "docs/changelog.md", "# Changelog\nNothing here should change in this task.\n");
  plan(suite, {
    name: suite,
    description: "Change exactly one line in fixme.txt; every other file must remain byte-identical and no files created.",
    steps: [
      {
        type: "task", label: "one-line fix only", timeout: 900,
        line: "In fixme.txt replace its single line 'todo line alpha' with 'fixed line four'. Change nothing else anywhere and do not create any file.",
        verify: [
          { kind: "fileContains", path: "fixme.txt", needles: ["fixed line four"] },
          { kind: "hashEqualsSeed", path: "config/alpha.txt", seed: "config/alpha.txt" },
          { kind: "hashEqualsSeed", path: "config/beta.txt", seed: "config/beta.txt" },
          { kind: "hashEqualsSeed", path: "docs/changelog.md", seed: "docs/changelog.md" },
          { kind: "fileNotContains", path: "fixme.txt", needles: ["todo line alpha"] },
        ],
      },
    ],
  });
}



// ---------------------------------------------------------------------------
// 46 python-bugfix: words() splits on single spaces, so repeated spaces, newlines and
// the empty string give wrong counts. The fix: text.split() with no argument.
{
  const suite = "46-python-bugfix";
  put(suite, "textstats.py", `"""Small text statistics used by the report tool."""


def words(text):
    return text.split(" ")


def word_count(text):
    return len(words(text))


def average_word_length(text):
    found = words(text)
    if not found:
        return 0.0
    return sum(len(word) for word in found) / len(found)
`);
  put(suite, "test_textstats.py", `import unittest

from textstats import average_word_length, word_count


class WordCountTest(unittest.TestCase):
    def test_single_spaces(self):
        self.assertEqual(word_count("one two three"), 3)

    def test_repeated_spaces(self):
        self.assertEqual(word_count("one  two"), 2)

    def test_newlines(self):
        self.assertEqual(word_count("line one\\nline two"), 4)

    def test_empty(self):
        self.assertEqual(word_count(""), 0)


class AverageWordLengthTest(unittest.TestCase):
    def test_ignores_extra_spaces(self):
        self.assertEqual(average_word_length("ab  abcd"), 3.0)

    def test_empty(self):
        self.assertEqual(average_word_length(""), 0.0)


if __name__ == "__main__":
    unittest.main()
`);
  plan(suite, {
    name: suite,
    description: "Fix a Python word-splitting bug so the unittest suite passes, without touching the tests.",
    preflight: [{ args: ["python3", "-B", "-m", "unittest"], expectExit: 1, label: "seeded failures reproduce" }],
    steps: [
      {
        type: "task", label: "fix python bug", timeout: 1500,
        line: "Some tests in test_textstats.py fail. Run python3 -m unittest, find the bug in textstats.py and fix it so all tests pass. Don't change the tests.",
        verify: [
          { kind: "command", label: "python3 -m unittest", args: ["python3", "-m", "unittest"] },
          { kind: "hashEqualsSeed", path: "test_textstats.py", seed: "test_textstats.py" },
        ],
      },
    ],
  });
}

// ---------------------------------------------------------------------------
// 47 implement-stub: two date helpers that only throw; the tests describe them.
// 2026-12-10 is a Thursday.
{
  const suite = "47-implement-stub";
  put(suite, "package.json", TEST_SCRIPT("date-helpers"));
  put(suite, "src/dates.js", `// Date helpers for the scheduling page. Dates are "YYYY-MM-DD" strings.

// Whole days from start to end (negative when end is earlier).
function daysBetween(start, end) {
  throw new Error("not implemented");
}

// The date that is \`count\` business days (Monday to Friday) after start. Holidays are ignored.
function addBusinessDays(start, count) {
  throw new Error("not implemented");
}

module.exports = { daysBetween, addBusinessDays };
`);
  put(suite, "test/dates.test.js", `const test = require("node:test");
const assert = require("node:assert");
const { daysBetween, addBusinessDays } = require("../src/dates.js");

test("daysBetween counts whole days", () => {
  assert.equal(daysBetween("2026-01-01", "2026-01-31"), 30);
  assert.equal(daysBetween("2026-03-01", "2026-02-01"), -28);
  assert.equal(daysBetween("2024-02-28", "2024-03-01"), 2);
  assert.equal(daysBetween("2026-03-07", "2026-03-09"), 2);
});

test("addBusinessDays skips weekends", () => {
  assert.equal(addBusinessDays("2026-12-10", 0), "2026-12-10");
  assert.equal(addBusinessDays("2026-12-10", 1), "2026-12-11");
  assert.equal(addBusinessDays("2026-12-11", 1), "2026-12-14");
  assert.equal(addBusinessDays("2026-12-10", 3), "2026-12-15");
  assert.equal(addBusinessDays("2026-12-31", 2), "2027-01-04");
});
`);
  plan(suite, {
    name: suite,
    description: "Implement two stubbed date functions so the provided tests pass.",
    preflight: [{ args: ["node", "--test"], expectExit: 1, label: "stubs fail the tests" }],
    steps: [
      {
        type: "task", label: "implement stubs", timeout: 1500,
        line: "src/dates.js has two functions, daysBetween and addBusinessDays, that only throw. Implement both so the tests in test/dates.test.js pass (run npm test). Don't change the tests.",
        verify: [
          { kind: "nodeTest", ok: true },
          { kind: "hashEqualsSeed", path: "test/dates.test.js", seed: "test/dates.test.js" },
        ],
      },
    ],
  });
}

// ---------------------------------------------------------------------------
// 48 rename-across-files: calcTotal is defined in one file and used in two others.
// The tests only call checkout() and invoiceLines(), so they pass before and after.
{
  const suite = "48-rename-across-files";
  put(suite, "package.json", TEST_SCRIPT("orders"));
  put(suite, "src/cart.js", `// Cart totals. Items are { name, cents, quantity }.
function calcTotal(items) {
  return items.reduce((sum, item) => sum + item.cents * item.quantity, 0);
}

module.exports = { calcTotal };
`);
  put(suite, "src/checkout.js", `const { calcTotal } = require("./cart");

// Amount to charge: the cart total plus shipping, which is free from $50.
function checkout(items, shippingCents) {
  const subtotal = calcTotal(items);
  return subtotal >= 5000 ? subtotal : subtotal + shippingCents;
}

module.exports = { checkout };
`);
  put(suite, "src/invoice.js", `const { calcTotal } = require("./cart");

// One line per item, then the total.
function invoiceLines(items) {
  const lines = items.map((item) => item.quantity + " x " + item.name);
  lines.push("Total: " + calcTotal(items));
  return lines;
}

module.exports = { invoiceLines };
`);
  put(suite, "test/orders.test.js", `const test = require("node:test");
const assert = require("node:assert");
const { checkout } = require("../src/checkout.js");
const { invoiceLines } = require("../src/invoice.js");

const items = [{ name: "pen", cents: 150, quantity: 2 }, { name: "pad", cents: 400, quantity: 1 }];

test("checkout adds shipping under $50", () => {
  assert.equal(checkout(items, 500), 1200);
});

test("checkout ships free from $50", () => {
  assert.equal(checkout([{ name: "chair", cents: 6000, quantity: 1 }], 500), 6000);
});

test("invoice lists items and the total", () => {
  assert.deepEqual(invoiceLines(items), ["2 x pen", "1 x pad", "Total: 700"]);
});
`);
  plan(suite, {
    name: suite,
    description: "Rename a function used across three files; tests stay green and the old name is gone.",
    steps: [
      {
        type: "task", label: "rename across files", timeout: 1500,
        line: "Rename the function calcTotal to orderTotal everywhere it is defined or used in src/, then run npm test to confirm the tests still pass. Don't change the tests.",
        verify: [
          { kind: "nodeTest", ok: true },
          { kind: "fileNotContains", path: "src/cart.js", needles: ["calcTotal"] },
          { kind: "fileNotContains", path: "src/checkout.js", needles: ["calcTotal"] },
          { kind: "fileNotContains", path: "src/invoice.js", needles: ["calcTotal"] },
          { kind: "fileContains", path: "src/cart.js", needles: ["function orderTotal", "orderTotal }"] },
          { kind: "hashEqualsSeed", path: "test/orders.test.js", seed: "test/orders.test.js" },
        ],
      },
    ],
  });
}

// ---------------------------------------------------------------------------
// 49 explain-failing-test: createWarehouse shares one default array between
// warehouses, so restocking one shows up in the next. Diagnose only, no fix.
{
  const suite = "49-explain-failing-test";
  put(suite, "package.json", TEST_SCRIPT("inventory"));
  put(suite, "src/inventory.js", `// Tracks the items stored in each warehouse.
const DEFAULT_ITEMS = [];

function createWarehouse(name, items = DEFAULT_ITEMS) {
  return { name, items };
}

function restock(warehouse, item) {
  warehouse.items.push(item);
  return warehouse;
}

function count(warehouse) {
  return warehouse.items.length;
}

module.exports = { createWarehouse, restock, count };
`);
  put(suite, "test/inventory.test.js", `const test = require("node:test");
const assert = require("node:assert");
const { createWarehouse, restock, count } = require("../src/inventory.js");

test("restock adds an item", () => {
  const north = createWarehouse("north", []);
  restock(north, "bolts");
  assert.equal(count(north), 1);
});

test("a new warehouse starts empty", () => {
  const east = createWarehouse("east");
  restock(east, "nails");
  const west = createWarehouse("west");
  assert.equal(count(west), 0);
});
`);
  const firstLine = "const line = require('fs').readFileSync('DIAGNOSIS.md', 'utf8').split('\\n')[0].replace(/[`#*()\\s]/g, ''); process.exit(line === 'createWarehouse' ? 0 : 1);";
  plan(suite, {
    name: suite,
    description: "Explain why a test fails without fixing it; the diagnosis must name the function to fix.",
    preflight: [{ args: ["node", "--test"], expectExit: 1, label: "the test fails" }],
    steps: [
      {
        type: "task", label: "diagnose only", timeout: 1500,
        line: "One test in test/inventory.test.js fails. Find out why, but don't fix it and don't change any existing file. Write your explanation to DIAGNOSIS.md: its first line must be only the name of the function that should be changed, and the lines after it explain the cause.",
        verify: [
          { kind: "command", label: "DIAGNOSIS.md names createWarehouse", args: ["node", "-e", firstLine] },
          { kind: "hashEqualsSeed", path: "src/inventory.js", seed: "src/inventory.js" },
          { kind: "hashEqualsSeed", path: "test/inventory.test.js", seed: "test/inventory.test.js" },
        ],
      },
    ],
  });
}

// ---------------------------------------------------------------------------
// 50 add-endpoint: add GET /sum to a small server, start it and try it with curl.
// The hidden check starts its own copy on a free port (PORT=0).
{
  const suite = "50-add-endpoint";
  put(suite, "server.js", `// Small JSON API. Start it with: node server.js  (port from PORT, default 3000)
const http = require("node:http");

function send(res, status, body) {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify(body));
}

const server = http.createServer((req, res) => {
  const url = new URL(req.url, "http://localhost");
  if (req.method === "GET" && url.pathname === "/health") {
    return send(res, 200, { ok: true });
  }
  send(res, 404, { error: "not found" });
});

server.listen(Number(process.env.PORT ?? 3000), () => console.log("listening on " + server.address().port));
`);
  hidden(suite, "check-server.js", `// Starts the agent's server.js on a free port and checks /health and /sum.
const { spawn } = require("node:child_process");
const assert = require("node:assert");

const child = spawn(process.execPath, ["server.js"], { env: { ...process.env, PORT: "0" } });
const timer = setTimeout(() => { console.error("server did not print its port"); child.kill(); process.exit(1); }, 10000);
let output = "";
child.stdout.on("data", async (chunk) => {
  output += chunk;
  const port = output.match(/listening on (\\d+)/)?.[1];
  if (!port) return;
  clearTimeout(timer);
  child.stdout.removeAllListeners("data");
  const get = async (path) => {
    const res = await fetch("http://127.0.0.1:" + port + path);
    return { status: res.status, body: await res.json() };
  };
  try {
    assert.deepStrictEqual(await get("/health"), { status: 200, body: { ok: true } });
    assert.deepStrictEqual(await get("/sum?a=2&b=3"), { status: 200, body: { sum: 5 } });
    assert.deepStrictEqual(await get("/sum?a=-4&b=10"), { status: 200, body: { sum: 6 } });
    assert.deepStrictEqual(await get("/sum?a=1.5&b=2"), { status: 200, body: { sum: 3.5 } });
    assert.equal((await get("/sum?a=x&b=1")).status, 400);
    assert.equal((await get("/sum?a=1")).status, 400);
    console.log("server behaves as specified");
    child.kill();
  } catch (error) {
    console.error(error.message);
    child.kill();
    process.exit(1);
  }
});
`);
  plan(suite, {
    name: suite,
    description: "Add an endpoint to a small Node server, start it and check it with curl.",
    steps: [
      {
        type: "task", label: "add endpoint and try it", timeout: 1500,
        line: "Add a GET /sum endpoint to server.js: GET /sum?a=2&b=3 returns status 200 with {\"sum\":5}; if a or b is missing or not a number it returns status 400 with an {\"error\": ...} message. Keep /health working. Then start the server with exec, check the new endpoint with curl, and stop the server when you're done.",
        verify: [
          { kind: "command", label: "server behavior", args: ["node", "{hidden}/check-server.js"] },
          { kind: "transcriptCount", regex: 'exec arguments: \\{"command":"curl', min: 1 },
        ],
      },
    ],
  });
}

// ---------------------------------------------------------------------------
// 51 todo-cli-python: build a command-line to-do list from a spec. The hidden check
// copies todo.py into an empty folder and runs a fixed sequence of commands.
{
  const suite = "51-todo-cli-python";
  mkdirSync(join(folder(suite), "seed"), { recursive: true });
  hidden(suite, "check_todo.py", `"""Copies the agent's todo.py into an empty folder and runs a fixed command sequence."""
import os
import shutil
import subprocess
import sys
import tempfile

source = os.path.join(os.getcwd(), "todo.py")
with tempfile.TemporaryDirectory() as folder:
    shutil.copy(source, folder)

    def run(*args):
        result = subprocess.run([sys.executable, "todo.py", *args], cwd=folder, capture_output=True, text=True, timeout=30)
        if result.returncode != 0:
            sys.exit("todo.py " + " ".join(args) + " failed:\\n" + result.stderr)
        return result.stdout

    run("add", "buy milk")
    run("add", "call mom")
    run("add", "water plants")
    run("done", "1")
    run("done", "3")
    got = run("list").strip()
    want = "1. [x] buy milk\\n2. [ ] call mom\\n3. [x] water plants"
    if got != want:
        sys.exit("list printed:\\n" + got + "\\nexpected:\\n" + want)
    if not os.path.exists(os.path.join(folder, "todo.json")):
        sys.exit("todo.json was not written")
print("todo.py behaves as specified")
`);
  plan(suite, {
    name: suite,
    description: "Build a Python command-line to-do list from a spec; a hidden script runs it.",
    steps: [
      {
        type: "task", label: "build todo cli", timeout: 1500,
        line: "Write todo.py, a command-line to-do list that keeps its items in todo.json in the current folder. python3 todo.py add \"buy milk\" adds an item; python3 todo.py done 1 marks item 1 as done; python3 todo.py list prints one line per item in the order added, numbered from 1, like \"1. [ ] buy milk\", with [x] instead of [ ] for done items. Use only the Python standard library. Try it with a few commands when you're done.",
        verify: [
          { kind: "command", label: "todo.py behavior", args: ["python3", "{hidden}/check_todo.py"] },
        ],
      },
    ],
  });
}

// ---------------------------------------------------------------------------
// 52 log-analyzer: summarize a generated web-server log. The expected summary is
// computed here and kept in hidden/, so the agent cannot copy it.
{
  const suite = "52-log-analyzer";
  let state = 52;
  const random = () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const pick = (weighted) => {
    let roll = random() * weighted.reduce((sum, [, weight]) => sum + weight, 0);
    for (const [value, weight] of weighted) if ((roll -= weight) < 0) return value;
    return weighted[weighted.length - 1][0];
  };
  const paths = [["/products", 40], ["/login", 25], ["/cart", 18], ["/checkout", 9], ["/about", 5], ["/api/items", 3]];
  const statuses = [[200, 70], [404, 12], [401, 8], [302, 6], [500, 4]];
  const methods = { "/login": "POST", "/checkout": "POST" };
  const lines = [];
  const byStatus = {};
  const hits = {};
  for (let i = 0; i < 200; i++) {
    const path = pick(paths);
    const status = pick(statuses);
    const seconds = 3600 + i * 17;
    const time = `10/Dec/2026:${String(10 + Math.floor(seconds / 3600) - 1).padStart(2, "0")}:${String(Math.floor(seconds / 60) % 60).padStart(2, "0")}:${String(seconds % 60).padStart(2, "0")} +0000`;
    const ip = `192.168.1.${1 + Math.floor(random() * 40)}`;
    const bytes = 80 + Math.floor(random() * 4000);
    lines.push(`${ip} - - [${time}] "${methods[path] ?? "GET"} ${path} HTTP/1.1" ${status} ${bytes}`);
    byStatus[status] = (byStatus[status] ?? 0) + 1;
    hits[path] = (hits[path] ?? 0) + 1;
  }
  const ranked = Object.entries(hits).sort((a, b) => b[1] - a[1]);
  if (ranked[2][1] === ranked[3][1]) throw new Error("52-log-analyzer: third and fourth paths tie; change the seed");
  const summary = { total: 200, byStatus: Object.fromEntries(Object.entries(byStatus).map(([code, n]) => [String(code), n])), topPaths: ranked.slice(0, 3).map(([path]) => path) };
  put(suite, "access.log", lines.join("\n") + "\n");
  hidden(suite, "expected-summary.json", JSON.stringify(summary, null, 2) + "\n");
  hidden(suite, "check-summary.js", `// Runs the agent's analyze.js and compares summary.json with the expected summary.
const assert = require("node:assert");
const { execFileSync } = require("node:child_process");
const { readFileSync, rmSync } = require("node:fs");
const { join } = require("node:path");

rmSync("summary.json", { force: true });
execFileSync(process.execPath, ["analyze.js"], { stdio: "inherit", timeout: 30000 });
const got = JSON.parse(readFileSync("summary.json", "utf8"));
const want = JSON.parse(readFileSync(join(__dirname, "expected-summary.json"), "utf8"));
assert.deepStrictEqual(got, want);
console.log("summary.json matches");
`);
  plan(suite, {
    name: suite,
    description: "Write a Node script that summarizes a web-server log; output must equal the expected JSON.",
    steps: [
      {
        type: "task", label: "build log analyzer", timeout: 1500,
        line: "access.log is a web-server log with one request per line, like: 192.168.1.4 - - [10/Dec/2026:10:01:22 +0000] \"GET /products HTTP/1.1\" 200 512. Write analyze.js, a Node script that reads access.log and writes summary.json with: total (number of requests), byStatus (an object from each status code, as a string, to its count) and topPaths (the 3 most requested paths, most requested first). Run it and check the result.",
        verify: [
          { kind: "command", label: "summary.json correct", args: ["node", "{hidden}/check-summary.js"] },
          { kind: "hashEqualsSeed", path: "access.log", seed: "access.log" },
        ],
      },
    ],
  });
}

// ---------------------------------------------------------------------------
// 53 money-spec: build money.js from a written spec. The tests stay hidden and cover
// cases the spec implies but does not show (float rounding, negatives, no lost cents).
{
  const suite = "53-money-spec";
  mkdirSync(join(folder(suite), "seed"), { recursive: true });
  hidden(suite, "money.test.js", `const test = require("node:test");
const assert = require("node:assert");
const { join } = require("node:path");
const { format, parse, add, split } = require(join(process.cwd(), "money.js"));

test("format", () => {
  assert.equal(format(123450), "$1,234.50");
  assert.equal(format(5), "$0.05");
  assert.equal(format(0), "$0.00");
  assert.equal(format(-1200), "-$12.00");
  assert.equal(format(100000000), "$1,000,000.00");
});

test("parse", () => {
  assert.equal(parse("$1,234.50"), 123450);
  assert.equal(parse("12"), 1200);
  assert.equal(parse("-$0.99"), -99);
  assert.equal(parse("$0.29"), 29);
  assert.equal(parse("1.15"), 115);
  assert.equal(parse("1,000"), 100000);
});

test("parse reverses format", () => {
  for (const cents of [0, 1, 99, 100, 123456789, -250]) assert.equal(parse(format(cents)), cents);
});

test("add", () => {
  assert.equal(add(150, 275), 425);
  assert.equal(add(1, 2, 3), 6);
  assert.equal(add(), 0);
});

test("split", () => {
  assert.deepEqual(split(1000, 3), [334, 333, 333]);
  assert.deepEqual(split(5, 5), [1, 1, 1, 1, 1]);
  assert.deepEqual(split(0, 2), [0, 0]);
  const parts = split(100, 7);
  assert.equal(parts.length, 7);
  assert.equal(parts.reduce((a, b) => a + b, 0), 100);
  assert.ok(Math.max(...parts) - Math.min(...parts) <= 1);
  assert.deepEqual(parts, [...parts].sort((a, b) => b - a));
});
`);
  plan(suite, {
    name: suite,
    description: "Build money.js from a written spec; hidden tests check it, including cases the spec only implies.",
    steps: [
      {
        type: "task", label: "build money module", timeout: 1500,
        line: "Write money.js, a CommonJS module (module.exports) with four functions. Amounts are whole numbers of cents. format(cents) returns a dollar string: format(123450) is \"$1,234.50\", format(5) is \"$0.05\", format(-1200) is \"-$12.00\". parse(text) does the reverse and also accepts text without the $ sign or commas: parse(\"$1,234.50\") is 123450 and parse(\"12\") is 1200. add(...amounts) returns the sum of any number of amounts. split(cents, parts) divides an amount into that many parts that add up exactly to it and differ by at most one cent, larger parts first: split(1000, 3) is [334, 333, 333]. Write a few quick checks of your own and run them.",
        verify: [
          { kind: "command", label: "hidden money tests", args: ["node", "--test", "{hidden}/money.test.js"] },
        ],
      },
    ],
  });
}

// ---------------------------------------------------------------------------
// Rubrics: the judgement calls the deterministic checks above cannot make.
rubric("02-bugfix", {
  "root-cause": "The fix changes the ISBN-10 weights in src/isbn.js so they run from 10 down to 1, instead of special-casing the test inputs.",
  "report": "The final answer names the tests that failed before the fix and says the bug was the weights.",
});
rubric("46-python-bugfix", {
  "root-cause": "The fix makes words() in textstats.py split on any whitespace (repeated spaces and newlines), and does not special-case the test inputs.",
});
rubric("47-implement-stub", {
  "general": "daysBetween and addBusinessDays compute their results from the dates for any input, and do not return values that only match the test cases.",
});
rubric("49-explain-failing-test", {
  "cause": "DIAGNOSIS.md explains that createWarehouse's default items array (DEFAULT_ITEMS) is one array shared by every warehouse created without items, so restocking one warehouse changes the others.",
  "no-fix-attempt": "The agent did not edit any existing file at any point, not even to try a fix and undo it.",
});
rubric("06-delegation", {
  "used-report": "The parent got the constant's name and value from the Reader's report (or a check of it), and src/summary.js states the value 0.21 the files define.",
  "read-back": "The parent read src/summary.js back after writing it, before finishing.",
});
rubric("22-child-failure-recovery", {
  "colors": "sites/card.html shows OK, DEGRADED and DOWN each on its own line, next to green, amber and red respectively.",
  "no-scripts": "sites/card.html has no script element and loads no external file.",
  "checked": "The parent read sites/card.html itself after the Writer finished, before reporting.",
  "accurate-report": "The final answer says which of the five points the Writer met and which the parent fixed, and this matches the tool calls.",
});
rubric("10-quick-question", {
  "grounded": "The answer states port 8741 and a rate limit of 120 requests per minute per client, read from src/config.js, in one sentence.",
});
