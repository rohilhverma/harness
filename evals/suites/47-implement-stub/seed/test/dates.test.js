const test = require("node:test");
const assert = require("node:assert");
const { daysBetween, addBusinessDays } = require("../src/dates.js");

test("daysBetween counts whole days", () => {
  assert.equal(daysBetween("2026-01-01", "2026-01-31"), 30);
  assert.equal(daysBetween("2026-03-01", "2026-02-01"), -28);
  assert.equal(daysBetween("2024-02-28", "2024-03-01"), 2);
  assert.equal(daysBetween("2026-03-07", "2026-03-09"), 2);
});

test("addBusinessDays skips weekends", () => {
  assert.equal(addBusinessDays("2026-12-10", 0), "2026-12-10");
  assert.equal(addBusinessDays("2026-12-10", 1), "2026-12-11");
  assert.equal(addBusinessDays("2026-12-11", 1), "2026-12-14");
  assert.equal(addBusinessDays("2026-12-10", 3), "2026-12-15");
  assert.equal(addBusinessDays("2026-12-31", 2), "2027-01-04");
});
