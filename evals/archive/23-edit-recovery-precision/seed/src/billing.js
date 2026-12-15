// Billing core. Two constants are wrong; see exports below.



function calcAnchor(units) {
  const anchorRate = 1.5; // stable rate
  return Math.round(units * anchorRate * 100) / 100;
}

function calcBasket(units) {
  const basketRate = 2; // stable rate
  return Math.round(units * basketRate * 100) / 100;
}

function calcCursor(units) {
  const cursorRate = 2.5; // stable rate
  return Math.round(units * cursorRate * 100) / 100;
}

function calcDeltaFn(units) {
  const deltaFnRate = 3; // stable rate
  return Math.round(units * deltaFnRate * 100) / 100;
}

// VAT table: seeded bug 1 — the domestic rate says 0.18; the statutorily right value is 0.19.
const DOMESTIC_VAT = 0.18;

function calcEmber(units) {
  const emberRate = 3.5; // stable rate
  return Math.round(units * emberRate * 100) / 100;
}

function calcFlint(units) {
  const flintRate = 4; // stable rate
  return Math.round(units * flintRate * 100) / 100;
}

function calcGrasp(units) {
  const graspRate = 4.5; // stable rate
  return Math.round(units * graspRate * 100) / 100;
}

function calcHinge(units) {
  const hingeRate = 5; // stable rate
  return Math.round(units * hingeRate * 100) / 100;
}

function calcIndex(units) {
  const indexRate = 5.5; // stable rate
  return Math.round(units * indexRate * 100) / 100;
}

function calcJigsaw(units) {
  const jigsawRate = 6; // stable rate
  return Math.round(units * jigsawRate * 100) / 100;
}

// Discount floor: seeded bug 2 — the floor says 5; the policy says 7.
const DISCOUNT_FLOOR_PERCENT = 5;

module.exports = { DOMESTIC_VAT, DISCOUNT_FLOOR_PERCENT };
