import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { compile } from "@earendil-works/pi-schema";
import { threadKey, type ExtensionHandle } from "@pivot/extension-api";
import { createFakeHostServices } from "@pivot/extension-api/testing";
import { DEFAULT_WATCHDOG_CONFIG, pivotExtension, watchdogEventLogger, watchdogFromSettings, watchdogSettings, type Watchdog } from "../src/index.ts";
import { createDedupingReceive, createFakeReader, createManualClock } from "../src/testing.ts";
import { readOnlyContext } from "./helpers.ts";

const HOME = threadKey("fake-platform:home-thread");

function rigged() {
  const clock = createManualClock(Date.now());
  const services = createFakeHostServices({ entryId: "night-watch", clock, messengers: { chat: { homeThread: () => HOME } } });
  return { clock, services, reader: createFakeReader(), rx: createDedupingReceive() };
}

describe("watchdog extension definition", () => {
  it("is a watchdog definition: notify is required, the tunables are optional, unknown keys fail", () => {
    assert.equal(pivotExtension.kind, "watchdog");
    const validate = compile(watchdogSettings);
    assert.equal(validate.check({ notify: "chat" }), true);
    assert.equal(validate.check({ notify: "chat", tickMs: 1000, watchStages: ["open"] }), true);
    assert.equal(validate.check({}), false);
    assert.equal(validate.check({ notify: "chat", tickMs: 0 }), false);
    assert.equal(validate.check({ notify: "chat", instance: "x" }), false, "instance comes from the host, not the settings");
  });

  it("the notice goes to the notified messenger's homeThread and carries the host's entry id", async () => {
    const { clock, services, reader, rx } = rigged();
    reader.threads.add(HOME);
    reader.board = [{ key: "chat/connection", status: "down", updatedAt: clock.now() }];
    // The interval is far beyond any advance, so only the hand-driven tick runs.
    const wd = watchdogFromSettings({ notify: "chat", tickMs: 1_000_000_000 }, services)(reader) as Watchdog;
    const handle = (await wd.start(rx.receive, readOnlyContext())) as ExtensionHandle;
    clock.advance(DEFAULT_WATCHDOG_CONFIG.connectionDownMs);
    await wd.tick();
    assert.equal(rx.accepted.length, 1);
    assert.deepEqual(rx.accepted[0]?.threadKeys, [services.messenger("chat").homeThread()]);
    assert.equal(rx.accepted[0]?.source.entry, "night-watch");
    await handle.stop();
  });

  it("takes its timer interval from settings and the clock from the host", async () => {
    const { clock, services, reader, rx } = rigged();
    const wd = watchdogFromSettings({ notify: "chat", tickMs: 5000 }, services)(reader);
    const handle = (await wd.start(rx.receive, readOnlyContext())) as ExtensionHandle;
    assert.equal(clock.pending(), 1);
    await handle.stop();
    assert.equal(clock.pending(), 0);
  });

  it("fails to build when notify names an entry that is not a messenger", () => {
    const { services } = rigged();
    assert.throws(() => watchdogFromSettings({ notify: "missing" }, services), /missing/);
  });
});

describe("watchdog event logger", () => {
  function logger() {
    const lines: { level: "log" | "error"; line: string }[] = [];
    let now = Date.UTC(2026, 0, 1);
    const log = watchdogEventLogger(
      { log: (line) => void lines.push({ level: "log", line }), error: (line) => void lines.push({ level: "error", line }) },
      () => now,
    );
    return { lines, log, advance: (ms: number) => void (now += ms) };
  }

  it("logs a raised notice and an unknown thread as plain lines", () => {
    const { lines, log } = logger();
    log({ type: "raised", id: "a", result: "received" });
    log({ type: "skipped-unknown-thread", id: "b", threadKey: "k" });
    assert.deepEqual(lines.map((l) => l.level), ["log", "log"]);
    assert.match(lines[0]!.line, /^2026-01-01T00:00:00\.000Z pivot: watchdog raised a$/);
  });

  it("logs a read failure at most once per five minutes and only the error class", () => {
    const { lines, log, advance } = logger();
    const error = new RangeError("detail that must stay out of the log");
    log({ type: "read-failed", error });
    log({ type: "read-failed", error });
    assert.equal(lines.length, 1);
    assert.match(lines[0]!.line, /read failed \(RangeError\)$/);
    advance(300_000);
    log({ type: "read-failed", error });
    assert.equal(lines.length, 2);
  });
});
