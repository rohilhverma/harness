const test = require("node:test");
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
