import type { ChildProcessWithoutNullStreams } from "node:child_process";
import { realpathSync } from "node:fs";
import { relative } from "node:path";
import { StringDecoder } from "node:string_decoder";
import type { ToolDefinition } from "../interfaces.js";
import { saveOutput } from "./outputs.js";
import { killProgramGroup, startProgram } from "./processManager.js";
import { COMMAND_PARAMETERS, commandEnv, prepareCommand } from "./commands.js";

const DEFAULT_WAIT_SECONDS = 10;
const MAX_WAIT_SECONDS = 60;
const QUIET_MS = 1000;
const MAX_RUNNING = 4;
const KEPT_CHARACTERS = 256 * 1024; // Of each stream's unread output, the first and the latest this many.
const INLINE_END_CHARACTERS = 2000;
const RECENT_CHARACTERS = 2000; // Of both streams' latest output, read or not, shown when the user attaches.
const STREAMS = ["stdout", "stderr"] as const;
// The fields each process action takes besides action.
const FIELDS: Record<string, string[]> = {
  list: [], read: ["process_id", "wait_seconds"], send_input: ["process_id", "text", "wait_seconds"], stop: ["process_id"],
};

interface Program {
  command: string;
  cwd: string; // Relative to the workspace.
  child: ChildProcessWithoutNullStreams;
  started: number;
  unread: Record<"stdout" | "stderr", { head: string; tail: string; omitted: number }>;
  recent: string;
  lastOutput: number;
  partialLine: boolean; // The latest output ends without a line break, as a prompt does.
  stopped: boolean;
  end?: { code: number | null; signal: NodeJS.Signals | null; error?: string }; // Set once its output has closed.
}

const message = (error: unknown) => (error instanceof Error ? error.message : String(error)).slice(0, 2000);

// Splits a command line into words as a shell does for plain words, quotes and backslashes, but
// starts no shell, so operators that would need one are rejected.
function splitCommand(line: string): string[] | string {
  const words: string[] = [];
  let word = "";
  let inWord = false;
  let quote = "";
  for (let index = 0; index < line.length; index++) {
    const character = line[index]!;
    if (quote) {
      if (character === quote) quote = "";
      else if (quote === '"' && character === "\\" && ['"', "\\"].includes(line[index + 1] ?? "")) word += line[++index];
      else word += character;
    } else if (character === "'" || character === '"') {
      quote = character;
      inWord = true;
    } else if (character === "\\" && index + 1 < line.length) {
      word += line[++index];
      inWord = true;
    } else if (/\s/.test(character)) {
      if (inWord) words.push(word);
      word = "";
      inWord = false;
    } else if ("|&;<>()$`".includes(character)) {
      return "exec starts one program without a shell, so | & ; < > ( ) $ and ` are not supported. Run one command " +
        "per call, and quote an argument that contains one of these characters.";
    } else {
      word += character;
      inWord = true;
    }
  }
  if (quote) return "The command has an unclosed " + quote + " quote.";
  if (inWord) words.push(word);
  return words;
}

const waitSeconds = (value: unknown) =>
  typeof value === "number" && value >= 0 && value <= MAX_WAIT_SECONDS ? value : undefined;

// Waits until the program ends, or has printed part of a line (as a prompt does) and then nothing for
// a second, or `seconds` pass. A pause after a full line does not count: npm test prints its header,
// then nothing until the tests finish.
async function settle(program: Program, seconds: number): Promise<void> {
  const since = Date.now();
  while (!program.end && Date.now() - since < seconds * 1000 &&
      !(program.partialLine && Date.now() - Math.max(since, program.lastOutput) >= QUIET_MS)) {
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

// How an ended program ended, for the user's /attach.
function endText(id: string, program: Program): string {
  const end = program.end!;
  return (program.partialLine ? "\n" : "") + id + " has ended (" +
    (end.error ?? (end.signal ? "terminated by " + end.signal : "exit code " + end.code)) + ").";
}

// exec starts programs and process works with them afterwards. A program keeps running after the call
// that started it, across tasks, until it ends, the model or the user stops it, or stopAll runs when
// the conversation changes or the harness exits. Each keeps its unread stdout and stderr until a call
// returns them.
export function createExecTools(workspaceRoot: string) {
  const root = realpathSync(workspaceRoot);
  const programs = new Map<string, Program>();
  let started = 0;
  // The program the user is attached to: its output is also printed as it arrives.
  let attached: { program: Program; ended(text: string): void } | undefined;

  const keep = (program: Program, name: "stdout" | "stderr", text: string) => {
    if (!text) return;
    program.lastOutput = Date.now();
    program.partialLine = !text.endsWith("\n");
    program.recent = (program.recent + text).slice(-RECENT_CHARACTERS);
    if (attached?.program === program) process[name].write(text);
    const unread = program.unread[name];
    const room = Math.max(KEPT_CHARACTERS - unread.head.length, 0);
    unread.head += text.slice(0, room);
    unread.tail += text.slice(room);
    if (unread.tail.length > KEPT_CHARACTERS) {
      unread.omitted += unread.tail.length - KEPT_CHARACTERS;
      unread.tail = unread.tail.slice(-KEPT_CHARACTERS);
    }
  };

  // Returns the unread output and the program's state; an ended program is then forgotten. Long
  // output keeps its ends inline and is saved in full for read_file, with the full text saved for read_file.
  const report = async (id: string, program: Program) => {
    const end = program.end;
    const streams: Record<string, string> = {};
    const full_output: Partial<Record<"stdout" | "stderr", string>> = {};
    for (const name of STREAMS) {
      const { head, tail, omitted } = program.unread[name];
      program.unread[name] = { head: "", tail: "", omitted: 0 };
      let text = head + (omitted ? "\n…[" + omitted + " characters dropped while unread]…\n" : "") + tail;
      if (text.length > 2 * INLINE_END_CHARACTERS) {
        const path = await saveOutput(root, "exec-" + id + "-" + name, text).catch((error: unknown) => "(not saved: " + message(error) + ")");
        full_output[name] = path;
        text = text.slice(0, INLINE_END_CHARACTERS) + "\n…[" + (text.length - 2 * INLINE_END_CHARACTERS) +
          " characters omitted; full " + name + ": " + path + "]…\n" + text.slice(-INLINE_END_CHARACTERS);
      }
      streams[name] = text;
    }
    const notes = [
      ...(end ? [] : ["Still running after " + Math.round((Date.now() - program.started) / 1000) + " s, and it keeps " +
        "running after this call: a window or server stays open for the user. Use process read to wait for more output " +
        "(wait_seconds up to 60), send_input to answer a prompt, or stop to end it." +
        (program.partialLine ? " It may be waiting for input." : "")]),
      // "Read the full_output file" was taken for a file named full_output; the note names the path itself.
      ...(Object.keys(full_output).length ? ["The middle of the output is not shown. To see it, read " +
        Object.values(full_output).join(" or ") + " with read_file; its line numbers match the output."] : []),
    ];
    const error = !end || program.stopped ? undefined : end.error ??
      (end.signal ? "Command terminated by " + end.signal + "." : end.code !== 0 ? "Command exited with code " + end.code + "." : undefined);
    if (end) programs.delete(id);
    // The note and error come before the output, so they survive when compaction cuts older tool results.
    return { ok: !error, ...(end ? {} : { process_id: id }), state: !end ? "running" : program.stopped ? "stopped" : "exited",
      exit_code: end?.code ?? null, ...(Object.keys(full_output).length ? { full_output } : {}),
      ...(notes.length ? { note: notes.join(" ") } : {}), ...(error ? { error } : {}), ...streams };
  };

  // What process list and the user's /ps show.
  const rows = () => [...programs].map(([id, program]) => ({ process_id: id, command: program.command,
    cwd: program.cwd, state: !program.end ? "running" : program.stopped ? "stopped" : "exited",
    seconds: Math.round((Date.now() - program.started) / 1000) }));

  // Kills the program unless it has ended, then waits up to 2 s for its output to close.
  const stopAndWait = async (program: Program) => {
    if (!program.end) {
      program.stopped = true;
      killProgramGroup(program.child);
    }
    for (let waited = 0; !program.end && waited < 2000; waited += 50) await new Promise((resolve) => setTimeout(resolve, 50));
  };

  const find = (id: string) => {
    const program = programs.get(id);
    if (!program) throw new Error("No program " + id + " (known: " + ([...programs.keys()].join(", ") || "none") + ").");
    return program;
  };

  const exec: ToolDefinition = {
    name: "exec",
    description: "Run a command in the workspace, such as \"npm test\" or \"python3 app.py\". It starts one program " +
      "without a shell: pipes, redirects, &&, ; and $ are not supported; quote an argument that contains spaces. " +
      "Programs: " + COMMAND_PARAMETERS.command.enum.join(", ") + ". python3 and node run a script file in the workspace, " +
      "or tests with python3 -m unittest|pytest and node --test; inline code (-c, -e) is not allowed. Returns when the " +
      "program ends, when it prints a prompt and waits, or after wait_seconds. A program still running then keeps running " +
      "with a process_id: use the process tool to read its output, answer its prompts or stop it. stdout and stderr are " +
      "returned separately; output longer than 4,000 characters keeps its first and last 2,000 inline and is saved in " +
      "full under .harness/outputs, named in full_output, for read_file. At most 4 programs run at once; they stop when " +
      "the conversation changes or the harness exits. Project scripts are trusted code; this does not provide " +
      "filesystem or network isolation.",
    parameters: {
      type: "object",
      properties: {
        command: { type: "string", minLength: 1, maxLength: 2000, description: "The command line, such as python3 app.py --port 8000." },
        cwd: COMMAND_PARAMETERS.cwd,
        stdin: { type: "string", maxLength: 8192, description: "Text sent to the program's input, which is then closed. Omit it to keep the input open for process send_input." },
        wait_seconds: { type: "number", minimum: 0, maximum: MAX_WAIT_SECONDS, default: DEFAULT_WAIT_SECONDS,
          description: "How long to wait at most before returning while the program keeps running. 0 returns at once, for an app or server the user will use." },
      },
      required: ["command"],
      additionalProperties: false,
    },
    async execute({ command, cwd = ".", stdin, wait_seconds = DEFAULT_WAIT_SECONDS }) {
      if (typeof command !== "string" || !command.trim() || command.length > 2000 || /[\0\r\n]/.test(command)) {
        return { ok: false, error: "command must be one line of at most 2,000 characters, such as python3 app.py." };
      }
      if (stdin !== undefined && (typeof stdin !== "string" || stdin.length > 8192)) {
        return { ok: false, error: "stdin must be a string of at most 8,192 characters." };
      }
      const seconds = waitSeconds(wait_seconds);
      if (seconds === undefined) return { ok: false, error: "wait_seconds must be a number from 0 to 60." };
      const words = splitCommand(command);
      if (typeof words === "string") return { ok: false, error: words };
      const running = [...programs].filter(([, program]) => !program.end).map(([id, program]) => id + " (" + program.command + ")");
      if (running.length >= MAX_RUNNING) {
        return { ok: false, error: "Already running: " + running.join(", ") + ". Stop one with process stop first." };
      }
      let prepared;
      try { prepared = await prepareCommand(root, { command: words[0], args: words.slice(1), cwd }); } catch (error) {
        return { ok: false, error: message(error) };
      }
      if (!("executable" in prepared)) return { ok: false, error: prepared.error };
      // A model relaunched a server that was still running until the copies filled every slot.
      const where = relative(root, prepared.directory) || ".";
      const same = [...programs].find(([, program]) => !program.end && program.command === command.trim() && program.cwd === where);
      if (same) {
        return { ok: false, error: `${command.trim()} is already running as ${same[0]}. Use process read to see its ` +
          "output, or process stop to end it before starting it again." };
      }
      // Python buffers output written to a pipe; unbuffered, each prompt arrives as soon as it is printed.
      const child = startProgram(prepared.executable, prepared.args, prepared.directory,
        { ...commandEnv(prepared.directory, root), PYTHONUNBUFFERED: "1" });
      const id = "p" + ++started;
      const program: Program = { command: command.trim(), cwd: relative(root, prepared.directory) || ".", child,
        started: Date.now(), unread: { stdout: { head: "", tail: "", omitted: 0 }, stderr: { head: "", tail: "", omitted: 0 } },
        recent: "", lastOutput: 0, partialLine: false, stopped: false };
      programs.set(id, program);
      for (const name of STREAMS) {
        const decoder = new StringDecoder("utf8");
        child[name].on("data", (chunk: Buffer) => keep(program, name, decoder.write(chunk)));
      }
      child.stdin.on("error", () => {}); // The program may end before reading its input.
      child.on("error", (error) => { program.end ??= { code: null, signal: null, error: message(error) }; });
      child.on("close", (code, signal) => {
        program.end = { code, signal, error: program.end?.error };
        if (attached?.program === program) {
          const { ended } = attached;
          attached = undefined;
          ended(endText(id, program));
        }
      });
      // Qwen escaped line breaks twice in a live test; text without a real line break gets its "\n" as breaks.
      if (typeof stdin === "string") child.stdin.end(stdin.includes("\n") ? stdin : stdin.replaceAll("\\n", "\n"));
      console.log("[exec] " + id + ": " + program.command + " (cwd: " + program.cwd + ")");
      await settle(program, seconds);
      return report(id, program);
    },
  };

  const processTool: ToolDefinition = {
    name: "process",
    description: "Work with programs started by exec. list: programs still running or with unread output. read: wait " +
      "for and return new output. send_input: type text into the program, with Enter added, and return its reply. " +
      "stop: end the program. read and send_input return when the program ends, when it prints a prompt and waits, " +
      "or after wait_seconds.",
    parameters: {
      type: "object",
      properties: {
        action: { type: "string", enum: Object.keys(FIELDS) },
        process_id: { type: "string", description: "The process_id from exec, such as p1. Needed by read, send_input and stop." },
        text: { type: "string", maxLength: 2000, description: "For send_input: the line to type; Enter is added." },
        wait_seconds: { type: "number", minimum: 0, maximum: MAX_WAIT_SECONDS, default: DEFAULT_WAIT_SECONDS,
          description: "For read and send_input: how long to wait at most." },
      },
      required: ["action"],
      additionalProperties: false,
    },
    async execute(args) {
      const { action, process_id: id, text, wait_seconds = DEFAULT_WAIT_SECONDS } = args;
      const fields = typeof action === "string" && Object.hasOwn(FIELDS, action) ? FIELDS[action]! : undefined;
      if (!fields) return { ok: false, error: "action must be list, read, send_input or stop." };
      const extra = Object.keys(args).filter((key) => key !== "action" && !fields.includes(key));
      if (extra.length) {
        return { ok: false, error: action + " takes " + (fields.length ? fields.join(", ") : "no other fields") + "; remove " + extra.join(", ") + "." };
      }
      if (action === "list") return { ok: true, processes: rows() };
      if (id === undefined) return { ok: false, error: action + " needs process_id." };
      const program = typeof id === "string" ? programs.get(id) : undefined;
      if (!program) {
        return { ok: false, error: "No program " + String(JSON.stringify(id)) + " (known: " +
          ([...programs.keys()].join(", ") || "none") + "). Start one with exec." };
      }
      if (action === "stop") {
        await stopAndWait(program);
        return report(id as string, program);
      }
      const seconds = waitSeconds(wait_seconds);
      if (seconds === undefined) return { ok: false, error: "wait_seconds must be a number from 0 to 60." };
      if (action === "send_input") {
        if (typeof text !== "string" || text.length > 2000) return { ok: false, error: "send_input needs text of at most 2,000 characters." };
        if (program.end) return { ...await report(id as string, program), ok: false, error: id + " had already ended; nothing was sent." };
        if (program.child.stdin.writableEnded) return { ok: false, error: "exec closed the input of " + id + " after its stdin text; nothing was sent." };
        // Qwen escaped line breaks twice in a live test; text without a real line break gets its "\n" as breaks.
        const line = text.includes("\n") ? text : text.replaceAll("\\n", "\n");
        program.child.stdin.write(line.endsWith("\n") ? line : line + "\n");
      }
      await settle(program, seconds);
      return report(id as string, program);
    },
  };

  return {
    tools: [exec, processTool],
    stopAll() {
      attached = undefined;
      for (const program of programs.values()) if (!program.end) killProgramGroup(program.child);
      programs.clear();
    },
    // The user's /ps, /attach and /stop. They leave the unread output to the model, which still
    // receives everything a program printed; a program the user stops stays listed, as stopped,
    // until the model reads it.
    list: rows,
    // Returns the program's latest output and, unless it has ended, prints its output as it arrives
    // until detach() or its end, which calls ended.
    attach(id: string, ended: (text: string) => void): { recent: string; end?: string } {
      const program = find(id);
      if (program.end) return { recent: program.recent, end: endText(id, program) };
      attached = { program, ended };
      return { recent: program.recent };
    },
    // Types a line into the attached program, or returns why it cannot.
    send(line: string): string | undefined {
      const input = attached?.program.child.stdin;
      if (!input || input.writableEnded) return "Not sent: exec closed this program's input after its stdin text.";
      input.write(line + "\n");
      return undefined;
    },
    detach() { attached = undefined; },
    async stop(id: string): Promise<string> {
      const program = find(id);
      if (program.end) return id + " had already ended.";
      await stopAndWait(program);
      return "Stopped " + id + ".";
    },
  };
}
