const test = require("node:test");
const assert = require("node:assert");
const { isValidISBN10 } = require("../src/isbn.js");

test("accepts a valid all-digit ISBN", () => {
  assert.equal(isValidISBN10("0306406152"), true);
});

test("accepts a valid ISBN ending in X", () => {
  assert.equal(isValidISBN10("048665088X"), true);
});

test("accepts hyphenated input", () => {
  assert.equal(isValidISBN10("0-306-40615-2"), true);
});

test("rejects a wrong checksum", () => {
  assert.equal(isValidISBN10("048665089X"), false);
  assert.equal(isValidISBN10("0306406153"), false);
});

test("rejects wrong-length input", () => {
  assert.equal(isValidISBN10("abc"), false);
  assert.equal(isValidISBN10("03064061523"), false);
  assert.equal(isValidISBN10("03064061"), false);
});
