import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { chmod, link, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer, connect, type AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { waitForValue } from "@pivot/extension-api/testing";

// The supervisor itself (supervisor-cli.ts), run as launchd runs it: it binds the public port and only then publishes
// the Serve mapping, and removes that mapping when it is asked to stop. A fake `tailscale` stands in for the CLI, so
// no real Serve configuration is ever touched.
const CLI = fileURLToPath(new URL("../src/supervisor-cli.ts", import.meta.url));
const REPO = fileURLToPath(new URL("../../../", import.meta.url));
const DNS = "fox.tailnet-abc.ts.net";
const LOGIN = "alice@example.com";

const FAKE_TAILSCALE = `#!/usr/bin/env node
import { readFileSync, renameSync, writeFileSync, appendFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
const dir = dirname(fileURLToPath(import.meta.url));
const controlPath = join(dir, "control.json");
const args = process.argv.slice(2);
appendFileSync(join(dir, "argv.jsonl"), JSON.stringify(args) + "\\n");
const control = JSON.parse(readFileSync(controlPath, "utf8"));
if (args[0] === "status" && args[1] === "--json") {
  process.stdout.write(JSON.stringify(control.status ?? {}));
  process.exit(0);
}
if (args[0] === "serve" && args[1] === "status" && args[2] === "--json") {
  process.stdout.write(JSON.stringify(control.serve ?? {}));
  process.exit(0);
}
if (args[0] === "serve") {
  const dns = (control.status?.Self?.DNSName ?? "").replace(/\\.$/, "");
  const https = args.find((a) => a.startsWith("--https="));
  const port = https.slice("--https=".length);
  const authority = dns + ":" + port;
  control.serve = control.serve ?? { Web: {}, TCP: {} };
  control.serve.Web = control.serve.Web ?? {};
  control.serve.TCP = control.serve.TCP ?? {};
  if (args.at(-1) === "off") {
    delete control.serve.Web[authority];
    delete control.serve.TCP[port];
  } else {
    control.serve.Web[authority] = { Handlers: { "/": { Proxy: args.at(-1) } } };
    control.serve.TCP[port] = { HTTPS: true };
  }
  const next = controlPath + "." + process.pid;
  writeFileSync(next, JSON.stringify(control));
  renameSync(next, controlPath);
  process.exit(0);
}
process.exit(1);
`;

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const probe = createServer();
    probe.once("error", reject);
    probe.listen(0, "127.0.0.1", () => {
      const { port } = probe.address() as AddressInfo;
      probe.close(() => resolve(port));
    });
  });
}

const connects = (port: number): Promise<boolean> =>
  new Promise((resolve) => {
    const socket = connect({ host: "127.0.0.1", port }, () => {
      socket.destroy();
      resolve(true);
    });
    socket.once("error", () => resolve(false));
  });


// The supervisor's swap spans process starts, so it gets more than the default wait.
const waitFor = <T>(what: string, read: () => Promise<T | undefined>): Promise<T> => waitForValue(read, what, { ms: 30_000, pollMs: 5 });

test("the supervisor publishes the Serve mapping once its proxy holds the public port, and removes it when it stops", { timeout: 90_000 }, async () => {
  const dir = await mkdtemp(join(tmpdir(), "pivot-supervisor-tailnet-"));
  const cliPath = join(dir, "tailscale.mjs");
  const argvPath = join(dir, "argv.jsonl");
  const controlPath = join(dir, "control.json");
  const port = await freePort();
  await writeFile(cliPath, FAKE_TAILSCALE);
  await chmod(cliPath, 0o755);
  await writeFile(argvPath, "");
  await writeFile(
    controlPath,
    JSON.stringify({
      status: { BackendState: "Running", Self: { DNSName: `${DNS}.`, UserID: "1" }, User: { "1": { LoginName: LOGIN } }, CertDomains: [DNS] },
      serve: {},
    }),
  );
  const configPath = join(dir, "config.json");
  // Enough settings for the supervisor's own plain-JSON read; the child generation is not what this test watches.
  await writeFile(configPath, JSON.stringify({ version: 1, instance: "tailnet-test", server: { port, tailscale: { enabled: true, allow: [LOGIN] } } }));

  const argv = async (): Promise<string[][]> =>
    (await readFile(argvPath, "utf8"))
      .split("\n")
      .filter((line) => line.length > 0)
      .map((line) => JSON.parse(line) as string[]);
  const mapping = async (): Promise<string | undefined> => {
    const control = JSON.parse(await readFile(controlPath, "utf8")) as { serve?: { Web?: Record<string, { Handlers?: Record<string, { Proxy?: string }> }> } };
    return control.serve?.Web?.[`${DNS}:${port}`]?.Handlers?.["/"]?.Proxy;
  };

  // Pin the version an already-open reader sees across publication.
  const snapshot = join(dir, "before.json");
  await link(controlPath, snapshot);
  const child = spawn(process.execPath, [CLI], {
    cwd: REPO,
    stdio: ["ignore", "ignore", "ignore"],
    env: { ...process.env, PIVOT_HOME: join(dir, "home"), PIVOT_CONFIG: configPath, TAILSCALE_COMMAND: cliPath },
  });
  const exited = new Promise<void>((resolve) => child.once("exit", () => resolve()));
  try {
    const target = await waitFor("the Serve mapping", mapping);
    assert.equal(target, `http://127.0.0.1:${port}`);
    assert.deepEqual(JSON.parse(await readFile(snapshot, "utf8")).serve, {});
    assert.equal(await connects(port), true, "the public port is already bound when the mapping exists");
    const calls = await argv();
    assert.deepEqual(
      calls.filter((call) => call[0] === "serve" && call[1] !== "status"),
      [["serve", "--bg", "--yes", `--https=${port}`, `http://127.0.0.1:${port}`]],
    );
  } finally {
    child.kill("SIGTERM");
    await exited;
  }
  assert.equal(await mapping(), undefined, "stopping removes the mapping it created");
  assert.ok(
    (await argv()).some((call) => call.join(" ") === `serve --https=${port} off`),
    "the teardown call names our own port",
  );
  await rm(dir, { recursive: true, force: true });
});
