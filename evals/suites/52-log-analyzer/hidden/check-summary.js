// Runs the agent's analyze.js and compares summary.json with the expected summary.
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
