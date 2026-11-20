import { createHash } from "node:crypto";
import { readdir, readFile, readlink } from "node:fs/promises";
import { join, relative } from "node:path";

const SKIPPED = new Set([".git", ".pivot", "node_modules"]);

export async function workDigest(root: string): Promise<string> {
  const hash = createHash("sha256");
  const walk = async (dir: string): Promise<void> => {
    const entries = (await readdir(dir, { withFileTypes: true })).sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    for (const entry of entries) {
      if (SKIPPED.has(entry.name)) continue;
      const path = join(dir, entry.name);
      const name = relative(root, path);
      if (entry.isDirectory()) {
        hash.update(`d ${name}\n`);
        await walk(path);
      } else if (entry.isSymbolicLink()) {
        hash.update(`l ${name} ${await readlink(path)}\n`);
      } else if (entry.isFile()) {
        hash.update(`f ${name} ${createHash("sha256").update(await readFile(path)).digest("hex")}\n`);
      }
    }
  };
  await walk(root);
  return hash.digest("hex");
}
