import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { chmod } from "node:fs/promises";
import { request } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { MemoryStorage } from "@earendil-works/pi-durable/storage/memory";
import { startPivotHost, type PivotHost } from "@pivot/host";
import { fauxModels, say, scripted } from "../../host/test/kit.ts";
import { startConsoleServer, type ConsoleServer } from "../src/server.ts";

const OPTIONS = { timeout: 30_000 };
const DNS = "fox.tailnet-abc.ts.net";
const LOGIN = "alice@example.com";

// A fake `tailscale`: every argv is appended to argv.jsonl, `status --json` and `serve status --json` answer from
// control.json, and a `serve --https=P <target>` or `serve --https=P off` call mutates control.json's `serve`
// mapping the same way the real CLI would, so a test can read it back to assert what the console asked for.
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
  const authority = \`\${dns}:\${https.slice("--https=".length)}\`;
  control.serve = control.serve ?? {};
  control.serve.Web = control.serve.Web ?? {};
  control.serve.TCP = control.serve.TCP ?? {};
  const port = https.slice("--https=".length);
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

function statusOf(certDomains: readonly string[] = [DNS]): unknown {
  return {
    BackendState: "Running",
    Self: { DNSName: `${DNS}.`, UserID: "1" },
    User: { "1": { LoginName: LOGIN } },
    CertDomains: certDomains,
  };
}

interface Fixture {
  readonly dir: string;
  readonly cliPath: string;
  argv(): string[][];
  control(): { readonly serve?: { readonly Web?: Record<string, { readonly Handlers?: Record<string, { readonly Proxy?: string }> }> } };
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
    cliPath,
    argv: () =>
      readFileSync(join(dir, "argv.jsonl"), "utf8")
        .split("\n")
        .filter((line) => line.length > 0)
        .map((line) => JSON.parse(line) as string[]),
    control: () => JSON.parse(readFileSync(join(dir, "control.json"), "utf8")),
  };
  try {
    return await body(fixture);
  } finally {
    if (previous === undefined) delete process.env.TAILSCALE_COMMAND;
    else process.env.TAILSCALE_COMMAND = previous;
    rmSync(dir, { recursive: true, force: true });
  }
}

interface RawResponse {
  readonly status: number;
  readonly body: string;
}

// node:http.request, not fetch: admission tests need a Host header that does not match the socket's own address,
// which fetch (undici) will not let a caller override.
function rawRequest(port: number, path: string, options: { readonly method?: string; readonly headers?: Record<string, string>; readonly body?: string } = {}): Promise<RawResponse> {
  return new Promise((resolve, reject) => {
    const req = request({ host: "127.0.0.1", port, path, method: options.method ?? "GET", headers: options.headers }, (res) => {
      const chunks: Buffer[] = [];
      res.on("data", (chunk: Buffer) => chunks.push(chunk));
      res.on("end", () => resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString("utf8") }));
    });
    req.on("error", reject);
    req.end(options.body);
  });
}

interface Ctx {
  readonly host: PivotHost;
  readonly consoleServer: ConsoleServer;
  readonly authority: string;
}

async function withConsole(fixture: Fixture, extra: Partial<Parameters<typeof startConsoleServer>[0]> & { readonly allow?: readonly string[] }, body: (ctx: Ctx) => Promise<void>): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), "pivot-console-"));
  const socketPath = join(dir, "operator.sock");
  const main = scripted((last) => say(`echo: ${last.text}`));
  const host = await startPivotHost({
    ...fauxModels(main),
    openStorage: async () => new MemoryStorage(),
    plugins: [],
    messengers: [],
    builtinExecutor: { workRoot: join(dir, "work"), agentHome: join(dir, "home") },
    operator: { socketPath, instance: "test-instance" },
  });
  const consoleServer = await startConsoleServer({ socketPath, port: 0, tailscale: true, allow: extra.allow, ...extra });
  try {
    await body({ host, consoleServer, authority: `${DNS}:${consoleServer.port}` });
  } finally {
    await consoleServer.close();
    await host.close();
    rmSync(dir, { recursive: true, force: true });
    void fixture;
  }
}

test("ready: serve is called with --bg --yes --https=P http://127.0.0.1:P, and /api/access reports the https url and owner allowlist", OPTIONS, async () => {
  await withFakeTailscale({ status: statusOf(), serve: {} }, async (fixture) => {
    await withConsole(fixture, {}, async ({ consoleServer, authority }) => {
      const port = consoleServer.port;
      assert.ok(fixture.argv().some((argv) => argv.join(" ") === `serve --bg --yes --https=${port} http://127.0.0.1:${port}`), `expected a serve call, got ${JSON.stringify(fixture.argv())}`);
      const res = await rawRequest(port, "/api/access", { headers: { "x-pivot-token": consoleServer.token } });
      assert.equal(res.status, 200);
      const body = JSON.parse(res.body) as { state: string; url?: string; allow?: string[] };
      assert.equal(body.state, "ready");
      assert.equal(body.url, `https://${authority}`);
      assert.deepEqual(body.allow, [LOGIN]);
    });
  });
});

test("remote admission: allowed login, right Host and token reach a token-protected route; disallowed login, no login, wrong Host, or a loopback Origin on POST /api/say are refused", OPTIONS, async () => {
  await withFakeTailscale({ status: statusOf(), serve: {} }, async (fixture) => {
    await withConsole(fixture, { allow: [LOGIN] }, async ({ consoleServer, authority }) => {
      const port = consoleServer.port;
      const base = { "x-forwarded-for": "100.64.0.5", "x-pivot-token": consoleServer.token, host: authority };

      const admitted = await rawRequest(port, "/api/tickets", { headers: { ...base, "tailscale-user-login": LOGIN } });
      assert.equal(admitted.status, 200);

      const disallowed = await rawRequest(port, "/api/tickets", { headers: { ...base, "tailscale-user-login": "mallory@example.com" } });
      assert.equal(disallowed.status, 403);

      const noLogin = await rawRequest(port, "/api/tickets", { headers: base });
      assert.equal(noLogin.status, 403);

      const wrongHost = await rawRequest(port, "/api/tickets", { headers: { ...base, host: `127.0.0.1:${port}`, "tailscale-user-login": LOGIN } });
      assert.equal(wrongHost.status, 403);

      const loopbackOrigin = await rawRequest(port, "/api/say", {
        method: "POST",
        headers: { ...base, "tailscale-user-login": LOGIN, origin: `http://127.0.0.1:${port}`, "content-type": "application/json" },
        body: JSON.stringify({ text: "should not land", clientMessageId: "m1" }),
      });
      assert.equal(loopbackOrigin.status, 403);

      const sayAdmitted = await rawRequest(port, "/api/say", {
        method: "POST",
        headers: { ...base, "tailscale-user-login": LOGIN, origin: `https://${authority}`, "content-type": "application/json" },
        body: JSON.stringify({ text: "hello from the tailnet", clientMessageId: "m2" }),
      });
      assert.equal(sayAdmitted.status, 200);
    });
  });
});

test("port conflict: Serve already maps P to a foreign target, so no serve call is made and the local console still serves while /api/access reports port-conflict", OPTIONS, async () => {
  await withFakeTailscale({ status: statusOf(), serve: {} }, async (fixture) => {
    // Port 0 is resolved only once the server is listening, so pre-seed the conflict after picking a free port by
    // starting the console once to learn the port, then restart it against a control file primed with that port taken.
    const probe = await startConsoleServer({ socketPath: join(mkdtempSync(join(tmpdir(), "pivot-probe-")), "operator.sock"), port: 0, tailscale: false });
    const port = probe.port;
    await probe.close();
    const control = { status: statusOf(), serve: { TCP: { [String(port)]: { HTTPS: true } }, Web: { [`${DNS}:${port}`]: { Handlers: { "/": { Proxy: "http://127.0.0.1:9999" } } } } } };
    writeFileSync(join(fixture.dir, "control.json"), JSON.stringify(control));

    const dir = mkdtempSync(join(tmpdir(), "pivot-console-"));
    const consoleServer = await startConsoleServer({ socketPath: join(dir, "operator.sock"), port, tailscale: true, allow: [LOGIN] });
    try {
      assert.ok(!fixture.argv().some((argv) => argv[0] === "serve" && argv[1] !== "status"), "no serve mutation should run on conflict");
      const res = await rawRequest(port, "/api/access", { headers: { "x-pivot-token": consoleServer.token } });
      const body = JSON.parse(res.body) as { state: string };
      assert.equal(body.state, "port-conflict");
      // No operator socket is attached in this test: the local console still serves the request, reaching its own
      // "unavailable" response rather than the 403 a blocked request would get.
      const local = await rawRequest(port, "/api/tickets", { headers: { "x-pivot-token": consoleServer.token } });
      assert.equal(local.status, 503);
    } finally {
      await consoleServer.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

test("adoption and teardown: an existing mapping to our target is adopted with no new serve call, and close removes it only if it still targets us", OPTIONS, async () => {
  await withFakeTailscale({ status: statusOf(), serve: {} }, async (fixture) => {
    const probe = await startConsoleServer({ socketPath: join(mkdtempSync(join(tmpdir(), "pivot-probe-")), "operator.sock"), port: 0, tailscale: false });
    const port = probe.port;
    await probe.close();
    const control = { status: statusOf(), serve: { TCP: { [String(port)]: { HTTPS: true } }, Web: { [`${DNS}:${port}`]: { Handlers: { "/": { Proxy: `http://127.0.0.1:${port}` } } } } } };
    writeFileSync(join(fixture.dir, "control.json"), JSON.stringify(control));

    const dir = mkdtempSync(join(tmpdir(), "pivot-console-"));
    const consoleServer = await startConsoleServer({ socketPath: join(dir, "operator.sock"), port, tailscale: true, allow: [LOGIN] });
    assert.ok(!fixture.argv().some((argv) => argv[0] === "serve" && argv[1] !== "status"), "adopting an existing mapping must not call serve again");
    await consoleServer.close();
    assert.ok(fixture.argv().some((argv) => argv.join(" ") === `serve --https=${port} off`), `expected a teardown call, got ${JSON.stringify(fixture.argv())}`);
    rmSync(dir, { recursive: true, force: true });
  });

  await withFakeTailscale({ status: statusOf(), serve: {} }, async (fixture) => {
    const probe = await startConsoleServer({ socketPath: join(mkdtempSync(join(tmpdir(), "pivot-probe-")), "operator.sock"), port: 0, tailscale: false });
    const port = probe.port;
    await probe.close();
    const control = { status: statusOf(), serve: {} };
    writeFileSync(join(fixture.dir, "control.json"), JSON.stringify(control));

    const dir = mkdtempSync(join(tmpdir(), "pivot-console-"));
    const consoleServer = await startConsoleServer({ socketPath: join(dir, "operator.sock"), port, tailscale: true, allow: [LOGIN] });
    // Something else re-targeted our port before we close: teardown must not touch a mapping that is no longer ours.
    const current = fixture.control() as { serve: { Web: Record<string, unknown> } };
    current.serve.Web[`${DNS}:${port}`] = { Handlers: { "/": { Proxy: "http://127.0.0.1:12345" } } };
    writeFileSync(join(fixture.dir, "control.json"), JSON.stringify(current));
    const before = fixture.argv().length;
    await consoleServer.close();
    assert.ok(!fixture.argv().slice(before).some((argv) => argv.join(" ") === `serve --https=${port} off`), "teardown must not run once the mapping targets something else");
    rmSync(dir, { recursive: true, force: true });
  });
});

test("without --tailscale, no tailscale CLI call is made at all", OPTIONS, async () => {
  await withFakeTailscale({ status: statusOf(), serve: {} }, async (fixture) => {
    const dir = mkdtempSync(join(tmpdir(), "pivot-console-"));
    const consoleServer = await startConsoleServer({ socketPath: join(dir, "operator.sock"), port: 0 });
    try {
      assert.deepEqual(fixture.argv(), []);
      const res = await rawRequest(consoleServer.port, "/api/access", { headers: { "x-pivot-token": consoleServer.token } });
      assert.equal(JSON.parse(res.body).state, "off");
    } finally {
      await consoleServer.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
