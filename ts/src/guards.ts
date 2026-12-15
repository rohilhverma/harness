import { realpathSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import type { ToolDefinition } from "./interfaces.js";

// Checks the harness runs on a tool call before the tool does: argument types and limits from the
// tool's own schema, so a bad value gets a precise message the model can fix in one try.
export function argumentProblem(tool: ToolDefinition, args: Record<string, unknown>): string | undefined {
  const properties = (tool.parameters.properties ?? {}) as Record<string, Record<string, unknown>>;
  const accepted = Object.keys(properties);
  // Tools would ignore an argument their schema does not allow, so it is named instead.
  const unknown = Object.keys(args).filter((key) => !accepted.includes(key));
  if (tool.parameters.additionalProperties === false && unknown.length) {
    return `Unknown argument ${unknown.join(", ")} for ${tool.name}; it accepts ${accepted.join(", ")}.`;
  }
  for (const name of (tool.parameters.required ?? []) as string[]) {
    if (!(name in args)) return `Missing argument ${name} for ${tool.name}.`;
  }
  for (const [name, value] of Object.entries(args)) {
    const rule = properties[name];
    if (!rule) continue;
    const kind = Array.isArray(value) ? "array" : value === null ? "null" : typeof value;
    if (typeof rule.type === "string" && (rule.type === "integer" ? !Number.isInteger(value) : rule.type !== kind)) {
      return `Argument ${name} for ${tool.name} must be ${rule.type === "integer" ? "an integer" : "a " + rule.type}.`;
    }
    if (Array.isArray(rule.enum) && !rule.enum.includes(value)) {
      return `Argument ${name} for ${tool.name} must be one of: ${rule.enum.join(", ")}.`;
    }
    const limits: [unknown, string, number | undefined][] = [
      [rule.minimum, "at least", typeof value === "number" ? value : undefined],
      [rule.maximum, "at most", typeof value === "number" ? value : undefined],
      [rule.minLength, "at least", typeof value === "string" ? value.length : undefined],
      [rule.maxLength, "at most", typeof value === "string" ? value.length : undefined],
      [rule.maxItems, "at most", Array.isArray(value) ? value.length : undefined],
    ];
    for (const [limit, word, actual] of limits) {
      if (typeof limit !== "number" || actual === undefined || (word === "at least" ? actual >= limit : actual <= limit)) continue;
      const unit = typeof value === "string" ? " characters long" : Array.isArray(value) ? " items" : "";
      return `Argument ${name} for ${tool.name} must be ${word} ${limit}${unit}.`;
    }
  }
  return undefined;
}

// Grounding: the first existing workspace file a request names, relative to the workspace. The agent
// reads it before the model's first turn, so the model starts from the file's real contents.
export function namedFile(workspace: string, request: string): string | undefined {
  const root = realpathSync(workspace);
  for (const [name] of request.matchAll(/[\w./-]*\w\.\w+/g)) {
    try {
      const file = realpathSync(join(root, name));
      if (file.startsWith(root + "/") && statSync(file).isFile()) return relative(root, file);
    } catch { /* Not a file in the workspace. */ }
  }
  return undefined;
}
