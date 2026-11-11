import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { request } from "node:http";
import { test } from "node:test";
import { MemoryStorage } from "@earendil-works/pi-durable/storage/memory";
import { startPivotHost, type PivotHost } from "@pivot/host";
import { fauxModels, say, scripted, withTimeout } from "../../host/test/kit.ts";
import { startConsoleServer, type ConsoleServer } from "../src/server.ts";

const OPTIONS = { timeout: 30_000 };

interface Ctx {
  readonly host: PivotHost;
  readonly consoleServer: ConsoleServer;
  readonly origin: string;
}

async function withConsole(body: (ctx: Ctx) => Promise<void>, startHost = true): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), "pivot-console-"));
  const socketPath = join(dir, "operator.sock");
  const main = scripted((last) => say(`echo: ${last.text}`));
  const host = startHost
    ? await startPivotHost({
        ...fauxModels(main),
        openStorage: async () => new MemoryStorage(),
        extensions: [],
        messengers: [],
        builtinExecutor: { workRoot: join(dir, "work"), agentHome: join(dir, "home") },
        operator: { socketPath, instance: "test-instance" },
      })
    : undefined;
  const consoleServer = await startConsoleServer({ socketPath, port: 0 });
  try {
    await body({ host: host!, consoleServer, origin: `http://127.0.0.1:${consoleServer.port}` });
  } finally {
    await consoleServer.close();
    await host?.close();
    rmSync(dir, { recursive: true, force: true });
  }
}

function apiUrl(consoleServer: ConsoleServer, path: string): string {
  return `http://127.0.0.1:${consoleServer.port}${path}`;
}

type FollowEntry = { kind: string; text: string };

// Reads Server-Sent `data:` frames off one follow response, across repeated `until` calls, until a predicate matches
// an entry of a batch or the wait times out.
class FollowReader {
  readonly #reader: ReadableStreamDefaultReader<Uint8Array>;
  readonly #decoder = new TextDecoder();
  #buffer = "";

  constructor(res: Response) {
    this.#reader = res.body!.getReader();
  }

  until(predicate: (entry: FollowEntry) => boolean, timeoutMs = 15_000): Promise<FollowEntry> {
    return withTimeout(
      (async () => {
        for (;;) {
          let at: number;
          while ((at = this.#buffer.indexOf("\n\n")) >= 0) {
            const frame = this.#buffer.slice(0, at);
            this.#buffer = this.#buffer.slice(at + 2);
            if (!frame.startsWith("data: ")) continue;
            const payload = JSON.parse(frame.slice("data: ".length)) as { type: string; entries?: FollowEntry[] };
            const found = payload.type === "entries" ? payload.entries?.find(predicate) : undefined;
            if (found) return found;
          }
          const { value, done } = await this.#reader.read();
          if (done) throw new Error("the follow stream ended");
          this.#buffer += this.#decoder.decode(value, { stream: true });
        }
      })(),
      "a matching conversation entry",
      timeoutMs,
    );
  }

  close(): Promise<void> {
    return this.#reader.cancel().catch(() => undefined);
  }
}

test("POST /api/say with a loopback Origin reaches Main, whose reply appears on the follow", OPTIONS, async () => {
  await withConsole(async ({ consoleServer, origin }) => {
    const follow = await fetch(apiUrl(consoleServer, `/api/follow?conversation=main`));
    assert.equal(follow.status, 200);
    const reader = new FollowReader(follow);
    const said = await fetch(apiUrl(consoleServer, "/api/say"), {
      method: "POST",
      headers: { "content-type": "application/json", origin },
      body: JSON.stringify({ text: "hello from the browser", clientMessageId: "m1" }),
    });
    assert.equal(said.status, 200);
    try {
      await reader.until((entry) => entry.kind === "trigger" && entry.text === "hello from the browser");
      await reader.until((entry) => entry.kind === "assistant" && entry.text.includes("hello from the browser"));
    } finally {
      await reader.close();
    }
  });
});

test("a rebinding Host is refused on reads, a foreign Origin is refused on POST; nothing reaches Main", OPTIONS, async () => {
  await withConsole(async ({ consoleServer }) => {
    assert.equal(await statusWithHost(consoleServer.port, "/api/tickets", "evil.example:" + consoleServer.port), 403);
    assert.equal(await statusWithHost(consoleServer.port, "/", "evil.example:" + consoleServer.port), 403);

    const badOrigin = await fetch(apiUrl(consoleServer, "/api/say"), {
      method: "POST",
      headers: { "content-type": "application/json", origin: "http://evil.example" },
      body: JSON.stringify({ text: "should not land", clientMessageId: "m2" }),
    });
    assert.equal(badOrigin.status, 403);

    const history = await fetch(apiUrl(consoleServer, "/api/history?conversation=main"));
    const page = (await history.json()) as { items: { text: string }[] };
    assert.ok(!page.items.some((item) => item.text === "should not land"));
  });
});

// fetch cannot set Host; a DNS-rebinding page reaches 127.0.0.1 with its own domain in Host.
function statusWithHost(port: number, path: string, host: string): Promise<number> {
  return new Promise((resolve, reject) => {
    const req = request({ host: "127.0.0.1", port, path, headers: { host } }, (res) => {
      res.resume();
      resolve(res.statusCode ?? 0);
    });
    req.on("error", reject);
    req.end();
  });
}

test("POST /api/say with a ticketId prefixes the text instead of routing to the Ticket", OPTIONS, async () => {
  await withConsole(async ({ consoleServer, origin }) => {
    const follow = await fetch(apiUrl(consoleServer, `/api/follow?conversation=main`));
    const reader = new FollowReader(follow);
    const said = await fetch(apiUrl(consoleServer, "/api/say"), {
      method: "POST",
      headers: { "content-type": "application/json", origin },
      body: JSON.stringify({ text: "status please", clientMessageId: "m3", ticketId: "tk-42" }),
    });
    assert.equal(said.status, 200);
    try {
      const entry = await reader.until((e) => e.kind === "trigger" && e.text.startsWith("[re: ticket tk-42]"));
      assert.equal(entry.text, "[re: ticket tk-42]\nstatus please");
    } finally {
      await reader.close();
    }
  });
});

test("GET /api/access carries the identity startConsoleServer was given, alongside the existing tailnet fields", OPTIONS, async () => {
  const dir = mkdtempSync(join(tmpdir(), "pivot-console-"));
  const consoleServer = await startConsoleServer({ socketPath: join(dir, "operator.sock"), port: 0, identity: { instance: "x-test", home: "~/.pivot-dev", defaultHome: false } });
  try {
    const res = await fetch(`http://127.0.0.1:${consoleServer.port}/api/access`);
    assert.equal(res.status, 200);
    const body = (await res.json()) as { state: string; identity: unknown };
    assert.equal(body.state, "off");
    assert.deepEqual(body.identity, { instance: "x-test", home: "~/.pivot-dev", defaultHome: false });
  } finally {
    await consoleServer.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("with no operator socket, GET /api/tickets answers 503 unavailable", OPTIONS, async () => {
  await withConsole(async ({ consoleServer }) => {
    const res = await fetch(apiUrl(consoleServer, `/api/tickets`));
    assert.equal(res.status, 503);
    const body = (await res.json()) as { error: string };
    assert.equal(body.error, "unavailable");
  }, false);
});

test("the static root serves HTML that loads the app script and the stylesheet", OPTIONS, async () => {
  await withConsole(async ({ consoleServer }) => {
    const res = await fetch(apiUrl(consoleServer, "/"));
    assert.equal(res.status, 200);
    assert.match(res.headers.get("content-type") ?? "", /text\/html/);
    const html = await res.text();
    assert.match(html, /src="\/app\.js"/);
    assert.match(html, /href="\/style\.css"/);
  });
});

test("every module the page imports is served, each with its content type, and nothing else is", OPTIONS, async () => {
  await withConsole(async ({ consoleServer }) => {
    for (const [name, type] of [
      ["style.css", /text\/css/],
      ["app.js", /text\/javascript/],
      ["markdown.js", /text\/javascript/],
      ["model.js", /text\/javascript/],
      ["tools.js", /text\/javascript/],
      ["transcript.js", /text\/javascript/],
    ] as const) {
      const res = await fetch(apiUrl(consoleServer, `/${name}`));
      assert.equal(res.status, 200, name);
      assert.match(res.headers.get("content-type") ?? "", type, name);
      assert.ok((await res.text()).length > 0, name);
    }
    for (const path of ["/server.ts", "/../package.json", "/static/app.js", "/hub.ts"]) {
      assert.equal((await fetch(apiUrl(consoleServer, path))).status, 404, path);
    }
  });
});

test("a follow stream ends when Pivot closes, so the browser can reopen it after a restart", OPTIONS, async () => {
  await withConsole(async ({ host, consoleServer }) => {
    const follow = await fetch(apiUrl(consoleServer, `/api/follow?conversation=main`));
    assert.equal(follow.status, 200);
    const reader = follow.body!.getReader();
    await host.close();
    const drained = (async () => {
      for (;;) if ((await reader.read()).done) return true;
    })();
    assert.equal(await withTimeout(drained, "the follow stream to end", 10_000), true);
  });
});
