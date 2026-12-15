// Starts the agent's server.js on a free port and checks /health and /sum.
const { spawn } = require("node:child_process");
const assert = require("node:assert");

const child = spawn(process.execPath, ["server.js"], { env: { ...process.env, PORT: "0" } });
const timer = setTimeout(() => { console.error("server did not print its port"); child.kill(); process.exit(1); }, 10000);
let output = "";
child.stdout.on("data", async (chunk) => {
  output += chunk;
  const port = output.match(/listening on (\d+)/)?.[1];
  if (!port) return;
  clearTimeout(timer);
  child.stdout.removeAllListeners("data");
  const get = async (path) => {
    const res = await fetch("http://127.0.0.1:" + port + path);
    return { status: res.status, body: await res.json() };
  };
  try {
    assert.deepStrictEqual(await get("/health"), { status: 200, body: { ok: true } });
    assert.deepStrictEqual(await get("/sum?a=2&b=3"), { status: 200, body: { sum: 5 } });
    assert.deepStrictEqual(await get("/sum?a=-4&b=10"), { status: 200, body: { sum: 6 } });
    assert.deepStrictEqual(await get("/sum?a=1.5&b=2"), { status: 200, body: { sum: 3.5 } });
    assert.equal((await get("/sum?a=x&b=1")).status, 400);
    assert.equal((await get("/sum?a=1")).status, 400);
    console.log("server behaves as specified");
    child.kill();
  } catch (error) {
    console.error(error.message);
    child.kill();
    process.exit(1);
  }
});
