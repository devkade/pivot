import { GRAPH_FILE } from "@pivot/extension-api";
import { readFile } from "node:fs/promises";
import { join } from "node:path";

export async function readGraph(cwd: string): Promise<string | undefined> {
  try {
    return await readFile(join(cwd, GRAPH_FILE), "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
}
