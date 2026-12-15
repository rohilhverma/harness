const test = require("node:test");
const assert = require("node:assert");
const { REGION_RATE } = require("../src/rate.js");
test("region rate", () => assert.equal(REGION_RATE, 0.04));
