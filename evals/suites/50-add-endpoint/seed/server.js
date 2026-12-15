// Small JSON API. Start it with: node server.js  (port from PORT, default 3000)
const http = require("node:http");

function send(res, status, body) {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify(body));
}

const server = http.createServer((req, res) => {
  const url = new URL(req.url, "http://localhost");
  if (req.method === "GET" && url.pathname === "/health") {
    return send(res, 200, { ok: true });
  }
  send(res, 404, { error: "not found" });
});

server.listen(Number(process.env.PORT ?? 3000), () => console.log("listening on " + server.address().port));
