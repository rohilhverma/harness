// Vitest settings for the harness evals (evals.test.mjs). Runs share the one local model, so tests run one at a time.
export default {
  test: {
    root: import.meta.dirname,
    include: ["evals.test.mjs"],
    globals: true,
    testTimeout: 60 * 60 * 1000, // A suite can take up to about 25 minutes.
    fileParallelism: false,
    maxWorkers: 1,
    sequence: { concurrent: false },
  },
};
