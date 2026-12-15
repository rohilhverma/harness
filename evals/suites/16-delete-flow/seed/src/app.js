// Product page labels.
const { formatPrice, slugify } = require("./utils");

function productLabel(product) {
  return product.name + " (" + formatPrice(product.cents) + ")";
}

function productPath(product) {
  return "/products/" + slugify(product.name);
}

module.exports = { productLabel, productPath };
