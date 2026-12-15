const test = require("node:test");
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
