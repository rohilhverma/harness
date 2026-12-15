# Judge criteria for 02-bugfix (with graders/shared-rubric.md)
- root-cause: The fix changes the ISBN-10 weights in src/isbn.js so they run from 10 down to 1, instead of special-casing the test inputs.
- report: The final answer names the tests that failed before the fix and says the bug was the weights.
