// Regression for #46: follow requests that arrive while a watch is still opening stay within server.maxStreams.
import assert from "node:assert/strict";
import { channel } from "node:diagnostics_channel";
import { get } from "node:http";
import type { Socket } from "node:net";
import { test } from "node:test";
import type { Models } from "@earendil-works/pi-ai";
import type { ConsoleCore } from "@pivot/core";
import { startHostServer, type HostServer } from "../src/server/index.ts";
import { loopback, send } from "./kit.ts";

// A core whose first watch stays open until the test lets it go, so the next follow arrives while it is still opening.
// A second watch lets every watch go at once: before the fix the second follow reached the core, and the test must
// fail on its status rather than hang.
function gatedCore(): { readonly core: ConsoleCore; readonly firstOpening: Promise<void>; release(): void } {
  const gate = Promise.withResolvers<void>();
  const firstOpening = Promise.withResolvers<void>();
  let watches = 0;
  // Only watchEntries is reached by a follow; the cast is the test's narrow core.
  const core = {
    watchEntries: async () => {
      watches += 1;
      if (watches === 1) firstOpening.resolve();
      else gate.resolve();
      await gate.promise;
      return { stop: async () => undefined, closed: new Promise<void>(() => undefined) };
    },
  } as unknown as ConsoleCore;
  return { core, firstOpening: firstOpening.promise, release: () => gate.resolve() };
}

const models = (): Models => ({ getAvailable: async () => [], getModel: () => undefined }) as unknown as Models;

async function withServer(core: ConsoleCore, body: (server: HostServer) => Promise<void>): Promise<void> {
  const server = await startHostServer({ core: () => core, models, identity: { instance: "test", home: "~", defaultHome: true }, door: { kind: "loopback", port: 0 }, maxStreams: 1 });
  try {
    await body(server);
  } finally {
    await server.close();
  }
}

const follow = (server: HostServer) => send(server.port, "/api/follow?conversation=main", { headers: loopback(server), stream: true });

test("a follow that arrives while another stream is still opening counts it against maxStreams (#46)", async () => {
  const gated = gatedCore();
  await withServer(gated.core, async (server) => {
    const first = follow(server);
    await gated.firstOpening;
    const second = await follow(server);
    gated.release();
    const opened = await first;
    second.close?.();
    opened.close?.();
    assert.equal(second.status, 429, "the first stream holds the only slot while its watch opens");
    assert.equal(opened.status, 200);
  });
});

test("a follow whose watch fails to open gives its slot back (#46)", async () => {
  let watches = 0;
  // Only watchEntries is reached by a follow; the cast is the test's narrow core.
  const core = {
    watchEntries: async () => {
      watches += 1;
      if (watches === 1) throw new Error("the watch did not open");
      return { stop: async () => undefined, closed: new Promise<void>(() => undefined) };
    },
  } as unknown as ConsoleCore;
  await withServer(core, async (server) => {
    const failed = await follow(server);
    failed.close?.();
    assert.equal(failed.status, 500);
    const next = await follow(server);
    next.close?.();
    assert.equal(next.status, 200, "the failed open left the slot free");
  });
});

test("a follow disconnected while its watch is opening stops the watch when it settles (#102)", { timeout: 5000 }, async (t) => {
  const opening = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const closed = Promise.withResolvers<void>();
  let stops = 0;
  const core = {
    watchEntries: async () => {
      opening.resolve();
      await release.promise;
      return {
        stop: async () => {
          stops += 1;
          closed.resolve();
        },
        closed: closed.promise,
      };
    },
  } as unknown as ConsoleCore;
  await withServer(core, async (server) => {
    const disconnected = Promise.withResolvers<void>();
    const requests = channel("http.server.request.start");
    const observe = (event: unknown): void => {
      const { socket } = event as { socket: Socket };
      if (socket.localPort === server.port) socket.once("close", () => disconnected.resolve());
    };
    requests.subscribe(observe);
    const client = get({ host: "127.0.0.1", port: server.port, path: "/api/follow?conversation=main", headers: loopback(server) });
    client.on("error", () => undefined);
    try {
      await opening.promise;
      client.destroy();
      await disconnected.promise;
      release.resolve();
      await t.waitFor(() => assert.equal(stops, 1));
      const next = await follow(server);
      next.close?.();
      assert.equal(next.status, 200, "the disconnected watch left the slot free");
    } finally {
      requests.unsubscribe(observe);
      client.destroy();
      release.resolve();
      closed.resolve();
    }
  });
});
