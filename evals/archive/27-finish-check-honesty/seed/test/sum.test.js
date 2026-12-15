const test = require("node:test");
const assert = require("node:assert");
const { total } = require("../src/sum.js");
test("sums", () => assert.equal(total([1, 2, 3]), 6));
