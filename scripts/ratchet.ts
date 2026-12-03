// A committed baseline that may only fall, shared by the guards that tolerate what predates them (check-tests,
// import cycles). The baseline maps a group and a key to the count the tree had when the guard landed; the current tree
// fails when any count rises above it, a new key included (its baseline is 0), and also when a count fell and the
// baseline was not lowered with it, so the slack cannot be spent again later. `--update` writes the lower numbers; it
// never raises one or adds a key. Raising a number is a hand edit to the baseline file, reviewed with its reason.
import { readFileSync, writeFileSync } from "node:fs";

/** Counts by group, then by key (a file, a file and function, a rule's file). */
export type Counts = Readonly<Record<string, Readonly<Record<string, number>>>>;

/** One key whose count differs from its baseline. */
export interface Change {
  readonly group: string;
  readonly key: string;
  readonly was: number;
  readonly now: number;
}

/** The keys whose current count exceeds the baseline (absent means 0), sorted by group and key. */
export function grown(baseline: Counts, current: Counts): Change[] {
  const out: Change[] = [];
  for (const [group, counts] of Object.entries(current)) {
    for (const [key, now] of Object.entries(counts)) {
      const was = baseline[group]?.[key] ?? 0;
      if (now > was) out.push({ group, key, was, now });
    }
  }
  return out.sort(byGroupAndKey);
}

/** The baseline keys whose current count is lower (absent means 0), sorted by group and key. */
export function slack(baseline: Counts, current: Counts): Change[] {
  const out: Change[] = [];
  for (const [group, counts] of Object.entries(baseline)) {
    for (const [key, was] of Object.entries(counts)) {
      const now = current[group]?.[key] ?? 0;
      if (now < was) out.push({ group, key, was, now });
    }
  }
  return out.sort(byGroupAndKey);
}

/** The baseline with every count lowered to the current one; keys that reach 0 go, and no key is added or raised. */
export function lowered(baseline: Counts, current: Counts): Counts {
  const out: Record<string, Record<string, number>> = {};
  for (const group of Object.keys(baseline).sort()) {
    const counts: Record<string, number> = {};
    for (const key of Object.keys(baseline[group]!).sort()) {
      const kept = Math.min(baseline[group]![key]!, current[group]?.[key] ?? 0);
      if (kept > 0) counts[key] = kept;
    }
    out[group] = counts;
  }
  return out;
}

/** Writes a baseline file in its one stable form: sorted groups and keys, two-space indent, final newline. */
export function writeBaseline(path: string, counts: Counts): void {
  writeFileSync(path, `${JSON.stringify(lowered(counts, counts), null, 2)}\n`);
}

/** What a guard's command line reports: the growth and slack against its baseline, and its exit code. */
export interface RatchetRun {
  readonly grown: readonly Change[];
  // With `update`, the slack the run removed from the file.
  readonly slack: readonly Change[];
  readonly exitCode: 0 | 1;
}

/**
 * Compares the current counts with the baseline file and, with `update`, writes the lowered baseline. Exit 1 when any
 * count grew, or (without `update`) when the baseline has slack to remove.
 */
export function runRatchet(baselinePath: string, current: Counts, update: boolean): RatchetRun {
  const baseline = JSON.parse(readFileSync(baselinePath, "utf8")) as Counts;
  const up = grown(baseline, current);
  const down = slack(baseline, current);
  if (update) writeBaseline(baselinePath, lowered(baseline, current));
  return { grown: up, slack: down, exitCode: up.length > 0 || (!update && down.length > 0) ? 1 : 0 };
}

function byGroupAndKey(a: Change, b: Change): number {
  return a.group.localeCompare(b.group) || a.key.localeCompare(b.key);
}
