import { createHash } from "node:crypto";
import { readdir, readFile, readlink } from "node:fs/promises";
import { join, relative } from "node:path";
import { GRAPH_FILE } from "@pivot/extension-api";

const SKIPPED = new Set([".git", "node_modules"]);
const PIVOT_DIR = ".pivot";

export async function workDigest(root: string): Promise<string> {
  const hash = createHash("sha256");
  const fileLine = async (path: string): Promise<string> => `f ${relative(root, path)} ${createHash("sha256").update(await readFile(path)).digest("hex")}\n`;
  const walk = async (dir: string): Promise<void> => {
    const entries = (await readdir(dir, { withFileTypes: true })).sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    for (const entry of entries) {
      if (SKIPPED.has(entry.name)) continue;
      const path = join(dir, entry.name);
      const name = relative(root, path);
      if (name === PIVOT_DIR && entry.isDirectory()) {
        const graph = join(root, GRAPH_FILE);
        if ((await readdir(path)).includes(relative(path, graph))) hash.update(await fileLine(graph));
      } else if (entry.isDirectory()) {
        hash.update(`d ${name}\n`);
        await walk(path);
      } else if (entry.isSymbolicLink()) {
        hash.update(`l ${name} ${await readlink(path)}\n`);
      } else if (entry.isFile()) {
        hash.update(await fileLine(path));
      }
    }
  };
  await walk(root);
  return hash.digest("hex");
}
