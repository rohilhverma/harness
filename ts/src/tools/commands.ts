// The commands exec may run, and the checks a command passes before it runs: the allowlist, no shell,
// no unsafe flags, paths inside the workspace, and a script that exists.
import { lstat, readdir, realpath, stat } from "node:fs/promises";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import type { RunCommandResult } from "../interfaces.js";

const COMMANDS: Record<string, string[]> = {
  npm: ["test", "run"],
  go: ["test", "build", "vet", "fmt"],
  cargo: ["test", "build", "check", "clippy", "fmt"],
  git: ["status", "diff", "log", "show", "ls-files"],
  ruff: ["check", "format"],
  pytest: [], eslint: [], prettier: [], tsc: [],
  pwd: [], ls: [], rg: [], cat: [], head: [], tail: [], wc: [],
  python3: [], node: [],
};
const NPM_SCRIPTS = new Set([
  "test", "build", "lint", "format", "check", "typecheck", "validate",
]);
const UNSAFE_FLAGS =
  /^(?:--(?:cwd|directory|prefix|git-dir|work-tree|exec-path|config|config-env|script-shell|userconfig|globalconfig|registry|global|pre|hostname-bin|ext-diff|textconv)(?:=|$)|-C|-exec(?:=|$)|-toolexec(?:=|$))/;

function insideWorkspace(root: string, path: string): boolean {
  const pathFromRoot = relative(root, path);
  return pathFromRoot !== ".." && !pathFromRoot.startsWith(".." + sep) &&
    !isAbsolute(pathFromRoot);
}

function failure(
  error: string,
  status: "rejected" | "failed" = "rejected",
): RunCommandResult {
  return {
    ok: false, status, exit_code: null, stdout: "", stderr: "",
    output_truncated: false, error: error.slice(0, 2000),
  };
}

// With a ceiling, Git cannot find the repository around the workspace.
export function commandEnv(cwd: string, gitCeiling?: string): NodeJS.ProcessEnv {
  return gitCeiling ? {
    ...Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith("GIT_"))),
    GIT_CEILING_DIRECTORIES: dirname(gitCeiling), GIT_DISCOVERY_ACROSS_FILESYSTEM: "0", PWD: cwd,
  } : process.env;
}

// A script named without its folder: the folders in cwd that hold a file of that name.
async function nearby(directory: string, name: string): Promise<string> {
  const folders = await readdir(directory, { withFileTypes: true }).catch(() => []);
  const found: string[] = [];
  for (const folder of folders) {
    if (folder.isDirectory() && !folder.name.startsWith(".") &&
        await stat(join(directory, folder.name, name)).catch(() => undefined)) found.push(folder.name + "/" + name);
  }
  return found.length ? ` Did you mean ${found.slice(0, 3).join(" or ")}?` : " Create it first, or check the path.";
}

// Checks a command against the allowlist and the workspace; returns what to spawn, or the rejection.
export async function prepareCommand(root: string, { command, args = [], cwd = "." }: Record<string, unknown>):
    Promise<{ executable: string; args: string[]; directory: string } | RunCommandResult> {
  // Each rejection names the rule it broke, so the model can fix the call instead of repeating it.
  if (typeof command !== "string" || !Object.hasOwn(COMMANDS, command)) {
    // A model wrote shell scripts, then tried chmod and ./script.sh, and re-read the scripts once both were refused.
    const shell = typeof command === "string" && /(^|\/)(bash|sh|zsh|chmod)$|\.sh$/.test(command);
    return failure(String(JSON.stringify(command)) + " is not an allowed command. Use one of: " +
      Object.keys(COMMANDS).join(", ") + "." + (shell ? " Shell scripts cannot be run here; write the program in " +
      "Python or JavaScript and run it with python3 or node." : ""));
  }
  if (!Array.isArray(args) || args.some((arg) => typeof arg !== "string" || /[\0\r\n]/.test(arg))) {
    return failure("args must be an array of single-line strings.");
  }
  if (typeof cwd !== "string" || !cwd || isAbsolute(cwd) || /[\0\r\n]/.test(cwd)) {
    return failure("cwd must be a relative directory inside the workspace.");
  }
  const subcommands = COMMANDS[command]!;
  if (subcommands.length && !subcommands.includes(args[0] ?? "")) {
    // A model retried `npm install csv-parser` four times after the bare "Subcommand is not allowed.", so the
    // allowed subcommands are named, and an install is said to be impossible here.
    return failure(`${command} ${args[0] ?? ""} is not allowed; ${command} runs only ${subcommands.join(", ")}.` +
      (["install", "i", "add", "ci", "get"].includes(args[0] ?? "") ? " Packages cannot be installed here, so use " +
        "only what the project already has, such as the language's built-in modules." : ""));
  }
  // A script file or a test runner; inline code (-c, -e) and interpreter flags are not allowed.
  if ((command === "python3" && !(args[0] === "-m" ? ["unittest", "pytest"].includes(args[1] ?? "") :
      args[0] && !args[0].startsWith("-"))) ||
      (command === "node" && !(args[0] === "--test" || (args[0] && !args[0].startsWith("-"))))) {
    return failure(command === "python3" ? "Use python3 path/to/script.py [args], or python3 -m unittest|pytest [args]." :
      "Use node path/to/script.js [args], or node --test [args].");
  }
  if (command === "npm" && args[0] === "run" && !NPM_SCRIPTS.has(args[1] ?? "")) {
    return failure("Only test/build/lint/format/check/typecheck/validate scripts are allowed.");
  }
  if (args.some((arg) => command !== "rg" && UNSAFE_FLAGS.test(arg)) ||
    (command === "npm" && args.some((arg) => /^(?:-g|-w|--workspaces?(?:=|$))/.test(arg))) ||
    (command === "git" && args.some((arg) => /^(?:--output(?:=|$)|-o|-c|-O)/.test(arg)))) {
    return failure("Directory/configuration/execution overrides are not allowed.");
  }

  const directory = await realpath(resolve(root, cwd));
  if (!insideWorkspace(root, directory)) return failure("cwd is outside the workspace.");
  if (!(await stat(directory)).isDirectory()) return failure("cwd must be a directory.");
  // A script run from a cwd it is not in failed with a module-not-found trace, and the model re-read the
  // script instead of changing cwd.
  // So was cat data/big.log run with cwd "data": the same check covers the file reading commands' paths.
  const script = (command === "python3" || command === "node") && args[0] && !args[0].startsWith("-") ? args[0] :
    ["cat", "head", "tail", "wc"].includes(command) && cwd !== "." ?
      (await Promise.all(args.filter((arg) => !arg.startsWith("-") && !/^\d+$/.test(arg)).map(async (arg) =>
        (await stat(resolve(directory, arg)).catch(() => undefined)) ? undefined : arg))).find(Boolean) : undefined;
  if (script && !(await stat(resolve(directory, script)).catch(() => undefined))) {
    const found = cwd !== "." && await stat(resolve(root, script)).catch(() => undefined);
    return failure(`${script} does not exist in ${cwd === "." ? "the workspace root" : cwd + "/"}.` + (found ?
      // "Run it with cwd ." alone led a model to drop the folder from the path as well, which failed again.
      ` The path is relative to the workspace root, so run the same command, ${[command, ...args].join(" ")}, with ` +
        `cwd "."` + (["python3", "node"].includes(command) ? " (paths inside the script are then relative to the root)." : ".") :
      await nearby(directory, script)));
  }
  let pathArgs: string[] = args;
  if (command === "rg") {
    const paths: string[] = [];
    const positionals: string[] = [];
    let explicitPattern = false;
    let literal = false;
    for (let index = 0; index < args.length; index++) {
      const arg = args[index]!;
      if (!literal && arg === "--") { literal = true; continue; }
      if (literal || !arg.startsWith("-") || arg === "-") {
        positionals.push(arg);
        continue;
      }
      if (arg === "--files") { explicitPattern = true; continue; }
      if (/^(?:-[niSsFwxlHovqc]+|--(?:line-number|ignore-case|smart-case|case-sensitive|fixed-strings|word-regexp|line-regexp|files-with-matches|with-filename|only-matching|invert-match|quiet|count|hidden|no-ignore|no-config))$/.test(arg)) continue;
      const option = arg.startsWith("--") ? arg.split("=", 1)[0]! : arg.slice(0, 2);
      if (!["-e", "--regexp", "-f", "--file", "-g", "--glob", "--iglob",
        "-A", "--after-context", "-B", "--before-context", "-C", "--context",
        "-m", "--max-count"].includes(option)) {
        return failure("Unsupported rg option: " + arg);
      }
      const attached = arg.startsWith("--")
        ? (arg.includes("=") ? arg.slice(arg.indexOf("=") + 1) : undefined)
        : (arg.length > 2 ? arg.slice(2) : undefined);
      const value = attached ?? args[++index];
      if (value === undefined) return failure("Missing value for " + option + ".");
      if (["-e", "--regexp", "-f", "--file"].includes(option)) explicitPattern = true;
      if (option === "-f" || option === "--file") paths.push(value);
    }
    pathArgs = [...paths, ...positionals.slice(explicitPattern ? 0 : 1)];
  }
  for (const arg of pathArgs) {
    const value = command !== "rg" && arg.startsWith("-") && arg.includes("=")
      ? arg.slice(arg.indexOf("=") + 1) : arg;
    if (isAbsolute(value) || !insideWorkspace(root, resolve(directory, value))) {
      return failure("Use argument paths relative to cwd, inside the workspace.");
    }
    // Preserve symlink/.. semantics until realpath resolves the path.
    let ancestor = directory + sep + value;
    while (true) {
      try {
        await lstat(ancestor);
        break;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
        const parent = dirname(ancestor);
        if (parent === ancestor) throw error;
        ancestor = parent;
      }
    }
    if (!insideWorkspace(root, await realpath(ancestor))) {
      return failure("Argument path resolves outside the workspace.");
    }
  }

  let executable = command;
  if (["tsc", "eslint", "prettier"].includes(command)) {
    try {
      executable = await realpath(resolve(directory, "node_modules", ".bin", command));
      if (!insideWorkspace(root, executable)) return failure("Local executable is outside the workspace.");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
  }
  let processArgs: string[] = [...args];
  if (command === "git") {
    processArgs = ["--no-pager", "--no-optional-locks", args[0],
      ...(["diff", "log", "show"].includes(args[0]) ? ["--no-ext-diff", "--no-textconv"] : []),
      ...args.slice(1)];
  }
  if (command === "rg") processArgs.unshift("--no-config");
  return { executable, args: processArgs, directory };
}

// exec's command and cwd parameters.
export const COMMAND_PARAMETERS = {
  command: { type: "string", enum: Object.keys(COMMANDS), description: "Executable name only." },
  args: { type: "array", items: { type: "string" }, default: [], description: "Separate arguments; no shell. rg supports common search flags, -e/-f/-g, -A/-B/-C/-m, their long forms, and --; unsupported flags are rejected." },
  cwd: { type: "string", minLength: 1, default: ".", description: "Workspace-relative working directory." },
};
