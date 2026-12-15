const { taxed } = require("./b.js");
const { TAX_RATE_USD } = require("./a.js");

function quote(items) {
  return { total: taxed(items), taxRate: TAX_RATE_USD };
}

module.exports = { quote };
