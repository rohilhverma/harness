// Validates 10-character ISBNs (digits, with X allowed as the final character).
function isValidISBN10(input) {
  const clean = String(input).replace(/[- ]/g, "");
  if (!/^\d{9}[\dX]$/.test(clean)) return false;
  let sum = 0;
  for (let i = 0; i < 10; i++) {
    const character = clean[i];
    const value = character === "X" ? 10 : character.charCodeAt(0) - 48;
    sum += value * (9 - i); // BUG: weights must be 10..1 (the final character carries weight 1)
  }
  return sum % 11 === 0;
}

module.exports = { isValidISBN10 };
