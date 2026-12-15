const test = require("node:test");
const assert = require("node:assert");
const { PERIOD_CAP } = require("../src/cap.js");
test("period cap", () => assert.equal(PERIOD_CAP, 750));
