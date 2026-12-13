import assert from "node:assert/strict";
import { fork } from "node:child_process";
import { once } from "node:events";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";

test("the same checkout child swaps code, restores single-use sources and refuses incompatible contracts before stop", { timeout: 60_000 }, async (t) => {
  const home = await mkdtemp(join(tmpdir(), "pivot-reload-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  for (const dir of ["bot/state", "agent", "pi", "example"]) await mkdir(join(home, dir), { recursive: true });
  const entry = join(home, "example", "index.mjs");
  const manifest = join(home, "example", "package.json");
  const log = join(home, "events");
  const choice = { provider: "fixture", model: "local" };
  await writeFile(join(home, "bot/config.json"), JSON.stringify({ version: 1, instance: "sample", models: { main: choice, executor: choice },
    extensions: { sample: { package: "sample-package", settings: {} } }, server: { enabled: true } }));
  await writeFile(join(home, "pi/models.json"), JSON.stringify({ providers: { fixture: { api: "openai-completions", baseUrl: "http://127.0.0.1:1", apiKey: "fixture-key", models: [{ id: "local" }] } } }));
  await writeFile(manifest, "{}");
  const save = (version: string, stateVersion = 1, parameter = "string") => writeFile(entry, `
    import { appendFileSync, existsSync } from "node:fs";
    const record = event => appendFileSync(${JSON.stringify(log)}, event + " ${version}\\n");
    export const pivotExtension = {
      settingsSchema: { type: "object", properties: {} }, stateVersion: ${stateVersion},
      create() {
        let started = false;
        return {
          trigger: { name: "sample", async start() {
            if (started) throw Error("single use");
            started = true;
            record("start");
            if ("${version}" === "broken" || existsSync(${JSON.stringify(join(home, "offline"))})) throw Error("cannot start");
            return { async stop() { record("stop"); } };
          } },
          agent: { kind: "agent", scope: "main", durable: { name: "sample", tools: [{ name: "sample_tool", description: "sample",
            parameters: { type: "object", properties: { input: { type: "${parameter}" } } }, async execute() { return { output: [] }; } }] } }
        };
      }
    };
  `);
  await save("one");
  const resolver = join(home, "resolve.mjs");
  await writeFile(resolver, `import { registerHooks } from "node:module";
    registerHooks({ resolve(name, context, next) {
      return next(name === "sample-package" ? ${JSON.stringify(pathToFileURL(entry).href)} : name, context);
    } });`);
  const child = fork(new URL("../src/main.ts", import.meta.url), [], {
    env: { HOME: home, PATH: process.env.PATH, PIVOT_HOME: home, PI_CODING_AGENT_DIR: join(home, "pi") }, silent: true, execArgv: ["--import", resolver], timeout: 45_000,
  });
  let output = "";
  child.stdout?.on("data", chunk => { output += chunk; });
  child.stderr?.on("data", chunk => { output += chunk; });
  const closed = once(child, "close");
  const message = async () => Promise.race([once(child, "message").then(([value]) => value), closed.then(() => assert.fail(output))]);
  try {
    assert.equal((await message()).type, "prepared");
    child.send({ type: "go" });
    assert.equal((await message()).type, "ready");
    let id = 0;
    const reload = async (outcome: string) => {
      child.send({ type: "reload-extensions", id: ++id });
      const reply = await message();
      assert.equal(reply.id, id, output);
      assert.equal(reply.outcome, outcome, output);
    };
    await save("two");
    await reload("reloaded");
    await save("broken");
    await reload("failed");
    await save("three", 2);
    await reload("restart");
    await save("three", 1, "integer");
    await reload("restart");
    await save("three");
    await writeFile(manifest, '{"dependencies":{"shared":"2"}}');
    await reload("restart");
    assert.equal(await readFile(log, "utf8"), "start one\nstop one\nstart two\nstop two\nstart broken\nstart two\n");
    // If even the old source cannot reconnect, U5 requires a failed release to recover the saved executable.
    await writeFile(manifest, "{}");
    await writeFile(join(home, "offline"), "");
    await reload("restart");
    assert.ok((await readFile(log, "utf8")).endsWith("stop two\nstart three\nstart two\n"));
    child.send({ type: "drain", id: 42 });
    assert.deepEqual(await message(), { type: "drained", id: 42 });
    child.send({ type: "release" });
    assert.equal((await closed)[0], 1, output);
  } finally {
    if (child.exitCode === null) child.kill();
    await closed;
  }
});
