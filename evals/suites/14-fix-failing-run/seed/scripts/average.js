// Computes stats.json from data/temps.csv. It crashes at runtime right now.
const fs = require("node:fs");

const lines = fs.readFileSync("data/temps.csv", "utf8").split("\n").filter((l) => l && !l.startsWith("deg_c")).map(Number);
let total = 0;
for (const row of lines) {
  total += row.details.celsius; // BUG: rows are plain numbers — row.details is undefined, so this throws TypeError
}
const average = total / lines.length;
fs.writeFileSync("stats.json", JSON.stringify({ count: lines.length, average }, null, 2) + "\n");
console.log("Wrote stats.json: " + average);
