// launch.sh writes this exact literal into the sandbox's config.json before starting the host. Running it through
// the real settings loader here means a schema change that would break the sandbox fails this test, not a live
// launch.sh run (the drift issue 12 found: the `operator` key the schema now refuses).
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { DEFAULT_AGENT_ENTRIES } from "../../../../packages/host/src/agent-entries.ts";
import { loadPivotConfig } from "../../../../packages/host/src/config.ts";

const dir = await mkdtemp(join(tmpdir(), "verify-env-config-"));
after(() => rm(dir, { recursive: true, force: true }));

const SANDBOX_CONFIG = {
  version: 1,
  instance: "envchk-sandbox",
  models: { main: { provider: "fake", model: "m" }, executor: { provider: "fake", model: "m" } },
  extensions: {},
};

test("the sandbox config launch.sh writes passes the real settings loader", async () => {
  const path = join(dir, "config.json");
  await writeFile(path, JSON.stringify(SANDBOX_CONFIG));
  const importPackage = async (specifier: string): Promise<unknown> => {
    throw new Error(`no entry in the sandbox config names a package; got an import of ${specifier}`);
  };
  // No entry in extensions:{} names a package, so loadPivotConfig only adds the host's own default agent entries
  // (DEFAULT_AGENT_ENTRIES), never calling importPackage.
  const loaded = await loadPivotConfig({ path, importPackage });
  assert.equal(loaded.instance, "envchk-sandbox");
  assert.deepEqual(loaded.entries.map((entry) => entry.entryId).sort(), Object.keys(DEFAULT_AGENT_ENTRIES).sort());
});
