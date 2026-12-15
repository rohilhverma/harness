import { createHash } from "node:crypto";
import { realpathSync } from "node:fs";
import { mkdir, realpath, writeFile } from "node:fs/promises";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import type { EditFileResult, ToolDefinition } from "../interfaces.js";
import { checkFile } from "../checks.js";

export function createCreateFileTool(workspaceRoot: string): ToolDefinition {
  const root = realpathSync(workspaceRoot);
  return {
    name: "create_file",
    description: "Create one UTF-8 file inside the workspace. Creates missing parent directories. Never overwrites an existing path. Read the new file to verify it.",
    parameters: {
      type: "object",
      properties: {
        path: { type: "string", minLength: 1, description: "Workspace-relative new file path." },
        content: { type: "string", description: "Complete UTF-8 file content." },
      },
      required: ["path", "content"],
      additionalProperties: false,
    },
    async execute(args, context): Promise<EditFileResult> {
      const path = typeof args.path === "string" ? args.path : "";
      if (!path || isAbsolute(path) || path.includes("\0") || typeof args.content !== "string") {
        return { ok: false, path, error: "Use a nonempty relative path and string content." };
      }
      try {
        const target = resolve(root, path);
        const lexical = relative(root, target);
        if (!lexical || lexical === ".." || lexical.startsWith(".." + sep) || isAbsolute(lexical)) {
          throw new Error("The new file must be inside the workspace.");
        }
        const parts = lexical.split(sep);
        let parent = root;
        for (const part of parts.slice(0, -1)) {
          const directory = join(parent, part);
          try { await mkdir(directory); }
          catch (error) { if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error; }
          parent = await realpath(directory);
          const resolved = relative(root, parent);
          if (resolved === ".." || resolved.startsWith(".." + sep) || isAbsolute(resolved)) {
            throw new Error("The parent directory is outside the workspace.");
          }
        }
        const file = join(parent, parts.at(-1)!);
        await writeFile(file, args.content, { encoding: "utf8", flag: "wx" });
        // The model wrote every line, so they count as read: a model created an empty file to fill it, and the edit
        // that filled it was refused as unread, twice in one batch.
        const count = args.content === "" ? 0 : args.content.split(/\r?\n/).length - (/\n$/.test(args.content) ? 1 : 0);
        context.readRanges.set(file, { version: createHash("sha256").update(args.content).digest("hex"),
          ranges: [{ start: 1, end: count, turn: context.turn }] });
        // A new file had no problems before this request.
        if (!context.baselines.has(file)) context.baselines.set(file, []);
        const problems = checkFile(file, args.content, root);
        // Models that could not yet work out a file's text created it empty, then repeated empty edits until stopped.
        const empty = args.content === "" ? { note: "The file was created empty, because content was empty: none of " +
          "its text is in it yet. To fill it, use edit_file with start_line 1, end_line 1 and the file's lines as newText. If the text needs a value you have not worked out yet, such as a count or a sum, work it out first: exec runs commands such as grep -c or wc -l." } : {};
        return { ok: true, path, ...(problems.length ? { problems } : {}), ...empty };
      } catch (error) {
        // The raw EEXIST text named no way forward, and the model alternated delete and create calls.
        if ((error as NodeJS.ErrnoException).code === "EEXIST") {
          return { ok: false, path, error: `${path} already exists, and create_file never overwrites. To change it, ` +
            "read it with read_file and change it with edit_file. To add lines after its last line N, or to fill " +
            "it when it is empty, use edit_file with start_line and end_line N+1." };
        }
        return { ok: false, path, error: (error instanceof Error ? error.message : String(error)).slice(0, 2000) };
      }
    },
  };
}
