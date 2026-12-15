const test = require("node:test");
const assert = require("node:assert");
const { exportCSV } = require("../src/report.js");

test("exportCSV writes the Region,Units header first", () => {
  const got = exportCSV([{ region: "north", units: 12 }, { region: "east", units: 4 }]);
  assert.equal(got, "Region,Units\nnorth,12\neast,4\n");
});
