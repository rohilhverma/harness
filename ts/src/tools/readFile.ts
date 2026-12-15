import { createHash } from "node:crypto";
import { realpathSync } from "node:fs";
import { readdir, readFile, realpath, stat } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import type { ReadFileResult, ToolDefinition } from "../interfaces.js";

// Large enough that a typical source file arrives in one read; the model treats a first page as the whole file.
const READ_LIMIT = 12 * 1024;

// Edits (insert, delete or change one character) between two names.
function distance(a: string, b: string): number {
  let row = Array.from({ length: b.length + 1 }, (_, index) => index);
  for (let i = 1; i <= a.length; i++) {
    const next = [i];
    for (let j = 1; j <= b.length; j++) next[j] = Math.min(row[j]! + 1, next[j - 1]! + 1, row[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1));
    row = next;
  }
  return row[b.length]!;
}

// What the nearest existing folder above a missing path holds, so the model can pick a real file instead
// of searching for the name it guessed. Hidden entries are left out; at most 20 are named.
async function nearestFolder(root: string, path: string): Promise<string> {
  let folder = dirname(resolve(root, path));
  while (true) {
    const inside = relative(root, folder);
    if (inside === ".." || inside.startsWith(`..${sep}`) || isAbsolute(inside)) return "";
    try {
      const entries = (await readdir(folder, { withFileTypes: true }))
        .filter((entry) => !entry.name.startsWith("."))
        .map((entry) => entry.name + (entry.isDirectory() ? "/" : ""))
        .sort();
      const shown = entries.slice(0, 20).join(", ") + (entries.length > 20 ? `, and ${entries.length - 20} more` : "");
      // A model asked for spec/datum.md beside spec/data.md, then created an empty datum.md; a name in the
      // same folder within two edits is named outright.
      const wanted = resolve(root, path);
      const close = dirname(wanted) === folder ? entries.filter((entry) => !entry.endsWith("/") &&
        distance(entry.toLowerCase(), basename(wanted).toLowerCase()) <= 2) : [];
      return (close.length === 1 ? ` Did you mean ${join(inside, close[0]!)}?` : "") +
        ` The nearest existing folder is ${inside || "the workspace root"}, which contains: ${shown || "nothing"}.`;
    } catch {
      if (folder === root) return "";
      folder = dirname(folder);
    }
  }
}

export function createReadFileTool(workspaceRoot: string): ToolDefinition {
  const root = realpathSync(workspaceRoot);

  return {
    name: "read_file",
    description:
      "Read UTF-8 text inside the workspace. Returns numbered lines from start_line, as many as fit in " +
      "12 KiB, or through end_line or line_count lines if fewer. Use next_line to continue; null means EOF.",
    parameters: {
      type: "object",
      properties: {
        path: { type: "string", minLength: 1, description: "Workspace-relative file path." },
        start_line: { type: "integer", minimum: 1, default: 1 },
        line_count: { type: "integer", minimum: 1 },
        end_line: { type: "integer", minimum: 1, description: "Last line to read, inclusive; another way to give line_count." },
      },
      required: ["path"],
      additionalProperties: false,
    },
    async execute(args, context): Promise<ReadFileResult> {
      const path = typeof args.path === "string" ? args.path : "";
      // The 12 KiB content limit bounds a read, so line_count only shortens it. end_line, which edit_file
      // also uses, is accepted as another way to give it.
      const { start_line = 1, line_count = Number.MAX_SAFE_INTEGER, end_line } = args;

      if (!path || isAbsolute(path)) {
        return { ok: false, path, error: "path must be a nonempty relative file path." };
      }
      if (
        typeof start_line !== "number" || !Number.isSafeInteger(start_line) || start_line < 1 ||
        typeof line_count !== "number" || !Number.isSafeInteger(line_count) || line_count < 1
      ) {
        return { ok: false, path, error: "start_line and line_count must be positive integers." };
      }
      if (end_line !== undefined &&
          (typeof end_line !== "number" || !Number.isSafeInteger(end_line) || end_line < start_line)) {
        return { ok: false, path, error: "end_line must be an integer no smaller than start_line." };
      }
      if (end_line !== undefined && args.line_count !== undefined && line_count !== end_line - start_line + 1) {
        return { ok: false, path, error: `end_line ${end_line} and line_count ${line_count} disagree; give one of them.` };
      }
      const count = end_line === undefined ? line_count : end_line - start_line + 1;

      try {
        const file = await realpath(resolve(root, path));
        const relativePath = relative(root, file);
        if (
          relativePath === ".." || relativePath.startsWith(`..${sep}`) ||
          isAbsolute(relativePath)
        ) {
          return { ok: false, path, error: "The file is outside the workspace." };
        }
        const kind = await stat(file);
        // A model read data/shards, a folder, four times over "not a regular file"; its entries are named instead.
        if (kind.isDirectory()) {
          const entries = (await readdir(file, { withFileTypes: true }))
            .filter((entry) => !entry.name.startsWith("."))
            .map((entry) => entry.name + (entry.isDirectory() ? "/" : ""))
            .sort();
          const shown = entries.slice(0, 40).join(", ") + (entries.length > 40 ? `, and ${entries.length - 40} more` : "");
          const first = entries.find((entry) => !entry.endsWith("/"));
          return { ok: false, path, error: `${path} is a folder, not a file. It contains: ${shown || "nothing"}.` +
            (first ? ` To read one, give its path, such as ${join(relativePath, first)}.` : "") };
        }
        if (!kind.isFile()) {
          return { ok: false, path, error: "The path is not a regular file." };
        }

        const text = await readFile(file, "utf8");
        const lines = text === "" ? [] : text.split(/\r?\n/);
        if (/\n$/.test(text)) lines.pop();

        // Lines are added until the next would pass the limit, so a large file is not joined repeatedly.
        const content: string[] = [];
        let bytes = 0;
        for (let index = start_line - 1; index < Math.min(lines.length, start_line - 1 + count); index++) {
          const entry = `${index + 1}: ${lines[index]}`;
          bytes += Buffer.byteLength(entry, "utf8") + (content.length ? 1 : 0);
          if (bytes > READ_LIMIT) break;
          content.push(entry);
        }
        if (content.length === 0 && start_line <= lines.length) {
          return { ok: false, path, error: `Line ${start_line} exceeds the 12 KiB content limit.` };
        }

        const endLine = content.length ? start_line + content.length - 1 : null;
        if (endLine !== null || lines.length === 0) {
          const version = createHash("sha256").update(text).digest("hex");
          const previous = context.readRanges.get(file);
          context.readRanges.set(file, {
            version,
            ranges: [
              ...(previous?.version === version ? previous.ranges : []),
              { start: start_line, end: endLine ?? 0, turn: context.turn },
            ],
          });
        }
        console.log(`READING THIS FILE: ${path}`);
        console.log(content.join("\n"));
        return {
          ok: true,
          path,
          start_line,
          end_line: endLine,
          total_lines: lines.length,
          content: content.join("\n"),
          next_line: endLine !== null && endLine < lines.length ? endLine + 1 : null,
        };
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") {
          // A model guessed .harness/outputs/full_output before running the command that would save it.
          if (relative(root, resolve(root, path)).startsWith(join(".harness", "outputs") + sep)) {
            // Then, with the command run, it guessed the same name again instead of the path the result gave, so
            // the newest saved file (names start with their time) is named outright.
            const saved = (await readdir(join(root, ".harness", "outputs")).catch(() => [] as string[])).sort();
            const newest = saved.length ? join(".harness", "outputs", saved.at(-1)!) : undefined;
            return { ok: false, path, error: `No such file: ${path}. ` + (newest ?
              `The newest saved output file is ${newest}; read_file it with that exact path.` :
              "The harness saves an output file only when an exec result is cut short, and that " +
              "result's full_output field gives the exact path to read. Run the command first.") };
          }
          return { ok: false, path, error: `No such file: ${path}.` + await nearestFolder(root, path) };
        }
        return { ok: false, path, error: error instanceof Error ? error.message : String(error) };
      }
    },
  };
}
