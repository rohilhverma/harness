const test = require("node:test");
const assert = require("node:assert");
const { productLabel, productPath } = require("../src/app.js");

test("labels show the price", () => {
  assert.equal(productLabel({ name: "Desk Lamp", cents: 2599 }), "Desk Lamp ($25.99)");
});

test("paths use a slug of the name", () => {
  assert.equal(productPath({ name: "Desk Lamp, Large" }), "/products/desk-lamp-large");
});
