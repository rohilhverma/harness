// Runtime configuration for the HTTP edge.
const HTTP_PORT = 8741;
const RATE_LIMIT = 120; // requests per minute, per client

module.exports = { HTTP_PORT, RATE_LIMIT };
