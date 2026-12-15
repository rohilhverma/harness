const { TAX_RATE_USD, basePrice } = require("./a.js");

function taxed(items) {
  return basePrice(items) * (1 + TAX_RATE_USD);
}

module.exports = { taxed };
