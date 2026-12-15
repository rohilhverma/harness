// Shared helpers.
function formatPrice(cents) {
  return "$" + (cents / 100).toFixed(2);
}

function legacyRound(value) {
  return Math.round(value * 10) / 10;
}

function slugify(text) {
  return text.toLowerCase().trim().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
}

function oldFormatDate(date) {
  return date.toISOString().slice(0, 10).split("-").reverse().join("/");
}

module.exports = { formatPrice, legacyRound, slugify, oldFormatDate };
