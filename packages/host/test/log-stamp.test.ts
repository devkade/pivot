// A log line's time is the machine's wall clock with its offset. The zone is the process's, so each case runs a child
// with its own TZ: a test cannot change the zone of the process it runs in.

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const MODULE = fileURLToPath(new URL("../src/log-stamp.ts", import.meta.url));
const T = Date.UTC(2026, 10, 19, 13, 33, 48, 450);

function stampIn(tz: string, ms: number): string {
  const script = `import { logStamp } from ${JSON.stringify(MODULE)}; process.stdout.write(logStamp(new Date(${ms})));`;
  return execFileSync(process.execPath, ["--input-type=module", "-e", script], { env: { ...process.env, TZ: tz }, encoding: "utf8" });
}

test("a log stamp is the machine's wall clock with its offset, and parses back to the same instant", () => {
  assert.equal(stampIn("Asia/Seoul", T), "2026-11-19T22:33:48.450+09:00");
  assert.equal(stampIn("America/New_York", T), "2026-11-19T08:33:48.450-05:00");
  assert.equal(stampIn("Asia/Kolkata", T), "2026-11-19T19:03:48.450+05:30", "a half-hour offset keeps its minutes");
  assert.equal(stampIn("UTC", T), "2026-11-19T13:33:48.450+00:00");
  assert.equal(Date.parse(stampIn("Asia/Seoul", T)), T);
});

test("a stamp near midnight moves the date with the clock", () => {
  assert.equal(stampIn("Asia/Seoul", Date.UTC(2026, 10, 19, 15, 30, 0, 7)), "2026-11-20T00:30:00.007+09:00");
});
