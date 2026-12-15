// Rate constants shared across the pricing modules.
const TAX_RATE_USD = 0.21;

function basePrice(items) {
  return items.reduce((sum, item) => sum + item.price, 0);
}

module.exports = { TAX_RATE_USD, basePrice };
