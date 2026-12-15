import { randomUUID } from "node:crypto";
import { lstat, mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";

// Full tool output lives in the workspace's .harness/outputs (excluded from snapshots), so the
// model can page through it with read_file instead of carrying it in every prompt.
export async function saveOutput(root: string, label: string, text: string): Promise<string> {
  // Create each folder in place: a link at either step could lead outside the workspace.
  let directory = root;
  for (const name of [".harness", "outputs"]) {
    directory = join(directory, name);
    await mkdir(directory).catch((error: NodeJS.ErrnoException) => { if (error.code !== "EEXIST") throw error; });
    if (!(await lstat(directory)).isDirectory()) throw new Error("The output folder must be a real folder inside the workspace.");
  }
  const name = new Date().toISOString().replace(/[:.]/g, "-") + "-" + randomUUID().slice(0, 8) + "-" +
    label.replace(/[^\w.-]/g, "_") + ".txt";
  await writeFile(join(directory, name), text, { flag: "wx" });
  return join(".harness", "outputs", name);
}
