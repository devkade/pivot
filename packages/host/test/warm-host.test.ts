import assert from "node:assert/strict";
import { fork } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

test("a preloaded process cannot start on failed config checks", { timeout: 30_000 }, async (t) => {
  const home = await mkdtemp(join(tmpdir(), "warm-host-"));
  const config = join(home, "config.json");
  await writeFile(config, "{}");
  const child = fork(new URL("../src/warm-host.lazy.ts", import.meta.url), [], {
    env: { ...process.env, PIVOT_HOME: home, PIVOT_CONFIG: config, PI_CODING_AGENT_DIR: home },
    silent: true,
  });
  const exit = once(child, "exit");
  t.after(async () => {
    if (child.exitCode === null) child.kill();
    await exit;
    await rm(home, { recursive: true, force: true });
  });
  const reply = once(child, "message");
  child.send("check");
  const [result] = await reply;
  assert.equal(result.type, "checked");
  assert.ok(result.failures.length > 0);
  child.send({});
  assert.equal((await exit)[0], 1);
  assert.equal((await readdir(home)).includes("bot"), false);
});
