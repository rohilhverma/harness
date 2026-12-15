const { calcTotal } = require("./cart");

// One line per item, then the total.
function invoiceLines(items) {
  const lines = items.map((item) => item.quantity + " x " + item.name);
  lines.push("Total: " + calcTotal(items));
  return lines;
}

module.exports = { invoiceLines };
