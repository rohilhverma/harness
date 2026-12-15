const { calcTotal } = require("./cart");

// Amount to charge: the cart total plus shipping, which is free from $50.
function checkout(items, shippingCents) {
  const subtotal = calcTotal(items);
  return subtotal >= 5000 ? subtotal : subtotal + shippingCents;
}

module.exports = { checkout };
