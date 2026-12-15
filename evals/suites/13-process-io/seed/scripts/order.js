// Interactive order-taking script. Answers arrive on stdin, one per prompt.
const fs = require("node:fs");
const readline = require("node:readline");

const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
rl.question("What is your name? ", (name) => {
  rl.question("How many items? ", (count) => {
    const items = parseInt(count, 10);
    if (Number.isNaN(items)) {
      console.error("That was not a number: " + count);
      rl.close();
      process.exit(1);
    }
    fs.writeFileSync("receipt.txt", "Customer: " + name.trim() + "\nItems: " + items + "\n");
    console.log("Wrote receipt.txt for " + name.trim() + " (" + items + " items).");
    rl.close();
  });
});
