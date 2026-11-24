import assert from "node:assert/strict";
import { chmod } from "node:fs/promises";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { authorityFromEnv, DEFAULT_TAILNET_PORT, keepTailnet, publicPortOf, startTailnet, TAILNET_RETRY_MS, tailnetSettingsOf, type TailnetHandle } from "../src/tailnet.ts";

const DNS = "fox.tailnet-abc.ts.net";
const LOGIN = "alice@example.com";
const PORT = 4780;

// A fake `tailscale`: every argv is appended to argv.jsonl, `status --json` and `serve status --json` answer from
// control.json, and a `serve --https=P <target>` or `serve --https=P off` call mutates control.json's `serve` mapping
// the way the real CLI would, so a test can read back what was asked for. The real CLI is never run.
const FAKE_TAILSCALE = `#!/usr/bin/env node
import { readFileSync, writeFileSync, appendFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
const dir = dirname(fileURLToPath(import.meta.url));
const controlPath = join(dir, "control.json");
const args = process.argv.slice(2);
appendFileSync(join(dir, "argv.jsonl"), JSON.stringify(args) + "\\n");
const control = JSON.parse(readFileSync(controlPath, "utf8"));
if (args[0] === "status" && args[1] === "--json") {
  if (control.failStatus) process.exit(1);
  process.stdout.write(JSON.stringify(control.status ?? {}));
  process.exit(0);
}
if (args[0] === "serve" && args[1] === "status" && args[2] === "--json") {
  process.stdout.write(JSON.stringify(control.serve ?? {}));
  process.exit(0);
}
if (args[0] === "serve") {
  if (control.failServe) {
    process.stderr.write(control.failServe.stderr ?? "fake failure");
    process.exit(control.failServe.code ?? 1);
  }
  const dns = (control.status?.Self?.DNSName ?? "").replace(/\\.$/, "");
  const https = args.find((a) => a.startsWith("--https="));
  const port = https.slice("--https=".length);
  const authority = dns + ":" + port;
  control.serve = control.serve ?? {};
  control.serve.Web = control.serve.Web ?? {};
  control.serve.TCP = control.serve.TCP ?? {};
  if (args.at(-1) === "off") {
    delete control.serve.Web[authority];
    delete control.serve.TCP[port];
  } else {
    control.serve.Web[authority] = { Handlers: { "/": { Proxy: args.at(-1) } } };
    control.serve.TCP[port] = { HTTPS: true };
  }
  writeFileSync(controlPath, JSON.stringify(control));
  process.exit(0);
}
process.stderr.write("fake-tailscale: unrecognized args " + JSON.stringify(args));
process.exit(1);
`;

function statusOf(overrides: Record<string, unknown> = {}): unknown {
  return {
    BackendState: "Running",
    Self: { DNSName: `${DNS}.`, UserID: "1" },
    User: { "1": { LoginName: LOGIN } },
    CertDomains: [DNS],
    ...overrides,
  };
}

interface Fixture {
  readonly dir: string;
  argv(): string[][];
  serveWeb(): Record<string, { Handlers?: Record<string, { Proxy?: string }> }>;
  write(control: unknown): void;
}

async function withFakeTailscale<T>(control: unknown, body: (fixture: Fixture) => Promise<T>): Promise<T> {
  const dir = mkdtempSync(join(tmpdir(), "pivot-fake-tailscale-"));
  const cliPath = join(dir, "tailscale.mjs");
  writeFileSync(cliPath, FAKE_TAILSCALE);
  await chmod(cliPath, 0o755);
  writeFileSync(join(dir, "control.json"), JSON.stringify(control));
  writeFileSync(join(dir, "argv.jsonl"), "");
  const previous = process.env.TAILSCALE_COMMAND;
  process.env.TAILSCALE_COMMAND = cliPath;
  const fixture: Fixture = {
    dir,
    argv: () =>
      readFileSync(join(dir, "argv.jsonl"), "utf8")
        .split("\n")
        .filter((line) => line.length > 0)
        .map((line) => JSON.parse(line) as string[]),
    serveWeb: () => (JSON.parse(readFileSync(join(dir, "control.json"), "utf8")) as { serve?: { Web?: Record<string, { Handlers?: Record<string, { Proxy?: string }> }> } }).serve?.Web ?? {},
    write: (next) => writeFileSync(join(dir, "control.json"), JSON.stringify(next)),
  };
  try {
    return await body(fixture);
  } finally {
    if (previous === undefined) delete process.env.TAILSCALE_COMMAND;
    else process.env.TAILSCALE_COMMAND = previous;
    rmSync(dir, { recursive: true, force: true });
  }
}

const mutations = (fixture: Fixture): string[][] => fixture.argv().filter((argv) => argv[0] === "serve" && argv[1] !== "status");

test("tailnet: ready maps https://<dns>:<port> onto the public port and reports the owner's login", async () => {
  await withFakeTailscale({ status: statusOf(), serve: {} }, async (fixture) => {
    const handle = await startTailnet({ enabled: true, port: PORT });
    assert.deepEqual(handle.status, { state: "ready", url: `https://${DNS}:${PORT}`, allow: [LOGIN] });
    assert.deepEqual(handle.authority, { dns: DNS, port: PORT, allow: [LOGIN] });
    assert.deepEqual(mutations(fixture), [["serve", "--bg", "--yes", `--https=${PORT}`, `http://127.0.0.1:${PORT}`]]);
    assert.equal(fixture.serveWeb()[`${DNS}:${PORT}`]?.Handlers?.["/"]?.Proxy, `http://127.0.0.1:${PORT}`);
    await handle.close();
  });
});

test("tailnet: Funnel is never enabled and the allowlist overrides the owner's login", async () => {
  await withFakeTailscale({ status: statusOf(), serve: {} }, async (fixture) => {
    const handle = await startTailnet({ enabled: true, port: PORT, allow: ["phone@example.com"] });
    assert.deepEqual(handle.authority?.allow, ["phone@example.com"]);
    assert.equal(
      fixture.argv().some((argv) => argv.some((arg) => /funnel/i.test(arg))),
      false,
      "no CLI call may mention funnel",
    );
    await handle.close();
  });
});

test("tailnet: off makes no CLI call at all", async () => {
  await withFakeTailscale({ status: statusOf(), serve: {} }, async (fixture) => {
    const handle = await startTailnet({ enabled: false, port: PORT });
    assert.deepEqual(handle.status, { state: "off" });
    assert.equal(handle.authority, undefined);
    assert.deepEqual(fixture.argv(), []);
  });
});

test("tailnet: each failure state keeps its hint, publishes no authority and makes no serve mutation", async () => {
  const cases: { readonly name: string; readonly control: unknown; readonly state: string; readonly hint: RegExp }[] = [
    { name: "not-running", control: { status: statusOf({ BackendState: "Stopped" }), serve: {} }, state: "not-running", hint: /tailscale up/ },
    { name: "https-disabled", control: { status: statusOf({ CertDomains: [] }), serve: {} }, state: "https-disabled", hint: /HTTPS certificates/ },
    { name: "no DNSName", control: { status: statusOf({ Self: { UserID: "1" } }), serve: {} }, state: "error", hint: /MagicDNS/ },
    { name: "no owner login", control: { status: statusOf({ User: {} }), serve: {} }, state: "error", hint: /server\.tailscale\.allow/ },
    {
      name: "not operator",
      control: { status: statusOf(), serve: {}, failServe: { stderr: "access denied: must be operator" } },
      state: "error",
      hint: /sudo tailscale set --operator/,
    },
  ];
  for (const scenario of cases) {
    await withFakeTailscale(scenario.control, async (fixture) => {
      const lines: string[] = [];
      const handle = await startTailnet({ enabled: true, port: PORT, log: (line) => lines.push(line) });
      assert.equal(handle.status.state, scenario.state, scenario.name);
      assert.equal(handle.authority, undefined, scenario.name);
      assert.match("hint" in handle.status ? handle.status.hint : "", scenario.hint, scenario.name);
      assert.match(lines.join("\n"), /serving on loopback only/, scenario.name);
      assert.equal(fixture.serveWeb()[`${DNS}:${PORT}`], undefined, `${scenario.name}: no mapping may exist`);
    });
  }
});

test("tailnet: a missing CLI is not-installed", async () => {
  const previous = process.env.TAILSCALE_COMMAND;
  process.env.TAILSCALE_COMMAND = join(tmpdir(), "pivot-no-such-tailscale-binary");
  try {
    const handle = await startTailnet({ enabled: true, port: PORT });
    assert.equal(handle.status.state, "not-installed");
    assert.match("hint" in handle.status ? handle.status.hint : "", /Install Tailscale/);
  } finally {
    if (previous === undefined) delete process.env.TAILSCALE_COMMAND;
    else process.env.TAILSCALE_COMMAND = previous;
  }
});

test("tailnet: a foreign mapping on our port is refused, never replaced", async () => {
  const foreign = [
    { name: "another target", serve: { TCP: { [String(PORT)]: { HTTPS: true } }, Web: { [`${DNS}:${PORT}`]: { Handlers: { "/": { Proxy: "http://127.0.0.1:9999" } } } } } },
    { name: "funnel", serve: { AllowFunnel: { [`${DNS}:${PORT}`]: true } } },
    { name: "raw tcp", serve: { TCP: { [String(PORT)]: { TCPForward: "127.0.0.1:9999" } } } },
    { name: "another authority on the port", serve: { Web: { [`other.ts.net:${PORT}`]: { Handlers: { "/": { Proxy: "http://127.0.0.1:9999" } } } } } },
    { name: "extra handlers", serve: { Web: { [`${DNS}:${PORT}`]: { Handlers: { "/": { Proxy: `http://127.0.0.1:${PORT}` }, "/x": { Proxy: "http://127.0.0.1:9999" } } } } } },
  ];
  for (const scenario of foreign) {
    await withFakeTailscale({ status: statusOf(), serve: scenario.serve }, async (fixture) => {
      const handle = await startTailnet({ enabled: true, port: PORT });
      assert.equal(handle.status.state, "port-conflict", scenario.name);
      assert.equal(handle.authority, undefined, scenario.name);
      assert.deepEqual(mutations(fixture), [], `${scenario.name}: nothing foreign may be changed`);
      await handle.close();
      assert.deepEqual(mutations(fixture), [], `${scenario.name}: close may not change it either`);
    });
  }
});

test("tailnet: an existing mapping to our own target is adopted without a second serve call", async () => {
  const serve = { TCP: { [String(PORT)]: { HTTPS: true } }, Web: { [`${DNS}:${PORT}`]: { Handlers: { "/": { Proxy: `http://127.0.0.1:${PORT}` } } } } };
  await withFakeTailscale({ status: statusOf(), serve }, async (fixture) => {
    const handle = await startTailnet({ enabled: true, port: PORT });
    assert.equal(handle.status.state, "ready");
    assert.deepEqual(mutations(fixture), []);
    await handle.close();
    assert.deepEqual(mutations(fixture), [["serve", `--https=${PORT}`, "off"]], "the adopted mapping is ours to remove");
  });
});

test("tailnet: close removes our mapping, and leaves one that has since been re-targeted", async () => {
  await withFakeTailscale({ status: statusOf(), serve: {} }, async (fixture) => {
    const handle = await startTailnet({ enabled: true, port: PORT });
    await handle.close();
    assert.equal(fixture.serveWeb()[`${DNS}:${PORT}`], undefined, "our own mapping goes");
  });

  await withFakeTailscale({ status: statusOf(), serve: {} }, async (fixture) => {
    const handle = await startTailnet({ enabled: true, port: PORT });
    fixture.write({ status: statusOf(), serve: { TCP: { [String(PORT)]: { HTTPS: true } }, Web: { [`${DNS}:${PORT}`]: { Handlers: { "/": { Proxy: "http://127.0.0.1:12345" } } } } } });
    await handle.close();
    assert.equal(fixture.serveWeb()[`${DNS}:${PORT}`]?.Handlers?.["/"]?.Proxy, "http://127.0.0.1:12345", "someone else's mapping stays");
    assert.equal(
      mutations(fixture).some((argv) => argv.at(-1) === "off"),
      false,
    );
  });
});

test("tailnet settings: off by default, and the public port is 4780 only when it is on without a port of its own", () => {
  assert.deepEqual(tailnetSettingsOf(undefined), { enabled: false });
  assert.deepEqual(tailnetSettingsOf({ tailscale: { enabled: true } }), { enabled: true });
  assert.deepEqual(tailnetSettingsOf({ tailscale: { enabled: true, allow: [LOGIN, 7] } }), { enabled: true, allow: [LOGIN] });
  assert.equal(publicPortOf(undefined), undefined);
  assert.equal(publicPortOf({ tailscale: { enabled: true } }), DEFAULT_TAILNET_PORT);
  assert.equal(publicPortOf({ port: 5000, tailscale: { enabled: true } }), 5000);
  assert.equal(publicPortOf({ tailscale: { enabled: false } }), undefined);
});

test("tailnet: a generation reads the authority its supervisor published, and nothing else", () => {
  const authority = { dns: DNS, port: PORT, allow: [LOGIN] };
  assert.deepEqual(authorityFromEnv({ PIVOT_TAILNET: JSON.stringify(authority) }), authority);
  assert.equal(authorityFromEnv({}), undefined);
  assert.equal(authorityFromEnv({ PIVOT_TAILNET: "" }), undefined);
  assert.equal(authorityFromEnv({ PIVOT_TAILNET: "not json" }), undefined);
  assert.equal(authorityFromEnv({ PIVOT_TAILNET: JSON.stringify({ dns: DNS, port: "4780", allow: [] }) }), undefined);
});

// A delay the test releases by hand, so a retry runs exactly when the test says.
function manualDelay(): { delay(ms: number): Promise<void>; readonly asked: number[]; release(): void; waiting(): number } {
  const waits: (() => void)[] = [];
  const asked: number[] = [];
  return {
    delay: (ms) => {
      asked.push(ms);
      return new Promise<void>((resolve) => waits.push(resolve));
    },
    asked,
    release: () => waits.shift()?.(),
    waiting: () => waits.length,
  };
}

async function until(what: string, condition: () => boolean): Promise<void> {
  const deadline = Date.now() + 10_000;
  while (!condition()) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

test("keepTailnet: a CLI that fails at boot is tried again until Tailscale is up, then publishes and reports ready once", async () => {
  await withFakeTailscale({ status: statusOf(), serve: {}, failStatus: true }, async (fixture) => {
    const lines: string[] = [];
    const ready: TailnetHandle[] = [];
    const timer = manualDelay();
    const keeper = await keepTailnet({ enabled: true, port: PORT, log: (line) => lines.push(line), delay: timer.delay, onReady: (handle) => ready.push(handle) });
    assert.equal(keeper.current.status.state, "error");
    assert.equal(keeper.current.authority, undefined);

    // Two more failed attempts: the same failure line is not logged again.
    for (let i = 0; i < 2; i += 1) {
      await until("the next wait", () => timer.waiting() === 1);
      timer.release();
    }
    await until("the third wait", () => timer.waiting() === 1);
    assert.equal(lines.filter((line) => line.includes("serving on loopback only")).length, 1);
    assert.deepEqual(timer.asked, [TAILNET_RETRY_MS, TAILNET_RETRY_MS, TAILNET_RETRY_MS]);
    assert.deepEqual(ready, []);

    fixture.write({ status: statusOf(), serve: {} });
    timer.release();
    await until("ready", () => ready.length === 1);
    assert.deepEqual(keeper.current.authority, { dns: DNS, port: PORT, allow: [LOGIN] });
    assert.equal(ready[0], keeper.current);
    assert.equal(fixture.serveWeb()[`${DNS}:${PORT}`]?.Handlers?.["/"]?.Proxy, `http://127.0.0.1:${PORT}`);
    assert.equal(timer.waiting(), 0, "nothing is tried after ready");

    await keeper.close();
    assert.equal(fixture.serveWeb()[`${DNS}:${PORT}`], undefined, "close removes the mapping the late attempt made");
  });
});

test("keepTailnet: ready at once, or a failure only a person can fix, is never tried again", async () => {
  for (const control of [{ status: statusOf(), serve: {} }, { status: statusOf({ CertDomains: [] }), serve: {} }]) {
    await withFakeTailscale(control, async () => {
      const timer = manualDelay();
      let readyCalls = 0;
      const keeper = await keepTailnet({ enabled: true, port: PORT, delay: timer.delay, onReady: () => (readyCalls += 1) });
      await new Promise((resolve) => setTimeout(resolve, 50));
      assert.deepEqual(timer.asked, [], keeper.current.status.state);
      assert.equal(readyCalls, 0, "a first attempt that is ready needs no swap");
      await keeper.close();
    });
  }
});

test("keepTailnet: close ends the wait at once and nothing is tried after it", async () => {
  await withFakeTailscale({ status: statusOf({ BackendState: "Stopped" }), serve: {} }, async (fixture) => {
    const timer = manualDelay();
    const keeper = await keepTailnet({ enabled: true, port: PORT, delay: timer.delay, onReady: () => assert.fail("never ready") });
    await until("the first wait", () => timer.waiting() === 1);
    const calls = fixture.argv().length;
    fixture.write({ status: statusOf(), serve: {} });
    await keeper.close();
    assert.equal(fixture.argv().length, calls, "no attempt after close");
    assert.equal(fixture.serveWeb()[`${DNS}:${PORT}`], undefined);
  });
});
