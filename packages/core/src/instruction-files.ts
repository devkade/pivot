import { readFileSync } from "node:fs";

// The core's own model instructions live in ../instructions/*.md so they can be read, diffed and tuned as prose (ADR 0013).
// The files are the core's own assets, not operator files. One trailing newline is the file's, not the text's.
export function readInstruction(name: string): string {
  const text = readFileSync(new URL(`../instructions/${name}`, import.meta.url), "utf8");
  return text.endsWith("\n") ? text.slice(0, -1) : text;
}

// Named short texts in one file: `## key` starts a section, its text runs to the next heading, trimmed. A repeated or empty
// section fails at load so a typo never ships as an empty sentence.
export function parseSections(text: string, name: string): Readonly<Record<string, string>> {
  const sections: Record<string, string> = {};
  for (const block of text.split(/^## /m).slice(1)) {
    const newline = block.indexOf("\n");
    const key = (newline === -1 ? block : block.slice(0, newline)).trim();
    const body = newline === -1 ? "" : block.slice(newline + 1).trim();
    if (key === "" || body === "") throw new Error(`${name}: section "${key}" is empty`);
    if (key in sections) throw new Error(`${name}: section "${key}" appears twice`);
    sections[key] = body;
  }
  return sections;
}

export function readSections(name: string): Readonly<Record<string, string>> {
  return parseSections(readInstruction(name), name);
}
