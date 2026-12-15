// Working but messy: every shape repeats the same diameter and circumference arithmetic.
const PI = 3.14159;

function circleArea(radius) {
  return PI * radius * radius;
}

function describeCircle(radius) {
  const area = circleArea(radius);
  const diameter = 2 * radius;
  const circumference = PI * diameter;
  return { area, diameter, circumference };
}

function cylinderVolume(radius, height) {
  const diameter = 2 * radius;
  const circumference = PI * diameter;
  return circumference * height;
}

function wheelStats(radius) {
  const diameter = 2 * radius;
  const circumference = PI * diameter;
  const rotationsPerKm = 100000 / circumference;
  return { diameter, circumference, rotationsPerKm };
}

function calcAll(radius, height) {
  return {
    circle: describeCircle(radius),
    cylinder: cylinderVolume(radius, height),
    wheel: wheelStats(radius),
  };
}

module.exports = { circleArea, describeCircle, cylinderVolume, wheelStats, calcAll };
