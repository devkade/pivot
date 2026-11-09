import { readFileSync } from "node:fs";

// The core's own model instructions live in ../instructions/*.md so they can be read, diffed and tuned as prose (ADR 0013).
// The files are the core's own assets, not operator files. One trailing newline is the file's, not the text's.
export function readInstruction(name: string): string {
  const text = readFileSync(new URL(`../instructions/${name}`, import.meta.url), "utf8");
  return text.endsWith("\n") ? text.slice(0, -1) : text;
}
