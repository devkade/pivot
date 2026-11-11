// main.ts as a real process: the one path server.ts's unit tests cannot cover, since startConsoleServer there never
// goes through main.ts's own EADDRINUSE handling or process.exit.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { promisify } from "node:util";

const run = promisify(execFile);
const MAIN = new URL("../src/main.ts", import.meta.url).pathname;

test("the console exits 1, naming the port and the settings path, when its port is already in use", async () => {
  const dir = mkdtempSync(join(tmpdir(), "pivot-console-port-"));
  try {
    const taken = createServer();
    await new Promise<void>((resolve) => taken.listen(0, "127.0.0.1", resolve));
    const port = (taken.address() as AddressInfo).port;
    const botDir = join(dir, "bot");
    mkdirSync(botDir, { recursive: true });
    const configPath = join(botDir, "config.json");
    writeFileSync(
      configPath,
      JSON.stringify({ version: 1, instance: "port-test", models: { main: { provider: "p", model: "m" }, executor: { provider: "p", model: "m" } }, extensions: {}, console: { port } }),
      "utf8",
    );

    await assert.rejects(
      run(process.execPath, [MAIN], { env: { ...process.env, PIVOT_HOME: dir, PIVOT_CONFIG: configPath }, timeout: 15_000 }),
      (error: unknown) => {
        const { code, stderr } = error as { code: number; stderr: string };
        assert.equal(code, 1);
        assert.match(stderr, /console\.port/);
        assert.ok(stderr.includes(configPath), `stderr should name ${configPath}: ${stderr}`);
        return true;
      },
    );
    taken.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
