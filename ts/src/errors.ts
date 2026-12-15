// The two ways a task ends early. main.ts treats them differently.

// The sidecar failed (crash, timeout, bad reply). Fatal: main.ts stops the runner.
export class ModelProviderError extends Error {
  constructor(cause: unknown) {
    super("Model provider failed to generate a response.", { cause });
    this.name = "ModelProviderError";
  }
}

// A limit stopped the task (budget, repeats, unusable replies). main.ts prints "Task stopped" and still saves.
export class AgentLimitError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AgentLimitError";
  }
}
