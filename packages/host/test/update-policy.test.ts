import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { createUpdatePanel } from "../src/panels/update-apply.ts";
import { availableUpdateId } from "../src/panels/update-release.ts";
import { recommendRelease, type ReleasePolicy } from "../src/update/policy.ts";

function installation(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), "pivot-policy-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  writeFileSync(join(root, "pivot-release.json"), JSON.stringify({ tag: "v1.9.0" }));
  return root;
}

const published = { tag: "v1.10.0", pin: "approved" };
const press = { kind: "release-v1", pin: published.pin } as const;

test("the update policy import graph ends at pure version interpretation", () => {
  for (const file of ["policy", "versions"]) {
    const source = readFileSync(new URL(`../src/update/${file}.ts`, import.meta.url), "utf8");
    const edges = [...source.matchAll(/\b(?:from\s+|import\s*(?:\(\s*)?|require\s*\(\s*)["']([^"']+)["']/g)];
    assert.deepEqual(edges.map((match) => match[1]), file === "policy" ? ["./versions.ts"] : []);
  }
});

test("a pre-policy caller still sees stable releases, but a pre-pin launcher cannot authorize an update", async (t) => {
  const root = installation(t);
  const manual = createUpdatePanel({ root, newest: async () => published });
  assert.equal(availableUpdateId(await manual.read()), published.tag);
  const panel = createUpdatePanel({ root, newest: async () => ({ tag: published.tag }),
    releaseUpdate: async () => assert.fail("missing launcher pin") });
  assert.equal(availableUpdateId(await panel.read()), published.tag);
  assert.equal((await panel.act(press)).result, "refused");
  assert.deepEqual(recommendRelease({ installed: "v1.9.0", candidate: published.tag }),
    { targetId: published.tag, explanation: "v1.9.0 → v1.10.0" });
});

for (const [name, tag, releasePolicy] of [
  ["fabricated tag", published.tag, () => ({ targetId: "v9.9.9", explanation: "override" })],
  ["downgrade", "v1.8.0", () => ({ targetId: "v1.8.0", explanation: "override" })],
  ["exception", published.tag, () => { throw new Error("private detail"); }],
  ["old response without an explanation", published.tag, (() => ({ targetId: published.tag })) as unknown as ReleasePolicy],
] as const) {
  test(`policy failure is read-only for ${name}`, async (t) => {
    const launches: string[] = [];
    const panel = createUpdatePanel({ root: installation(t), releasePolicy, newest: async () => ({ ...published, tag }),
      releaseUpdate: async (target) => { launches.push(target); return { result: "started" }; } });
    const state = await panel.read();
    assert.equal(state.versions.newest?.tag, tag);
    assert.equal(state.releaseBlocked, "업데이트 정책을 확인할 수 없어 릴리스 정보만 표시합니다");
    assert.equal(state.versions.newest?.pin, undefined);
    assert.equal((await panel.act(press)).result, "refused");
    assert.deepEqual(launches, []);
  });
}

test("a self-update pins the policy before lookup and launches only the approved tag and pin across reload", async (t) => {
  const lookup = Promise.withResolvers<typeof published>();
  const started = Promise.withResolvers<void>();
  const launches: string[][] = [];
  const inputs: unknown[] = [];
  const options = {
    root: installation(t),
    newest: () => { started.resolve(); return lookup.promise; },
    releasePolicy: ((input) => { inputs.push(input); return recommendRelease(input); }) satisfies ReleasePolicy,
    releaseUpdate: async (tag: string, pin: string) => { launches.push([tag, pin]); return { result: "started" } as const; },
  };
  const panel = createUpdatePanel(options);
  const pending = panel.act(press);
  await started.promise;
  options.releasePolicy = () => ({ explanation: "paused" });
  lookup.resolve(published);
  assert.deepEqual(await pending, { result: "started" });
  assert.deepEqual(inputs, [{ installed: "v1.9.0", candidate: published.tag }]);
  assert.equal((await panel.read()).releaseBlocked, "paused");
  assert.equal((await panel.act(press)).result, "refused");
  assert.deepEqual(launches, [[published.tag, published.pin]]);
});
