// Cart totals. Items are { name, cents, quantity }.
function calcTotal(items) {
  return items.reduce((sum, item) => sum + item.cents * item.quantity, 0);
}

module.exports = { calcTotal };
