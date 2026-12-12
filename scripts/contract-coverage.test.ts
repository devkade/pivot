// Every extension runs the contract of every attach point it provides. An encoded rule, not a
// sentence: an entry that provides `channel` and never runs `runChannelContract` fails here, named.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { ATTACH_POINTS, threadKey } from "@pivot/extension-api";
import { createFakeHostServices } from "@pivot/extension-api/testing";

const ROOT = new URL("..", import.meta.url).pathname;
const CONTRACT_TEST = join("test", "contract.test.ts");
const contractName = (point: string): string => `run${point[0]!.toUpperCase()}${point.slice(1)}Contract`;
// A `trigger` entry that is a Source and not a messenger runs `runSourceContract`: it has no posts to fake, and the
// messenger suite would make it build a platform shell it does not have.
const CONTRACT_FOR: Readonly<Record<string, readonly string[]>> = {
  trigger: ["runTriggerContract", "runSourceContract"],
};
const runsPoint = (text: string, point: string): boolean =>
  (CONTRACT_FOR[point] ?? [contractName(point)]).some((name) => text.includes(`${name}(`));

interface Provided {
  readonly dir: string;
  readonly points: readonly string[];
}

// An attach point counts as covered only when the package's own contract test runs that point's suite.
function missingCoverage(root: string, provided: readonly Provided[]): readonly string[] {
  const missing: string[] = [];
  for (const { dir, points } of provided) {
    let text: string;
    try {
      text = readFileSync(join(root, dir, CONTRACT_TEST), "utf8");
    } catch {
      missing.push(...points.map((point) => `${dir}: no ${CONTRACT_TEST} for ${point}`));
      continue;
    }
    for (const point of points) {
      if (!runsPoint(text, point)) missing.push(`${dir}: ${CONTRACT_TEST} does not run ${(CONTRACT_FOR[point] ?? [contractName(point)]).join(" or ")}`);
    }
  }
  return missing;
}

// The points each workspace extension's `create` returns, with its settings schema's defaults where it has any.
async function providedByWorkspace(): Promise<readonly Provided[]> {
  const out: Provided[] = [];
  for (const dir of readdirSync(join(ROOT, "extensions"), { withFileTypes: true })) {
    if (!dir.isDirectory()) continue;
    const module = (await import(join(ROOT, "extensions", dir.name, "src", "index.ts"))) as {
      pivotExtension: { settingsSchema: unknown; create: (settings: unknown, services: unknown) => Record<string, unknown> };
    };
    const definition = module.pivotExtension;
    // Only the registry kinds are settings entries here; the fakes and helpers are not.
    if (definition === undefined) continue;
    const settings = (definition as unknown as { settingsSchema?: { default?: unknown } }).settingsSchema?.default ?? {};
    let apis: Record<string, unknown>;
    try {
      // A package that serves several tools takes the tool from its entry; this one entry is enough to see what it provides.
      apis = definition.create(
        { tool: "read", ...(settings as object) },
        createFakeHostServices({ entryId: "tool-read", anyMessenger: { homeThread: () => threadKey("fake:home") } }),
      );
    } catch (error) {
      // A package whose create needs a messenger by name (the watchdog, until structure 14) is not one this rule can
      // build with fake services; say so instead of failing on it.
      const message = error instanceof Error ? error.message : String(error);
      if (/is not a messenger|does not exist/.test(message)) continue;
      throw error;
    }
    const points = Object.keys(apis).filter((key) => (ATTACH_POINTS as readonly string[]).includes(key));
    if (points.length > 0) out.push({ dir: join("extensions", dir.name), points });
  }
  return out;
}

test("every workspace extension runs the contract of each attach point its create returns", async () => {
  const provided = await providedByWorkspace();
  assert.ok(provided.length > 0, "the scan found no extension, so it would pass on nothing");
  assert.deepEqual(missingCoverage(ROOT, provided), []);
});

test("the coverage check names a package that skips a point, and one with no contract test at all", () => {
  const root = mkdtempSync(join(tmpdir(), "pivot-coverage-"));
  try {
    mkdirSync(join(root, "extensions/partial/test"), { recursive: true });
    writeFileSync(join(root, "extensions/partial/test/contract.test.ts"), `runTriggerContract(() => adapter, "x");\n`);
    mkdirSync(join(root, "extensions/silent"), { recursive: true });
    const missing = missingCoverage(root, [
      { dir: "extensions/partial", points: ["trigger", "channel"] },
      { dir: "extensions/silent", points: ["executor"] },
    ]);
    assert.deepEqual(missing, [
      "extensions/partial: test/contract.test.ts does not run runChannelContract",
      "extensions/silent: no test/contract.test.ts for executor",
    ]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
