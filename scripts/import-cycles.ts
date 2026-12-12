// B16 (check-deps.ts): the import cycles of the source tree. A cycle of value imports fails outright. A cycle that
// needs a type-only import vanishes at runtime, so it is allowed only as far as scripts/check-deps.baseline.json
// counts it, and the count may only fall (ratchet.ts).
import { readFile } from "node:fs/promises";
import { join, relative, sep } from "node:path";
import { type Counts, grown, lowered, slack, writeBaseline } from "./ratchet.ts";

export interface ImportGraph {
  /** The value imports of each file. */
  readonly edges: ReadonlyMap<string, ReadonlySet<string>>;
  /** Every import of each file, the type-only ones too. */
  readonly all: ReadonlyMap<string, ReadonlySet<string>>;
  readonly sites: ReadonlyMap<string, { readonly file: string; readonly line: number }>;
}

interface CycleOffender {
  readonly file: string;
  readonly line: number;
  readonly reason: string;
}

const CYCLE_BASELINE = join("scripts", "checks", "check-deps.baseline.json");
const GROUP = "import-cycles";

// Tarjan's strongly connected components: every component of two or more modules is one cycle.
function cyclesIn(edges: ReadonlyMap<string, ReadonlySet<string>>): string[][] {
  const index = new Map<string, number>();
  const low = new Map<string, number>();
  const stack: string[] = [];
  const onStack = new Set<string>();
  const found: string[][] = [];
  let counter = 0;
  const visit = (v: string): void => {
    index.set(v, counter);
    low.set(v, counter);
    counter += 1;
    stack.push(v);
    onStack.add(v);
    for (const w of edges.get(v) ?? []) {
      if (!index.has(w)) {
        visit(w);
        low.set(v, Math.min(low.get(v)!, low.get(w)!));
      } else if (onStack.has(w)) low.set(v, Math.min(low.get(v)!, index.get(w)!));
    }
    if (low.get(v) !== index.get(v)) return;
    const component: string[] = [];
    let w: string;
    do {
      w = stack.pop()!;
      onStack.delete(w);
      component.push(w);
    } while (w !== v);
    if (component.length > 1) found.push(component.sort());
  };
  for (const v of edges.keys()) if (!index.has(v)) visit(v);
  return found;
}

const posix = (root: string, file: string): string => relative(root, file).split(sep).join("/");

/** For every file in an import cycle (value or type-only), the number of its imports that stay inside its cycle. */
function cycleCounts(root: string, graph: ImportGraph): Counts {
  const counts: Record<string, number> = {};
  for (const component of cyclesIn(graph.all)) {
    const members = new Set(component);
    for (const module of component) counts[posix(root, module)] = [...(graph.all.get(module) ?? [])].filter((t) => members.has(t)).length;
  }
  return { [GROUP]: counts };
}

async function readBaseline(root: string): Promise<Counts> {
  try {
    return JSON.parse(await readFile(join(root, CYCLE_BASELINE), "utf8")) as Counts;
  } catch {
    return {};
  }
}

/** Every module of a runtime cycle, at the line that closes it; every file whose cycle grew past the baseline; every baseline entry the tree no longer needs. */
export async function cycleOffenders(root: string, graph: ImportGraph): Promise<CycleOffender[]> {
  const offenders: CycleOffender[] = [];
  for (const component of cyclesIn(graph.edges)) {
    const members = new Set(component);
    const shown = component.map((module) => relative(root, module)).join(" <-> ");
    for (const module of component) {
      const back = [...(graph.edges.get(module) ?? [])].find((target) => members.has(target));
      offenders.push({
        file: relative(root, module),
        line: graph.sites.get(`${module}\u0000${back ?? ""}`)?.line ?? 1,
        reason: `a runtime import cycle; the load order decides which module sees an unset binding: ${shown}`,
      });
    }
  }
  const current = cycleCounts(root, graph);
  const baseline = await readBaseline(root);
  const reported = new Set(offenders.map((o) => o.file));
  for (const c of grown(baseline, current)) {
    if (reported.has(c.key)) continue;
    const file = join(root, c.key);
    const inCycle = [...(graph.all.get(file) ?? [])].find((t) => current[GROUP]?.[posix(root, t)] !== undefined);
    offenders.push({
      file: c.key,
      line: graph.sites.get(`${file}\u0000${inCycle ?? ""}`)?.line ?? 1,
      reason: `an import cycle, type-only imports counted: ${c.now} of its imports stay in the cycle, ${c.was} allowed; move a declaration to the file that owns it`,
    });
  }
  for (const c of slack(baseline, current)) {
    offenders.push({ file: c.key, line: 1, reason: `its import cycle shrank to ${c.now} (baseline ${c.was}); run \`node scripts/checks/check-deps.ts --update\` to lower ${CYCLE_BASELINE}` });
  }
  return offenders;
}

/** `check-deps.ts --update`: the baseline with every count lowered to the tree's; it never raises one or adds a file. */
export async function lowerCycleBaseline(root: string, graph: ImportGraph): Promise<void> {
  writeBaseline(join(root, CYCLE_BASELINE), lowered(await readBaseline(root), cycleCounts(root, graph)));
}
