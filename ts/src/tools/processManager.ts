import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";

// The one place that starts and stops programs the model asks to run with exec, so a future container
// runner can replace it; search and snapshots call rg and git directly. Each program runs without a shell, in its own process group, with piped input and output.

const live = new Set<ChildProcessWithoutNullStreams>();
// Programs still running when the harness exits, even after a crash, are killed with it.
process.on("exit", () => live.forEach(stopProgram));

export function startProgram(executable: string, args: string[], cwd: string, env: NodeJS.ProcessEnv): ChildProcessWithoutNullStreams {
  const child = spawn(executable, args, { cwd, env, shell: false, detached: true, stdio: ["pipe", "pipe", "pipe"] });
  live.add(child);
  child.on("close", () => live.delete(child));
  return child;
}

// Kills the process group, but never one that has ended, since its id may already belong to another.
export function stopProgram(child: ChildProcessWithoutNullStreams): void {
  if (child.exitCode !== null || child.signalCode !== null) return;
  try { process.kill(-child.pid!, "SIGKILL"); } catch { child.kill("SIGKILL"); }
}

// When an exec program is stopped before its output has closed, the
// group is killed even when its first process has already ended, so programs it left behind, which
// keep the output pipes open, end too.
export function killProgramGroup(child: ChildProcessWithoutNullStreams): void {
  if (child.pid === undefined) return;
  try { process.kill(-child.pid, "SIGKILL"); } catch { child.kill("SIGKILL"); }
}
