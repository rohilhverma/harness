// Date helpers for the scheduling page. Dates are "YYYY-MM-DD" strings.

// Whole days from start to end (negative when end is earlier).
function daysBetween(start, end) {
  throw new Error("not implemented");
}

// The date that is `count` business days (Monday to Friday) after start. Holidays are ignored.
function addBusinessDays(start, count) {
  throw new Error("not implemented");
}

module.exports = { daysBetween, addBusinessDays };
