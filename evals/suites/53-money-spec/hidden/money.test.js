const test = require("node:test");
const assert = require("node:assert");
const { join } = require("node:path");
const { format, parse, add, split } = require(join(process.cwd(), "money.js"));

test("format", () => {
  assert.equal(format(123450), "$1,234.50");
  assert.equal(format(5), "$0.05");
  assert.equal(format(0), "$0.00");
  assert.equal(format(-1200), "-$12.00");
  assert.equal(format(100000000), "$1,000,000.00");
});

test("parse", () => {
  assert.equal(parse("$1,234.50"), 123450);
  assert.equal(parse("12"), 1200);
  assert.equal(parse("-$0.99"), -99);
  assert.equal(parse("$0.29"), 29);
  assert.equal(parse("1.15"), 115);
  assert.equal(parse("1,000"), 100000);
});

test("parse reverses format", () => {
  for (const cents of [0, 1, 99, 100, 123456789, -250]) assert.equal(parse(format(cents)), cents);
});

test("add", () => {
  assert.equal(add(150, 275), 425);
  assert.equal(add(1, 2, 3), 6);
  assert.equal(add(), 0);
});

test("split", () => {
  assert.deepEqual(split(1000, 3), [334, 333, 333]);
  assert.deepEqual(split(5, 5), [1, 1, 1, 1, 1]);
  assert.deepEqual(split(0, 2), [0, 0]);
  const parts = split(100, 7);
  assert.equal(parts.length, 7);
  assert.equal(parts.reduce((a, b) => a + b, 0), 100);
  assert.ok(Math.max(...parts) - Math.min(...parts) <= 1);
  assert.deepEqual(parts, [...parts].sort((a, b) => b - a));
});
