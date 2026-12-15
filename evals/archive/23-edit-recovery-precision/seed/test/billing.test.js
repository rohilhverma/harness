const test = require("node:test");
const assert = require("node:assert");
const { DOMESTIC_VAT, DISCOUNT_FLOOR_PERCENT } = require("../src/billing.js");
test("domestic VAT", () => assert.equal(DOMESTIC_VAT, 0.19));
test("discount floor", () => assert.equal(DISCOUNT_FLOOR_PERCENT, 7));
