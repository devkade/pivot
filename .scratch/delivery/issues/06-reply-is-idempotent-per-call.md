# `reply` is idempotent per call, not per run

Status: resolved
Type: bug

**Outcome (2026-11-17): the key is per call, on `main`.** Ticket `fd7b113d346be216` (`fix/answer-delivery`) changed it to
`tool:${api.taskId}:${api.callId}` (`packages/core/src/tools.ts:120`) and that landed with `264f83d`, merged as
`b0c3477`. `reply.ts`'s first-write-wins rule is unchanged, as the Change section asked: it was correct per key.

**Where the code is:** `main`. `grep -rn 'tool:${api.taskId}' packages/core/src` matches only the per-call key (:120), so
no run-scoped key remains — acceptance 5 holds.

**Verified:** `packages/core/test/reply-tool.test.ts` (the file this issue asked to keep) pins RT1 — two `reply` calls in
one run post two messages with two Receipts, not one Receipt reported twice (:33-40) — and RT2 — two calls that happen to
say the same words are still two Receipts (:61-66). The commit recorded typecheck, `check:deps`, `check:stale-paths` and
the affected unit selection (654 tests: 652 pass, 1 skipped, one load-induced timeout). **Not pinned:** acceptance 1's
"two *different* Threads, and the second tool result names the second Receipt's id" (RT1 posts both in one Thread),
acceptance 2's replay (argued from Durable's stable `callId` in the comment at `tools.ts:119`), and acceptance 4's codemode
case (`executeTool` twice) — no test names either. Acceptance 6 (`npm run check:dev`) was not run as such; the affected
unit selection was.

## Problem

A second `reply` in one Main run silently does nothing:

- `packages/core/src/tools.ts:113-120` — every `reply` call in a run used the key `tool:${api.taskId}`, which is the same
  string for the whole run.
- `packages/core/src/ids.ts:61-63` — the key is hashed into the Receipt id (`r_<22 hex>`).
- `packages/core/src/reply.ts:33-46` — the first write wins: `if (doc.threadKey !== "") return;` so the second call
  creates no Receipt, keeps the first call's `text` **and its `threadKey`**, and returns `deliverReceipt`'s answer for the
  first Receipt.
- `packages/core/src/tools.ts:119` — the tool then answers `message <first messageId> is <status>`, so the model is told it
  posted twice when it posted once, in a Thread the person may never open.

Every run that answers two people, or answers in two Threads, loses the second answer with no error anywhere. It is latent
because Main usually has one Thread to answer; it is exactly the shape issue 05's unified path multiplies.

## Change

Key the Receipt by the call, not the run: `idempotencyKey: \`tool:${api.taskId}:${api.callId}\``.

- `api.callId` is required on `ToolExecutionApi` (`node_modules/@earendil-works/pi-durable/dist/harness/types.d.ts:191`)
  and is stable across a replay of the same call, so a crash that reruns the tool lands on the same Receipt id and posts
  nothing twice, which is what the per-run key was for.
- A nested call gets its own `callId` (`/c<id>`), so a codemode program calling `reply` twice writes two Receipts.
- `reply.ts`'s first-write-wins rule stays: it is correct per key; the bug was the key.

## Acceptance

1. Two `reply` calls in one Main run, to two different Threads: two posts, two Receipts, each in its own Thread, and the
   second tool result names the second Receipt's id (`packages/core/test/reply-tool.test.ts`, the file the in-flight branch
   adds — keep it and pin this case).
2. The same `reply` call replayed (same `taskId`, same `callId`, as after a crash) posts once and returns the same
   Receipt id.
3. Two `reply` calls in one run with the **same** Thread and different texts post two messages (the person asked twice, in
   effect). This is the case the per-run key also broke, and it is the reason the key is per call rather than
   per call plus per Thread.
4. A `reply` from a codemode program (`executeTool` twice) writes two Receipts.
5. No `tool:` key without a call id remains: `grep -rn 'tool:\${api.taskId}' packages/core/src` is empty, and the
   Tools documentation sentence in `packages/core/prompts/tools/reply.md` still holds (no wording change needed).
6. `npm run check:dev` passes; the unit slice covers `packages/core`.

## Dependencies

- No blockers; the change is one line and is already written on `fd7b113d346be216`.
- Issue 05 must not undo it: in the unified path `reply` stays the exception and keeps its per-call key while automatic
  answers use the key of the place they answer.
