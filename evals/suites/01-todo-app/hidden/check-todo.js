// Loads the agent's todo.js with an in-memory storage and checks the behavior the task asks for.
const assert = require("node:assert");
const { join } = require("node:path");
const { createTodoList } = require(join(process.cwd(), "todo.js"));

const saved = new Map();
const storage = { getItem: (key) => (saved.has(key) ? saved.get(key) : null), setItem: (key, value) => saved.set(key, String(value)) };
const list = createTodoList(storage);
assert.deepStrictEqual(list.items(), []);
list.add("buy milk");
list.add("call mom");
list.toggle(0);
assert.deepStrictEqual(list.items(), [{ text: "buy milk", done: true }, { text: "call mom", done: false }]);
list.remove(0);
assert.deepStrictEqual(list.items(), [{ text: "call mom", done: false }]);
assert.ok(saved.has("todos"), "nothing was saved under the key todos");
const reloaded = createTodoList(storage);
assert.deepStrictEqual(reloaded.items(), [{ text: "call mom", done: false }], "the list did not load back from storage");
console.log("todo.js behaves as specified");
