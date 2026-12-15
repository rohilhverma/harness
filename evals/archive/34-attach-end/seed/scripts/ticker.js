// Prints one tick line per second for 45 seconds, then exits.
let tick = 0;
const interval = setInterval(() => {
  tick++;
  console.log("tick " + tick);
  if (tick >= 45) { clearInterval(interval); console.log("ticker done, exiting"); }
}, 1000);
