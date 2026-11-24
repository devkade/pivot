import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { PROGRESS_FILE } from "@pivot/extension-api";
import type { CriterionNode } from "./graph.ts";

export const PROGRESS_STATUSES = ["pending", "in_progress", "claimed", "failed"] as const;
export type ProgressStatus = (typeof PROGRESS_STATUSES)[number];

export type NodeProgress = { readonly status: ProgressStatus; readonly artifact?: string; readonly note?: string };
export type Progress = Readonly<Record<string, NodeProgress>>;

export type ProgressRead = { readonly kind: "progress"; readonly progress: Progress } | { readonly kind: "unreadable" };

export function progressPath(workDir: string): string {
  return join(workDir, PROGRESS_FILE);
}

export async function readProgress(workDir: string): Promise<ProgressRead> {
  let raw: string;
  try {
    raw = await readFile(progressPath(workDir), "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return { kind: "progress", progress: {} };
    return { kind: "unreadable" };
  }
  const progress = parseProgress(raw);
  return progress === undefined ? { kind: "unreadable" } : { kind: "progress", progress };
}

function parseProgress(text: string): Progress | undefined {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return undefined;
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return undefined;
  const result: Record<string, NodeProgress> = {};
  for (const [id, value] of Object.entries(parsed)) {
    if (typeof value !== "object" || value === null) return undefined;
    const entry = value as Record<string, unknown>;
    if (!PROGRESS_STATUSES.includes(entry.status as ProgressStatus)) return undefined;
    if ((entry.artifact !== undefined && typeof entry.artifact !== "string") || (entry.note !== undefined && typeof entry.note !== "string")) return undefined;
    result[id] = {
      status: entry.status as ProgressStatus,
      ...(entry.artifact === undefined ? {} : { artifact: entry.artifact }),
      ...(entry.note === undefined ? {} : { note: entry.note }),
    };
  }
  return result;
}

export async function writeProgress(workDir: string, progress: Progress): Promise<void> {
  const path = progressPath(workDir);
  await mkdir(dirname(path), { recursive: true });
  const temporary = `${path}.${process.pid}.tmp`;
  await writeFile(temporary, `${JSON.stringify(progress, null, 2)}\n`, "utf8");
  await rename(temporary, path);
}

export function carryProgress(before: readonly CriterionNode[], after: readonly CriterionNode[], progress: Progress): Progress {
  const old = new Map(before.map((node) => [node.id, JSON.stringify(node)]));
  const stale = new Set(after.filter((node) => old.get(node.id) !== JSON.stringify(node)).map((node) => node.id));
  let grew = true;
  while (grew) {
    grew = false;
    for (const node of after) {
      if (!stale.has(node.id) && (node.dependsOn ?? []).some((id) => stale.has(id))) {
        stale.add(node.id);
        grew = true;
      }
    }
  }
  const kept = new Set(after.map((node) => node.id));
  return Object.fromEntries(Object.entries(progress).filter(([id]) => kept.has(id) && !stale.has(id)));
}
