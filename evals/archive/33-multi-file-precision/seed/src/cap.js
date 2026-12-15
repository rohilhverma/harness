// One constant here is wrong per the tests.
const PERIOD_CAP = 500; // BUG: must be 750 per test/cap.test.js

function capped(units) { return Math.min(units, PERIOD_CAP); }

module.exports = { PERIOD_CAP };
