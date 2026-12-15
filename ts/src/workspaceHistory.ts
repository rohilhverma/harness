import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { cp, lstat, mkdir, open, readdir, realpath, rename, rm, writeFile, appendFile } from "node:fs/promises";
import { basename, join } from "node:path";

const MAX_BYTES = 16 * 1024 * 1024;
const OMIT = new Set([".git", "node_modules", "build", "dist", ".ds_store"]);
const ROOT_OMIT = new Set(["sessions", "logs", "snapshots.git", ".harness"]);
const TREE_ID = /^[0-9a-f]{40}$/;
// The same names for Git captures (case-insensitive with core.ignorecase); workspace .gitignore files apply too.
const EXCLUDE = "node_modules\nbuild\ndist\n.DS_Store\n/sessions\n/logs\n/snapshots.git\n/snapshots.git.init-*\n/.harness\n";
// Attributes come from the empty tree, so .gitattributes cannot convert line endings or run filters.
const EMPTY_TREE = "4b825dc642cb6eb9a060e54bf8d69288fbee4904";

async function syncDirectory(path: string): Promise<void> {
  const directory = await open(path, "r");
  try { await directory.sync(); } finally { await directory.close(); }
}

// A per-conversation Git index over the workspace re-reads only changed files and keeps exact bytes.
export class WorkspaceHistory {
  readonly directory: string;
  private readonly gitDirectory: string;
  private readonly index: string;

  private constructor(private readonly catalogue: string, private readonly conversationId: string) {
    this.directory = join(catalogue, "sessions", conversationId, "workspace");
    this.gitDirectory = join(catalogue, "snapshots.git");
    this.index = join(catalogue, "sessions", conversationId, "snapshot.index");
  }

  private git(args: string[], input?: Buffer, directory = this.gitDirectory, inWorkspace = false): Promise<Buffer> {
    const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith("GIT_")));
    Object.assign(env, { GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null", GIT_ATTR_NOSYSTEM: "1" },
      inWorkspace ? { GIT_INDEX_FILE: this.index } : {});
    return new Promise((resolve, reject) => {
      const child = execFile("git", ["--git-dir=" + directory,
        ...(inWorkspace ? ["--work-tree=" + this.directory, "--attr-source=" + EMPTY_TREE] : []),
        "-c", "core.hooksPath=/dev/null", "-c", "core.fsync=all", "-c", "core.fsyncMethod=fsync",
        "-c", "gc.autoDetach=false", "-c", "gc.auto=256", ...args],
      { cwd: inWorkspace ? this.directory : this.catalogue, env, encoding: "buffer", maxBuffer: MAX_BYTES + 1024, timeout: 60_000 },
      (error, stdout, stderr) => error ? reject(new Error("Workspace Git failed: " + stderr.toString().slice(0, 2000), { cause: error })) : resolve(stdout));
      child.stdin?.on("error", () => {}); // The process callback reports a rejected/closed input pipe.
      child.stdin?.end(input);
    });
  }

  private async initialize(): Promise<void> {
    try { await lstat(this.gitDirectory); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      const temporary = this.gitDirectory + ".init-" + randomUUID();
      await mkdir(temporary, { mode: 0o700 });
      try {
        await this.git(["init", "--bare", "--object-format=sha1", "--template="], undefined, temporary);
        try { await rename(temporary, this.gitDirectory); await syncDirectory(this.catalogue); }
        catch (renameError) {
          if (!["EEXIST", "ENOTEMPTY"].includes((renameError as NodeJS.ErrnoException).code ?? "")) throw renameError;
        }
      } finally { await rm(temporary, { recursive: true, force: true }); }
    }
    if (!(await lstat(this.gitDirectory)).isDirectory() ||
        await realpath(this.gitDirectory) !== this.gitDirectory ||
        (await this.git(["rev-parse", "--is-bare-repository", "--show-object-format"])).toString() !== "true\nsha1\n") {
      throw new Error("snapshots.git must be the harness's local bare SHA-1 repository.");
    }
    await this.writeExclude();
  }

  // Written on every create and resume, so catalogues from before Git-index captures get it too.
  private async writeExclude(): Promise<void> {
    await mkdir(join(this.gitDirectory, "info"), { recursive: true });
    const path = join(this.gitDirectory, "info", "exclude");
    const temporary = path + "." + randomUUID();
    await writeFile(temporary, EXCLUDE, { flag: "wx", flush: true });
    await rename(temporary, path);
  }

  static async create(catalogue: string, conversationId: string, sourceTree?: string) {
    const history = new WorkspaceHistory(catalogue, conversationId);
    const session = join(catalogue, "sessions", conversationId);
    if (await realpath(session) !== session) throw new Error("Session storage must use the canonical sessions directory, without links or case aliases.");
    await history.initialize();
    await mkdir(history.directory, { mode: 0o700 });
    if (sourceTree === undefined) {
      // Copy the launch folder entry by entry (it contains sessions/), keeping symlinks and
      // skipping excluded names, nested Git metadata and special files.
      for (const name of await readdir(catalogue)) {
        if (history.omitted(name, true)) continue;
        await cp(join(catalogue, name), join(history.directory, name), { recursive: true, verbatimSymlinks: true,
          errorOnExist: true, force: false, filter: async (source) => !history.omitted(basename(source), false) &&
            ((entry) => entry.isFile() || entry.isDirectory() || entry.isSymbolicLink())(await lstat(source)) });
      }
      try {
        await writeFile(join(history.directory, "AGENT_TEST.md"),
          "# Agent test file\n\nStatus: not tested\nTest word: cobalt\n", { encoding: "utf8", flag: "wx", flush: true });
      } catch (error) { if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error; }
    } else {
      await history.git(["read-tree", "--reset", "-u", sourceTree], undefined, undefined, true);
    }
    await syncDirectory(history.directory);
    const baseline = sourceTree ?? await history.snapshot();
    await history.retain(baseline, "baseline");
    return { history, baseline };
  }

  static async resume(catalogue: string, conversationId: string): Promise<WorkspaceHistory> {
    const history = new WorkspaceHistory(catalogue, conversationId);
    if (!(await lstat(history.directory)).isDirectory() || await realpath(history.directory) !== history.directory ||
        !(await lstat(history.gitDirectory)).isDirectory() || await realpath(history.gitDirectory) !== history.gitDirectory) {
      throw new Error("Saved workspace or snapshot repository is missing or was replaced; existing files were not restored over.");
    }
    await history.writeExclude();
    // The caller holds the writer lock, so an index lock can only be left by a crashed runner.
    await rm(history.index + ".lock", { force: true });
    return history;
  }

  // Drops a deleted conversation's snapshot refs. Its objects stay: another conversation's index
  // may still point at them, and Git cleanup does not know those indexes.
  static async forget(catalogue: string, conversationId: string): Promise<void> {
    const history = new WorkspaceHistory(catalogue, conversationId);
    try { await lstat(history.gitDirectory); } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
      throw error;
    }
    const refs = (await history.git(["for-each-ref", "--format=%(refname)", "refs/harness/" + conversationId]))
      .toString().split("\n").filter(Boolean);
    if (refs.length) await history.git(["update-ref", "--stdin"], Buffer.from(refs.map((ref) => "delete " + ref + "\n").join("")));
  }

  private omitted(name: string, root: boolean): boolean {
    const reserved = name.toLowerCase();
    return OMIT.has(reserved) || root && (ROOT_OMIT.has(reserved) || reserved.startsWith("snapshots.git.init-"));
  }

  // Symlinks are kept as links; FIFOs and sockets are skipped. A missing index only makes the
  // next capture read every file once.
  private async snapshot(): Promise<string> {
    await this.git(["add", "--all"], undefined, undefined, true);
    return (await this.git(["write-tree"], undefined, undefined, true)).toString().trim();
  }

  // Verify all target objects and ignored-data conflicts before the caller publishes its journal.
  // Git then rewrites tracked files only; untracked and ignored files stay where they are.
  async restore(tree: string, beforeReplace?: () => Promise<void>): Promise<void> {
    if (!TREE_ID.test(tree)) throw new Error("Invalid saved workspace identity.");
    await this.snapshot();
    const entries = (await this.git(["ls-tree", "-r", "-t", "-z", "--full-tree", tree])).toString().split("\0").filter(Boolean)
      .map((line) => ({ meta: line.slice(0, line.indexOf("\t")).split(" "), path: line.slice(line.indexOf("\t") + 1) }));
    if (entries.length && (await this.git(["cat-file", "--batch-check"],
        Buffer.from(entries.map((entry) => entry.meta[2]).join("\n") + "\n"))).toString().includes(" missing")) {
      throw new Error("Corrupt saved workspace: objects of tree " + tree + " are missing.");
    }
    const files = new Set(entries.filter((entry) => entry.meta[1] !== "tree").map((entry) => entry.path));
    const folders = new Set(entries.filter((entry) => entry.meta[1] === "tree").map((entry) => entry.path));
    const ignored = (await this.git(["ls-files", "--others", "--ignored", "--exclude-standard", "--directory", "-z"],
      undefined, undefined, true)).toString().split("\0").filter(Boolean);
    for (const entry of ignored) {
      const path = entry.replace(/\/$/, "");
      const parts = path.split("/");
      // Git would delete excluded data where the target puts a file over its folder, or a folder over it.
      if (parts.slice(0, -1).some((_, index) => files.has(parts.slice(0, index + 1).join("/"))) ||
          (entry.endsWith("/") ? files.has(path) : folders.has(path))) {
        throw new Error("Rewind would replace excluded data: " + entry);
      }
    }
    await beforeReplace?.();
    await this.git(["read-tree", "--reset", "-u", tree], undefined, undefined, true);
  }

  async capture(reason: "checkpoint" | "before-rewind" | "interrupted-rewind"): Promise<string> {
    const tree = await this.snapshot();
    await this.retain(tree, reason);
    return tree;
  }

  // Paths that differ from a saved tree, such as edits from a turn that ended before saving.
  async changedSince(tree: string): Promise<string[]> {
    return (await this.git(["diff-tree", "-r", "-z", "--name-only", tree, await this.snapshot()]))
      .toString().split("\0").filter(Boolean);
  }

  private async retain(tree: string, reason: string): Promise<void> {
    const reference = "refs/harness/" + this.conversationId + "/" + new Date().toISOString().replace(/[:.]/g, "-") + "-" + reason + "-" + randomUUID();
    await this.git(["update-ref", reference, tree]);
    // This readable index is a convenience; Git refs retain the authoritative snapshots.
    try {
      await appendFile(join(this.catalogue, "sessions", this.conversationId, "file-snapshots.md"),
        "- " + reason + " · " + new Date().toISOString() + " · tree `" + tree + "` · ref `" + reference + "`\n");
    } catch (error) { console.error("Could not update readable file snapshots:", error); }
    try { await this.git(["gc", "--auto", "--no-prune"]); }
    catch (error) { console.error("Snapshot packing failed; the saved snapshot remains retained:", error); }
  }
}
