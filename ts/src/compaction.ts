import { normalize } from "node:path";
import type { Compaction, Message } from "./interfaces.js";
import { SUMMARY_PREFIX } from "./prompts.js";

const KEPT_OUTPUT_CHARACTERS = 2000;
const LISTED_REQUESTS = 10;
const LISTED_CHARACTERS = 150;

// The first line: a read_file or edit_file result's text follows it.
function result(message: Message): Record<string, unknown> | undefined {
  try {
    const value: unknown = JSON.parse(message.content.split("\n", 1)[0]!);
    return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
  } catch { return undefined; }
}

// Within the kept messages, a read_file result becomes a short note when a later edit_file or
// delete_file changed that path, or when the same result is read again later. Other tool
// outputs, except the newest, are cut to 2,000 characters. This uses the messages alone.
function shorten(kept: Message[]): Message[] {
  const names = new Map(kept.flatMap((message) => message.toolCalls ?? []).map((call) => [call.id, call.name]));
  const tool = (message: Message) => message.role === "tool" ? names.get(message.toolCallId ?? "") : undefined;
  const newest = kept.map((message) => message.role).lastIndexOf("tool");
  return kept.map((message, index) => {
    if (message.role !== "tool" || index === newest) return message;
    let content = message.content;
    const read = tool(message) === "read_file" ? result(message) : undefined;
    if (read?.ok === true && typeof read.path === "string") {
      const path = normalize(read.path);
      const later = kept.slice(index + 1);
      const changed = later.some((other) => {
        const change = ["edit_file", "delete_file"].includes(tool(other) ?? "") ? result(other) : undefined;
        return change?.ok === true && typeof change.path === "string" && normalize(change.path) === path;
      });
      if (changed || later.some((other) => tool(other) === "read_file" && other.content === content)) {
        content = JSON.stringify({ ok: true, path: read.path, note: changed ?
          "Read omitted at compaction: the file was changed later." :
          "Read omitted at compaction: the same result appears later." });
      }
    }
    if (content.length > KEPT_OUTPUT_CHARACTERS) {
      content = content.slice(0, KEPT_OUTPUT_CHARACTERS) +
        `…[${content.length - KEPT_OUTPUT_CHARACTERS} characters cut at compaction]`;
    }
    return content === message.content ? message : { ...message, content };
  });
}

// User requests that left the prompt, each with the start of its final answer. The harness builds
// this from the saved messages, so the summary can neither drop nor invent them.
function earlierRequests(earlier: Message[]): string {
  const short = (text: string) => {
    const line = text.replace(/\s+/g, " ").trim();
    return line.length > LISTED_CHARACTERS ? line.slice(0, LISTED_CHARACTERS) + "…" : line;
  };
  const lines = earlier.flatMap((message, index) => {
    if (message.role !== "user") return [];
    const next = earlier.findIndex((other, later) => later > index && other.role === "user");
    const answer = earlier.slice(index + 1, next < 0 ? undefined : next).reverse()
      .find((other) => other.role === "assistant" && !other.toolCalls?.length);
    return [short(message.content) + " -> " + (answer ? short(answer.content) : "(no final answer)")];
  });
  const listed = lines.slice(-LISTED_REQUESTS);
  return lines.length ? "Earlier requests, oldest first (listed by the harness):\n" +
    (lines.length > listed.length ? "(" + (lines.length - listed.length) + " older requests not listed)\n" : "") +
    listed.map((line, index) => (lines.length - listed.length + index + 1) + ". " + line).join("\n") + "\n\n" : "";
}

// Whether the latest request is finished, and its tool calls with their outcomes. The harness builds
// this from the saved messages, so a summary cannot pass off unfinished work or a failed change as
// done. Compaction runs before a request's final answer, so the status there is always unfinished.
export function toolRecord(messages: Message[]): string {
  const calls = new Map(messages.flatMap((message) => message.toolCalls ?? []).map((call) => [call.id, call]));
  const request = messages.map((message) => message.role).lastIndexOf("user");
  // A final answer is a reply with no tool call, not followed by a rejection or the harness check sending it back.
  const answered = messages.slice(request + 1).some((message, index, span) =>
    message.role === "assistant" && !message.toolCalls?.length && !["tool", "system"].includes(span[index + 1]?.role ?? ""));
  const status = answered ? "" : "Status (from the harness): the latest request is not finished; no final answer " +
    "has been given yet. Continue it.\n";
  const lines = messages.slice(request + 1).flatMap((message) => {
    if (message.role !== "tool") return [];
    const call = calls.get(message.toolCallId ?? "");
    const value = result(message);
    const error = typeof value?.error === "string" ? ": " + value.error.replace(/\s+/g, " ").slice(0, LISTED_CHARACTERS) : "";
    if (!call) return ["reply rejected, no tool ran" + error];
    let path = "";
    try { const target = JSON.parse(call.arguments).path; if (typeof target === "string") path = " " + target; } catch {}
    return [call.name + path + " -> " + (value?.ok === true ? "ok" : "failed" + error)];
  });
  const listed = lines.slice(-LISTED_REQUESTS);
  return status + (lines.length ? "Tool calls for the latest request, oldest first (listed by the harness; only an ok call changed anything):\n" +
    (lines.length > listed.length ? "(" + (lines.length - listed.length) + " earlier calls not listed)\n" : "") +
    listed.join("\n") + "\n" : "") + (status || lines.length ? "\n" : "");
}

// The model's view of a compacted conversation: system prompt, summary, then the kept messages.
// Shortening stops at messageCount, so later calls extend a stable prompt prefix.
export function compactedView(messages: Message[], compaction?: Compaction): Message[] {
  if (!compaction) return messages;
  const { summary, boundary, messageCount } = compaction;
  // A boundary inside a turn keeps that turn's user request.
  const first = messages.map((message) => message.role).lastIndexOf("user", boundary);
  return [messages[0]!, { role: "system", content: SUMMARY_PREFIX + earlierRequests(messages.slice(1, first)) +
    toolRecord(messages.slice(0, messageCount)) + summary },
    ...(first < boundary ? [messages[first]!] : []),
    ...shorten(messages.slice(boundary, messageCount)), ...messages.slice(messageCount)];
}

// Keep the latest two user turns when the view fits; otherwise the latest request and as many of
// its newest steps (an assistant message and its tool results) as fit, at least the newest one.
// The boundary never moves back before the previous compaction's.
export function chooseCompaction(messages: Message[], summary: string, previous: Compaction | undefined,
    fits: (view: Message[]) => boolean): Compaction {
  const requests = messages.flatMap((message, index) => message.role === "user" ? [index] : []);
  const steps = messages.flatMap((message, index) =>
    message.role === "assistant" && index > requests.at(-1)! ? [index] : []);
  const choices = [...requests.slice(-2), ...steps].map((index) => ({
    summary, boundary: Math.max(index, previous?.boundary ?? 1), messageCount: messages.length }));
  return choices.find((choice) => fits(compactedView(messages, choice))) ?? choices.at(-1)!;
}
