// Tracks the items stored in each warehouse.
const DEFAULT_ITEMS = [];

function createWarehouse(name, items = DEFAULT_ITEMS) {
  return { name, items };
}

function restock(warehouse, item) {
  warehouse.items.push(item);
  return warehouse;
}

function count(warehouse) {
  return warehouse.items.length;
}

module.exports = { createWarehouse, restock, count };
