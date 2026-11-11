import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { request } from "node:http";
import { test } from "node:test";
import { MemoryStorage } from "@earendil-works/pi-durable/storage/memory";
import { startPivotHost, type PivotHost } from "@pivot/host";
import { call, fauxModels, parseTrigger, say, scripted, withTimeout } from "../../host/test/kit.ts";
import { startConsoleServer, type ConsoleServer } from "../src/server.ts";

const OPTIONS = { timeout: 30_000 };

interface Ctx {
  readonly host: PivotHost;
  readonly consoleServer: ConsoleServer;
  readonly origin: string;
}

interface WithConsoleOptions {
  readonly startHost?: boolean;
  // Overrides the default echoing Main, for a test that needs Main to create a Ticket or a richer model catalogue.
  readonly models?: ReturnType<typeof fauxModels>;
}

async function withConsole(body: (ctx: Ctx) => Promise<void>, options: WithConsoleOptions = {}): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), "pivot-console-"));
  const socketPath = join(dir, "operator.sock");
  const models = options.models ?? fauxModels(scripted((last) => say(`echo: ${last.text}`)));
  const host = (options.startHost ?? true)
    ? await startPivotHost({
        ...models,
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

// Polls `/api/tickets` until Main's create_ticket tool call lands, instead of wiring telemetry or a probe hook just
// for this test's own setup.
async function waitForTicket(consoleServer: ConsoleServer): Promise<string> {
  return withTimeout(
    (async () => {
      for (;;) {
        const page = (await (await fetch(apiUrl(consoleServer, "/api/tickets"))).json()) as { items: { ticketId: string }[] };
        if (page.items.length > 0) return page.items[0]!.ticketId;
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
    })(),
    "a Ticket to appear",
  );
}

// A Ticket exists before its Executor conversation does (the period's start phase creates it), and a follow of a
// conversation that does not exist yet answers 503. The browser retries the same way; a test must too, or a slow start
// phase reads as "the follow stream ended".
async function openFollow(consoleServer: ConsoleServer, conversation: string): Promise<Response> {
  return withTimeout(
    (async () => {
      for (;;) {
        const res = await fetch(apiUrl(consoleServer, `/api/follow?conversation=${conversation}`));
        if (res.status === 200) return res;
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
    })(),
    "the Ticket's Executor conversation to exist",
  );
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
  readonly #what: string;
  #buffer = "";

  constructor(res: Response) {
    this.#reader = res.body!.getReader();
    this.#what = `${res.status} ${res.headers.get("content-type") ?? "no content type"}`;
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
          // The server answers a follow of a conversation that does not exist yet with 503 JSON, and a closed one with a
          // final empty frame; naming the response tells the two apart the next time this flakes.
          if (done) throw new Error(`the follow stream ended (${this.#what}, ${this.#buffer.length} bytes buffered)`);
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

test("POST /api/deliver reaches the Ticket's Executor with no [re: ticket] prefix, and is refused on a foreign Origin", OPTIONS, async () => {
  const main = scripted((last) => {
    if (last.role === "toolResult") return say("started");
    const trigger = parseTrigger(last.text);
    if (trigger && last.text.includes("please write hello.txt")) return call("create_ticket", { triggerRef: trigger.ref, brief: "write hello.txt" });
    return say("ok");
  });
  await withConsole(
    async ({ consoleServer, origin }) => {
      await fetch(apiUrl(consoleServer, "/api/say"), {
        method: "POST",
        headers: { "content-type": "application/json", origin },
        body: JSON.stringify({ text: "please write hello.txt", clientMessageId: "c1" }),
      });
      const ticketId = await waitForTicket(consoleServer);

      const foreign = await fetch(apiUrl(consoleServer, "/api/deliver"), {
        method: "POST",
        headers: { "content-type": "application/json", origin: "http://evil.example" },
        body: JSON.stringify({ ticketId, text: "should not land", clientMessageId: "d0" }),
      });
      assert.equal(foreign.status, 403);

      const follow = await openFollow(consoleServer, ticketId);
      assert.equal(follow.status, 200);
      const reader = new FollowReader(follow);
      const delivered = await fetch(apiUrl(consoleServer, "/api/deliver"), {
        method: "POST",
        headers: { "content-type": "application/json", origin },
        body: JSON.stringify({ ticketId, text: "status please", clientMessageId: "d1" }),
      });
      assert.equal(delivered.status, 200);
      const body = (await delivered.json()) as { ticketId: string; status: string };
      assert.equal(body.ticketId, ticketId);
      assert.ok(typeof body.status === "string" && body.status.length > 0);
      try {
        const entry = await reader.until((e) => e.kind === "trigger" && e.text.includes("status please"));
        assert.ok(!entry.text.includes("[re: ticket"), "no [re: ticket] prefix: that belongs to the /api/say path, not /api/deliver");
      } finally {
        await reader.close();
      }
    },
    { models: fauxModels(main) },
  );
});

test("GET /api/agents carries the conversation's settings alongside the catalogue a picker reads", OPTIONS, async () => {
  await withConsole(
    async ({ consoleServer }) => {
      const res = await fetch(apiUrl(consoleServer, "/api/agents?conversation=main"));
      assert.equal(res.status, 200);
      const body = (await res.json()) as { settings: unknown; catalogue: { items: { provider: string; model: string }[] } };
      assert.deepEqual(body.settings, { model: { provider: "faux-main", model: "main-1" }, thinkingLevel: "medium" });
      const names = body.catalogue.items.map((item) => `${item.provider}/${item.model}`);
      assert.ok(names.includes("faux-main/main-1") && names.includes("faux-exec/exec-1"), "every credentialed model is offered, for the Main and the Ticket pickers alike");
    },
    { models: fauxModels(scripted((last) => say(`echo: ${last.text}`)), undefined, { reasoning: true }) },
  );
});

test("POST /api/agent forwards the model and thinking level to agent.configure", OPTIONS, async () => {
  await withConsole(
    async ({ consoleServer, origin }) => {
      const res = await fetch(apiUrl(consoleServer, "/api/agent"), {
        method: "POST",
        headers: { "content-type": "application/json", origin },
        body: JSON.stringify({ conversation: "main", model: { provider: "faux-exec", model: "exec-1" }, thinkingLevel: "low" }),
      });
      assert.equal(res.status, 200);
      const body = await res.json();
      assert.deepEqual(body, { model: { provider: "faux-exec", model: "exec-1" }, thinkingLevel: "low" });
      const after = (await (await fetch(apiUrl(consoleServer, "/api/agents?conversation=main"))).json()) as { settings: unknown };
      assert.deepEqual(after.settings, body, "the toolbar reads back what the host actually set");
    },
    { models: fauxModels(scripted((last) => say(`echo: ${last.text}`)), undefined, { reasoning: true }) },
  );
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
  }, { startHost: false });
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
