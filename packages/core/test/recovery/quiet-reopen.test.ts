import { test } from "node:test";
import type { FailpointName } from "../../src/index.ts";
import { assertQuietReopen, assertRecovered, crashAndReopen, TEST_OPTIONS, type Recovered } from "../recovery-kit.ts";

// Points that really crash the S1a story (see crashAndReopen's own point list for the rest), one per lifecycle stage.
// settle.before-seal is left out: whether that one is quiet is the next phase's open question (review finding 1).
const POINTS: readonly (readonly [FailpointName, number])[] = [
  ["receive.after-commit", 1],
  ["create.after-commit", 1],
  ["ticket.after-start-commit", 1],
  ["report.after-commit", 1],
  ["outbox.after-send", 2],
  ["reply.after-receipt-commit", 1],
];

const countersOf = (recovered: Recovered) => () => ({
  mainCalls: recovered.main.calls.length,
  execCalls: recovered.exec.calls.length,
  starts: recovered.conversations.length,
});

for (const [point, hit] of POINTS) {
  test(`crash at ${point}#${hit}: one more open after Recovery settled changes nothing`, TEST_OPTIONS, async () => {
    const recovered = await crashAndReopen(point, hit);
    await assertRecovered(recovered);
    const again = await assertQuietReopen(recovered, countersOf(recovered));
    await again.pivot.stop();
  });
}
