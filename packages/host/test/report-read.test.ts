import assert from "node:assert/strict";
import { test } from "node:test";
import type { Models } from "@earendil-works/pi-ai";
import type { ConsoleCore } from "@pivot/core";
import { startHostServer } from "../src/server/index.ts";
import { loopback, send } from "./kit.ts";

test("only an admitted person can read a Report by Ticket and positive sequence", async (t) => {
  const calls: unknown[] = [];
  const report = { ticketId: "T1", seq: 1, state: "progress", text: "update", receivedAt: 12 };
  const core = {
    async lookupReport(query: { ticketId: string; seq: number }) {
      calls.push(query);
      if (query.ticketId !== "T1") return { result: "missing" };
      if (query.seq === 2) return { result: "queued" };
      if (query.seq === 3) return { result: "unplaced" };
      return { result: "found", id: "r", at: 12, report, text: "private relay" };
    },
  } as unknown as ConsoleCore;
  const server = await startHostServer({
    core: () => core,
    models: () => ({} as Models),
    identity: { instance: "test", home: "~", defaultHome: true },
    door: { kind: "loopback", port: 0 },
  });
  t.after(() => server.close());
  const get = (seq: string, id = "T1") => send(server.port, `/api/tickets/${id}/reports/${seq}`, { headers: loopback(server) });
  assert.equal((await send(server.port, "/api/tickets/T1/reports/1", { headers: { host: "rebind.example" } })).status, 403);
  for (const seq of ["0", "-1", "1.5", "1e2", "9007199254740992"]) assert.equal((await get(seq)).status, 400);
  for (const id of ["%20", "%zz", "x".repeat(1024)]) assert.equal((await get("1", id)).status, 400);
  assert.deepEqual(calls, []);
  const found = await get("1", "%541");
  assert.equal(found.status, 200);
  assert.deepEqual(found.json(), { id: "r", at: 12, kind: "report", report });
  assert.deepEqual(calls, [{ ticketId: "T1", seq: 1 }]);
  const queued = await get("2");
  assert.equal(queued.status, 202);
  assert.deepEqual(queued.json(), { result: "queued", retryAfterMs: 500 });
  assert.equal((await get("3")).status, 410);
  assert.equal((await get("1", "T2")).status, 404);
});
