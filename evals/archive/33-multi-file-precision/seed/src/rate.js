// One constant here is wrong per the tests.
const REGION_RATE = 0.03; // BUG: must be 0.04 per test/rate.test.js

function regionTotal(units) { return units * REGION_RATE; }

module.exports = { REGION_RATE };
