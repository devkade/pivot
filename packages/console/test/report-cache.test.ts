// Drive the cache through its public readers and leases, including readers that ignore abort.
import assert from "node:assert/strict";
import { test } from "node:test";
import { setTimeout as nextTurn } from "node:timers/promises";
import { createReportCache } from "../src/state/report-cache.ts";
import type { ReadReportFile } from "../src/state/report-files.ts";
import type { Entry, ReportEntry, TicketFile } from "../src/state/types.ts";

function report(ticketId: string, seq: number, text = "done"): ReportEntry {
  return { id: `${ticketId}-${seq}`, kind: "report", at: 1, report: { state: "ready", ticketId, seq, text, receivedAt: 1 } };
}

function file(path: string, text = "hello", revision?: string): TicketFile {
  return { path, kind: "html", mime: "text/html", text, revision };
}

const readers = {
  async report(id: string, seq: number) { return report(id, seq); },
  async file(_id: string, path: string) { return file(path); },
};

test("only addressable Main Reports seed the current document without a lookup", async () => {
  const cache = createReportCache({ ...readers, report: async () => assert.fail("unexpected lookup") });
  const live = report("A", 1);
  cache.receive({ ...live, kind: "user" });
  cache.receive({ ...live, report: { ...live.report, seq: undefined } });
  cache.receive(report("A", 0));
  assert.equal(cache.peek("A", 0), undefined);
  assert.equal(cache.peek("A", 1), undefined);
  cache.receive(live);
  assert.equal(cache.peek("A", 1), live);
  assert.equal(cache.peek("B", 1), undefined);
  assert.equal(createReportCache(readers).peek("A", 1), undefined);
  const lease = cache.acquire("A", 1);
  assert.equal(await lease.promise, live);
  lease.release();
});

test("SSE settles both readers and beats a late lookup for the same Ticket and seq", async () => {
  const pending = Promise.withResolvers<Entry>();
  const signals: AbortSignal[] = [];
  const cache = createReportCache({ ...readers, report: (_, __, signal) => { signals.push(signal); return pending.promise; } });
  const first = cache.acquire("A", 1);
  const second = cache.acquire("A", 1);
  assert.equal(signals.length, 1);
  const live = report("A", 1, "live");
  cache.receive(live);
  assert.equal(signals[0]?.aborted, true);
  assert.deepEqual(await Promise.all([first.promise, second.promise]), [live, live]);
  first.release();
  second.release();
  pending.resolve(report("A", 1, "old"));
  await nextTurn();
  assert.equal(cache.peek("A", 1), live);
});

test("file reads share one activation and preserve raw tuple keys separately from Reports", async () => {
  const calls: string[][] = [];
  const cache = createReportCache({ ...readers, async file(id, path) { calls.push([id, path]); return file(path); } });
  cache.receive(report("A", 1));
  const access = cache.beginFileAccess();
  const keys = [["A", "1"], ["A", "./1"], ["A:B", "1"], ["A", "B:1"]] as const;
  const leases = [...keys, keys[0]].map(([id, path]) => access.acquire(id, path));
  await Promise.all(leases.map((lease) => lease.promise));
  for (const lease of leases) lease.release();
  const again = access.acquire("A", "1");
  assert.equal(await again.promise, access.peek("A", "1"));
  again.release();
  assert.deepEqual(calls, keys);
  assert.equal(cache.peek("A", 1)?.report.text, "done");
});

test("a new activation hides prior bytes until authorized, even on unchanged revisions", async () => {
  const original = file("p", "one", "v1");
  const revisions: (string | undefined)[] = [];
  const cache = createReportCache({ ...readers, async file(_, __, ___, revision) {
    revisions.push(revision);
    return revision ? { unchanged: true, revision } : original;
  } });
  const first = cache.beginFileAccess();
  const lease = first.acquire("A", "p");
  await lease.promise;
  lease.release();
  const second = cache.beginFileAccess();
  const check = second.acquire("A", "p");
  assert.equal(second.peek("A", "p"), undefined);
  assert.equal(await check.promise, original);
  assert.equal(first.peek("A", "p"), undefined);
  assert.throws(() => first.acquire("A", "p"), { name: "AbortError" });
  assert.deepEqual(revisions, [undefined, "v1"]);
  check.release();
});

test("late file completion cannot overwrite a new activation", async () => {
  const old = Promise.withResolvers<TicketFile>();
  let calls = 0;
  const cache = createReportCache({ ...readers, async file() { return ++calls === 1 ? old.promise : file("p", "new"); } });
  const stale = cache.beginFileAccess().acquire("A", "p");
  const fresh = cache.beginFileAccess();
  const lease = fresh.acquire("A", "p");
  await assert.rejects(stale.promise, { name: "AbortError" });
  await lease.promise;
  old.resolve(file("p", "old"));
  await nextTurn();
  stale.release();
  assert.equal(fresh.peek("A", "p")?.text, "new");
  lease.release();
});

test("only the last release cancels after a turn and a remount can reclaim the request", async () => {
  const signals: AbortSignal[] = [];
  const cache = createReportCache({ ...readers, file(_, path, signal) {
    signals.push(signal);
    return signals.length === 1 ? new Promise<TicketFile>(() => {}) : Promise.resolve(file(path));
  } });
  const access = cache.beginFileAccess();
  const a = access.acquire("A", "p");
  const b = access.acquire("A", "p");
  a.release();
  a.release();
  await nextTurn();
  assert.equal(signals[0]?.aborted, false);
  b.release();
  const c = access.acquire("A", "p");
  await nextTurn();
  assert.equal(signals.length, 1);
  assert.equal(signals[0]?.aborted, false);
  c.release();
  await assert.rejects(c.promise, { name: "AbortError" });
  assert.equal(signals[0]?.aborted, true);
  const retry = access.acquire("A", "p");
  await retry.promise;
  assert.equal(signals.length, 2);
  retry.release();
});

test("LRU keeps recently opened and pinned Reports, then enforces the byte limit on release", async () => {
  const cache = createReportCache(readers, { reports: { count: 2, bytes: 1000 } });
  cache.receive(report("A", 1));
  cache.receive(report("A", 2));
  cache.acquire("A", 1).release();
  cache.receive(report("A", 3));
  assert.equal(cache.peek("A", 2), undefined);
  const pinned = cache.acquire("A", 1);
  cache.receive(report("A", 4));
  assert.equal(cache.peek("A", 3), undefined);
  assert.ok(cache.peek("A", 1));
  pinned.release();
  const large = createReportCache(readers, { reports: { count: 2, bytes: 1 } });
  const lease = large.acquire("A", 1);
  assert.equal(await lease.promise, large.peek("A", 1));
  lease.release();
  assert.equal(large.peek("A", 1), undefined);
});

test("a response during the cancellation grace turn cannot leave an oversized file pinned", async () => {
  const cache = createReportCache(readers, { files: { count: 1, bytes: 1 } });
  const access = cache.beginFileAccess();
  const lease = access.acquire("A", "p");
  lease.release();
  await lease.promise;
  await nextTurn();
  assert.equal(access.peek("A", "p"), undefined);
});

test("an evicted revision gets exactly one unconditional retry", async () => {
  const pending = Promise.withResolvers<{ unchanged: true; revision: string }>();
  const calls: (string | undefined)[] = [];
  const read: ReadReportFile = async (_, path, __, revision) => {
    calls.push(revision);
    return revision ? pending.promise : file(path, "bytes", "v1");
  };
  const cache = createReportCache({ ...readers, file: read }, { files: { count: 1, bytes: 1000 } });
  const seed = cache.beginFileAccess().acquire("A", "p");
  await seed.promise;
  seed.release();
  const access = cache.beginFileAccess();
  const check = access.acquire("A", "p");
  const other = access.acquire("A", "q");
  await other.promise;
  pending.resolve({ unchanged: true, revision: "v1" });
  await check.promise;
  assert.deepEqual(calls, [undefined, "v1", undefined, undefined]);
  other.release();
  assert.equal(access.peek("A", "q"), undefined);
  assert.ok(access.peek("A", "p"));
  check.release();
});

test("identity mismatches and missing files do not poison retries", async () => {
  let attempts = 0;
  const cache = createReportCache({
    async report() { return report("B", 1); },
    async file() {
      if (++attempts === 1) throw Object.assign(new Error("missing"), { status: 404 });
      return file(attempts === 2 ? "wrong" : "p");
    },
  });
  await assert.rejects(cache.acquire("A", 1).promise, /Unexpected Report/);
  const access = cache.beginFileAccess();
  await assert.rejects(access.acquire("A", "p").promise, /missing/);
  await assert.rejects(access.acquire("A", "p").promise, /Unexpected file/);
  assert.equal(access.peek("A", "p"), undefined);
  const retry = access.acquire("A", "p");
  await retry.promise;
  retry.release();
});

test("403 retires both stores and ignores old SSE and in-flight responses", async () => {
  const pending = Promise.withResolvers<Entry>();
  const cache = createReportCache({ report: () => pending.promise, async file(_, path) {
    if (path === "denied") throw Object.assign(new Error("denied"), { status: 403 });
    return file(path);
  } });
  cache.receive(report("A", 1));
  const lookup = cache.acquire("A", 2);
  const access = cache.beginFileAccess();
  const lease = access.acquire("A", "p");
  await lease.promise;
  await assert.rejects(access.acquire("A", "denied").promise, /denied/);
  await assert.rejects(lookup.promise, { name: "AbortError" });
  cache.receive(report("A", 1));
  pending.resolve(report("A", 2));
  await nextTurn();
  assert.equal(cache.peek("A", 1), undefined);
  assert.equal(cache.peek("A", 2), undefined);
  assert.equal(access.peek("A", "p"), undefined);
  assert.throws(() => cache.acquire("A", 1), { name: "AbortError" });
  lease.release();
});
