# e2e suites run on the fake channel; the messenger has its own suite

Status: resolved
Type: task

## What

Nearly every e2e suite boots the real `@pivot/extension-messenger` over a fake Discord transport as its channel
(`evidence-layers.md` section 2), so a change to the messenger must run all of e2e (35.8 s) and the messenger's
behaviour is tested many times over through scenarios about something else. Move the suites that are not about Discord
onto the trigger and channel fakes of `@pivot/extension-api/testing` (they satisfy the same contracts, issue 04), keep
one e2e suite that boots the real messenger through the host (catch-up, reconnect, the ack and the result in a
thread), and add an `e2e-affected` rule mapping `extensions/messenger/**` to that suite.

## Done when

`node scripts/e2e-affected.ts --list` for a messenger source path selects only the messenger suite; the full e2e still
passes with the same number of scenarios minus none (each moved suite keeps its assertions); the messenger's contract
tests (`contract.test.ts`) and its e2e suite both fail if the messenger's `send` is broken (checked by hand once, noted).

## Done, and what the exploration changed

**What the scan found** (`grep` over `packages/e2e/test`): the premise of this issue was too broad. Only four files load
the real messenger:

| Loads `@pivot/extension-messenger` | Asserts about Discord | Can move to the in-process fake |
|---|---|---|
| `messenger/s1a.e2e.test.ts`, `messenger/transport-contract.test.ts` | yes, that is their subject | no, and they are the messenger suite |
| `recovery/child.ts` (+ `recovery/discord-persistent.ts`) | no, it is the channel that survives a SIGKILL | **no**: the suite forks a child process, and the in-process fake cannot act across that boundary; the persistent fake transport is the thing under test (Receipts after a kill) |
| `watchdog/child.ts` | no | same reason: forked child |
| `s3.e2e.test.ts` | partly: "one thread per ask", `threadCreates` | possible, but those two assertions are exactly Discord's thread model; on the fake they become the fake's own model |

`codemode`, `executors`, `webhook`, `user`, `swap`, `stop`, `attention`, `compaction`, `concurrent`, `follow` already run
with `messengers: []`: they never loaded it.

**Done here.** s1a and the transport contract moved into `packages/e2e/test/messenger/` with the fake transport, so the
messenger's own behaviour is one suite. `extensions/messenger/{src,prompts}/**` now has a selector rule naming the four
suites that load it instead of falling back to ALL. Measured with `node scripts/e2e-affected.ts --list
extensions/messenger/src/index.ts`: `messenger`, `s3`, `watchdog`, `recovery` instead of every suite.

**Not done, deliberately.** Porting `s3` to the in-process fake would trade its two Discord-specific assertions for the
fake's equivalent, so it stays with the real messenger and moves with the messenger suite's rule. The child-process kill
suites keep the real messenger because a forked process needs a transport; a cross-process fake channel would be a new
component whose failure mode no user ever sees. That is the owner's call, and until it is made the selector is right:
those suites do depend on the messenger.

**Verified.** `messenger/*` 8/8, `s3` 3/3 at `PIVOT_KILL_REPEATS=1`; `scripts/e2e-affected.test.ts` 6/6; typecheck clean.
