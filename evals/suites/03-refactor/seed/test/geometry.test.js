const test = require("node:test");
const assert = require("node:assert");
const { circleArea, describeCircle, cylinderVolume, wheelStats, calcAll } = require("../src/geometry.js");

const close = (a, b, label) => assert.ok(Math.abs(a - b) < 1e-9, label + " " + a + " vs " + b);

test("circleArea", () => close(circleArea(2), 3.14159 * 4, "area"));
test("describeCircle keeps public shape", () => {
  const got = describeCircle(3);
  assert.deepEqual(Object.keys(got).sort(), ["area", "circumference", "diameter"]);
  close(got.diameter, 6, "diameter");
  close(got.circumference, 3.14159 * 6, "circumference");
  close(got.area, 3.14159 * 9, "area");
});
test("cylinderVolume", () => close(cylinderVolume(3, 10), 3.14159 * 6 * 10, "volume"));
test("wheelStats", () => {
  const got = wheelStats(0.5);
  close(got.diameter, 1, "diameter");
  close(got.circumference, 3.14159, "circumference");
  close(got.rotationsPerKm, 100000 / 3.14159, "rotations");
});
test("calcAll ties the pieces together", () => {
  const got = calcAll(2, 5);
  assert.deepEqual(Object.keys(got).sort(), ["circle", "cylinder", "wheel"]);
  close(got.cylinder, 3.14159 * 4 * 5, "cylinder");
  close(got.wheel.circumference, 3.14159 * 4, "wheel");
});
