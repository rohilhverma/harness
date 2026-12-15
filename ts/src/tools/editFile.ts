import { createHash } from "node:crypto";
import { realpathSync } from "node:fs";
import { readFile, realpath, stat, writeFile } from "node:fs/promises";
import { isAbsolute, relative, resolve, sep } from "node:path";
import { TextDecoder } from "node:util";
import type { EditFileResult, ToolDefinition } from "../interfaces.js";
import { checkFile, newProblems } from "../checks.js";

function replaceLines(
  text: string,
  startLine: number,
  endLine: number,
  newText: string,
): string {
  const lines = text.match(/[^\n]*\n|[^\n]+$/g) ?? [];
  // Lines one past the end add newText after the last line, keeping the file's line endings.
  if (startLine === lines.length + 1 && endLine === startLine) {
    const eol = text.includes("\r\n") ? "\r\n" : "\n";
    const separator = text && !text.endsWith("\n") ? eol : "";
    const ending = newText && !newText.endsWith("\n") && (!text || text.endsWith("\n")) ? eol : "";
    return text + separator + newText + ending;
  }
  if (startLine < 1 || endLine < startLine || endLine > lines.length) {
    throw new Error(`The line range must be within the file's ${lines.length} lines. To add lines after the ` +
      `last line, use start_line and end_line ${lines.length + 1}.`);
  }

  let replacement = newText;
  const lastLine = lines[endLine - 1];
  if (replacement && !replacement.endsWith("\n") && lastLine?.endsWith("\n")) {
    replacement += lastLine.endsWith("\r\n") ? "\r\n" : "\n";
  }

  return lines.slice(0, startLine - 1).join("") +
    replacement + lines.slice(endLine).join("");
}

// How many more brackets a text opens than it closes. Brackets in strings and // comments do not count; it is
// a heuristic, so it only refuses an edit together with the syntax check.
function brackets(text: string): number {
  let depth = 0;
  for (const line of text.split(/\r?\n/)) {
    let quote = "";
    for (let i = 0; i < line.length; i++) {
      const char = line[i]!;
      if (quote) {
        if (char === "\\") i++;
        else if (char === quote) quote = "";
      } else if (char === '"' || char === "'" || char === "`") quote = char;
      else if (char === "/" && line[i + 1] === "/") break;
      else if ("{([".includes(char)) depth++;
      else if ("})]".includes(char)) depth--;
    }
  }
  return depth;
}

export function createEditFileTool(workspaceRoot: string): ToolDefinition {
  const root = realpathSync(workspaceRoot);

  const tool: ToolDefinition = {
    name: "edit_file",
    description:
      "Replace an inclusive range of whole lines in an existing UTF-8 file " +
      "inside the workspace. Read all target lines first and wait for the result. " +
      "Use its 1-based line numbers. A missing trailing newline is supplied " +
      "when the selected range originally ended with one.",
    parameters: {
      type: "object",
      properties: {
        path: { type: "string", minLength: 1, description: "Workspace-relative file path." },
        start_line: {
          type: "integer", minimum: 1,
          description: "First line to replace, inclusive.",
        },
        end_line: {
          type: "integer", minimum: 1,
          description: "Last line to replace, inclusive.",
        },
        newText: {
          type: "string",
          description: "Replacement text without line-number prefixes; empty deletes the selected lines.",
        },
      },
      required: ["path", "start_line", "end_line", "newText"],
      additionalProperties: false,
    },
    async execute(args, context): Promise<EditFileResult> {
      const path = typeof args.path === "string" ? args.path : "";
      const { start_line: startLine, end_line: endLine, newText } = args;

      if (!path || isAbsolute(path)) {
        return { ok: false, path, error: "path must be a nonempty relative file path." };
      }
      if (
        typeof startLine !== "number" || !Number.isSafeInteger(startLine) || startLine < 1 ||
        typeof endLine !== "number" || !Number.isSafeInteger(endLine) || endLine < startLine ||
        typeof newText !== "string"
      ) {
        return {
          ok: false, path,
          error: "start_line and end_line must be positive integers with start_line <= end_line; newText must be a string.",
        };
      }

      try {
        const file = await realpath(resolve(root, path));
        const relativePath = relative(root, file);
        if (
          relativePath === ".." || relativePath.startsWith(`..${sep}`) ||
          isAbsolute(relativePath)
        ) {
          return { ok: false, path, error: "The file is outside the workspace." };
        }
        // A refused edit changes nothing, so it keeps the reads; only a successful one replaces them.
        const coverage = context.readRanges.get(file);
        if (!coverage) {
          throw new Error("Read the target lines with read_file before this edit. After a successful edit_file, " +
            "only the lines it showed you count as read.");
        }
        if (!(await stat(file)).isFile()) {
          return { ok: false, path, error: "The path is not a regular file." };
        }

        // Strict decoding preserves a UTF-8 BOM and rejects invalid UTF-8.
        const text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true })
          .decode(await readFile(file));
        if (coverage.version !== createHash("sha256").update(text).digest("hex")) {
          throw new Error("The file changed since it was read. Read the target content again.");
        }

        const updated = replaceLines(text, startLine, endLine, newText);
        const ranges = coverage.ranges
          .filter((range) => range.turn < context.turn)
          .sort((a, b) => a.start - b.start);

        // An append needs the file's last line read, or for an empty file any earlier read.
        const total = text === "" ? 0 : text.split(/\r?\n/).length - (/\n$/.test(text) ? 1 : 0);
        const append = startLine === total + 1;
        const [needFrom, needTo] = append ? [Math.max(total, 1), total] : [startLine, endLine];
        let nextUnreadLine = needFrom;
        for (const range of ranges) {
          if (range.start > nextUnreadLine) break;
          nextUnreadLine = Math.max(nextUnreadLine, range.end + 1);
          if (nextUnreadLine > needTo) break;
        }
        if (nextUnreadLine <= needTo || !ranges.length) {
          throw new Error(
            `Read lines ${needFrom}–${Math.max(needTo, needFrom)} with read_file and wait for its result before editing. ` +
            "Earlier read results do not cover the entire target.",
          );
        }
        if (updated === text && newText === "") {
          throw new Error("Not applied: your newText is empty, so this edit sends no text, and lines " +
            `${startLine}–${endLine} are already empty. Put the lines that belong there in newText. If the text needs a value you have not worked out yet, such as a count or a sum, work it out first: exec runs commands such as grep -c or wc -l.`);
        }
        if (updated === text) {
          throw new Error(`Not applied: lines ${startLine}–${endLine} already contain exactly this text, possibly ` +
            "from your own earlier edit. Nothing changed; this does not mean the request is done.");
        }

        // Problems are reported against the file as this request first found it, so one this request
        // introduced keeps being reported until it is fixed, and one the file already had never is.
        if (!context.baselines.has(file)) context.baselines.set(file, checkFile(file, text, root));
        const problems = newProblems(context.baselines.get(file)!, checkFile(file, updated, root));
        // A range whose brackets the new text does not match splits a code block, leaving the block's old remainder
        // behind. When that breaks a file that had no new problems, the edit is refused. A file this request already
        // broke is exempt, so partial repairs stay possible.
        const range = text.split(/\r?\n/).slice(startLine - 1, endLine).join("\n");
        const open = append ? 0 : brackets(range);
        if (problems.length && !newProblems(context.baselines.get(file)!, checkFile(file, text, root)).length &&
            open !== brackets(newText)) {
          throw new Error(`Not applied: lines ${startLine}–${endLine} ${open > 0 ? `open ${open} bracket(s) that close later` :
            `close ${-open} bracket(s) opened above them`}, but your new text does not match that, so the edit would split ` +
            `a code block (it would cause: ${problems.slice(0, 3).join("; ")}). Read the whole block and replace all of it.`);
        }
        await writeFile(file, updated, "utf8");
        // Show the edited lines and 3 on each side. They count as read, so the next edit of them
        // needs no read_file.
        const lines = updated === "" ? [] : updated.split(/\r?\n/);
        if (/\n$/.test(updated)) lines.pop();
        const end = append ? lines.length : endLine + lines.length - total;
        const from = Math.max(1, startLine - 3);
        const to = Math.min(lines.length, end + 3);
        context.readRanges.set(file, {
          version: createHash("sha256").update(updated).digest("hex"),
          ranges: [{ start: from, end: to, turn: context.turn }],
        });

        return {
          ok: true, path, start_line: from, end_line: to, total_lines: lines.length,
          ...(problems.length ? { problems } : {}),
          content: lines.slice(from - 1, to).map((line, index) => `${from + index}: ${line}`).join("\n"),
        };
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") {
          return { ok: false, path, error: `No such file: ${path}. Use create_file to create a new file.` };
        }
        return {
          ok: false,
          path,
          error: (error instanceof Error ? error.message : String(error)).slice(0, 2000),
        };
      }
    },
  };
  return tool;
}
