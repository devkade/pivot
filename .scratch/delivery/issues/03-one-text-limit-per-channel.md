# One text limit per Channel, one split, no Discord-only code

Status: ready-for-agent
Type: task

**From:** Kade's points 4, 5 and 6 — "the 2000-character rejection must be solved", "splitting long messages is the right
approach", "this is not Discord-only, so whatever we build must be general".
**Where the code is (2026-11-17): half landed, on `main`.** Ticket `fd7b113d346be216` (`fix/answer-delivery`, merge
`b0c3477`) put `CHUNK_MAX_CHARS = 1900` and `splitText` inside `extensions/messenger/src/index.ts:102`, `:148`, with
`extensions/messenger/test/split-send.test.ts`. That is the right algorithm in the wrong, Discord-shaped place, and it is
what shipped: an answer too long for one message is now split instead of rejected. Nothing of the seam half exists on any
branch — `packages/extension-api/src/channel-api.ts` has no `textLimit` field, `packages/extension-api/src/text.ts` does
not exist, the fake does not split, and `channel-contract.ts` has no over-long case.

**What remains, then:** declare `{ max, unit }` on `ChannelAPI`, hoist `splitText` to `packages/extension-api/src/text.ts`,
make the messenger declare `{ max: 2000, unit: "code-points" }` and keep only its send loop, teach the fake the same split
with a rejection over the declared limit, add the contract case, and add the bounded `429`/`retry_after` handling in
`extensions/messenger/src/rest.ts`. The Discord-only version is live, so this is a generalisation, not a hole: one
Channel's limit works, and a second messenger would reinvent the split.

## Problem

Nothing on the Channel seam knows that a text can be too long:

- `packages/extension-api/src/channel-api.ts:14-30` (the `send` contract is `:17-20`) — `send(threadKey, text, messageId, attempt?)` promises exactly-once
  delivery and says nothing about size. A messenger that cannot carry the text has only two options, both bad: throw (the
  Receipt retries the same impossible text, see issue 02) or cut it (the person loses text and nobody is told).
- `extensions/messenger/src/rest.ts:94-104` posts the whole text in one request; Discord answers
  `400 Invalid Form Body` with `errors.content._errors[].message: "Must be 2000 or fewer in length."`.
- The only place the number exists today is the in-flight `CHUNK_MAX_CHARS = 1900` in `extensions/messenger/src/index.ts`.
  A Slack extension, a webhook-driven Telegram extension, or the fake would each have to reinvent the split, the chunk
  nonces and the resume-from-part-*n* lookup.
- A mature SDK has the same shape of hole: `vercel/chat` keeps a private constant per adapter and answers a too-long
  Discord text by **truncating** it (`vercel/chat`'s `packages/adapter-discord/src/index.ts:111`, `:1584-1590`, called
  at `:1319` — paths there are relative to that clone, see `spec.md`), while its Telegram and WhatsApp adapters each ship their own private splitter. Being general is not something
  a dependency gives us; it is a seam we have to declare.

## Decision (from Part A of `spec.md`)

**Declare the limit on `ChannelAPI`; keep one splitting implementation in shared code; let the Channel keep the send
loop.**

1. `packages/extension-api/src/channel-api.ts` gains a required declaration:

   ```ts
   // How much text this Channel carries in one message. The unit matters: Discord counts characters, Instagram counts
   // UTF-8 bytes, Telegram counts UTF-16 code units, so a number alone would be wrong for two of the three.
   readonly textLimit: { readonly max: number; readonly unit: "code-units" | "code-points" | "bytes" };
   ```

   Required, not optional: there is exactly one real Channel today and the fake, so making it required costs one line per
   implementation and stops the next messenger from silently inheriting "no limit". A new implementation that declares
   nothing fails to typecheck.
2. `packages/extension-api/src/text.ts` exports `splitText(text, limit)`: the algorithm the in-flight branch wrote — split
   on line boundaries, cut a single over-long line at the last space while it keeps most of the piece, hard-cut as a last
   resort, drop only edge newlines, return `[text]` when it already fits. Move its tests with it
   (`extensions/messenger/test/split-send.test.ts`).
3. `extensions/messenger` loses `CHUNK_MAX_CHARS`, declares `textLimit = { max: 2000, unit: "code-points" }`, and keeps
   the send loop it already has: `splitText(text, budget)` where `budget` is the declared max minus a safety margin (1900
   today) so a unit miscount never trips a `400`; piece 0 keeps `nonceFor(messageId)` and piece *i* uses
   `nonceFor(`${messageId}#${i}`)`; the in-doubt lookup matches its own messages to pieces by index.
4. The **fake** (`packages/extension-api/src/testing/fake-messenger.ts:291-314`) splits the same way and rejects a piece
   over its declared limit, so core and e2e tests can prove a long answer end to end without Discord.
5. `packages/extension-api/src/testing/channel-contract.ts` gains a case, so every future Channel must pass it: *a text
   three times the declared limit is posted as at most `ceil(len/max)` ordered pieces, each within the limit, the first
   one as the reply; a repeated `messageId` posts none of them twice.* Enforced for entries by
   `scripts/contract-coverage.test.ts:84`.
6. `extensions/messenger/src/rest.ts` gains 429 handling (`retry_after`, bounded) on `call`. One POST per message rarely
   met a rate limit; a 20-piece answer will, and without it a 429 on piece 3 throws and burns an attempt.

### Partial failure, and retrying a piece

- `send` answers `"sent"` only when **every** piece is confirmed. A throw after piece 0 leaves the Receipt `pending`; the
  next attempt re-posts only the pieces that are not confirmed.
- Inside Discord's 120 s nonce window, confirmation is the platform's own dedupe: re-posting piece *i* with the same nonce
  returns the existing message, not a duplicate (`DEFAULT_NONCE_WINDOW_MS`, `extensions/messenger/src/index.ts`).
- Past the window, confirmation is a read of the Thread: each of Pivot's own messages is matched to the earliest
  unaccounted piece by exact text, in order. A piece that cannot be established is never posted blind — the send throws
  and the Receipt retries (the existing `SendAttempt` rule, `channel-api.ts:1-5`).
- If the pieces never all land, issue 02's terminal path applies: `failed`, `lastError`, and
  `core/answer-not-delivered:<messageId>` on the health board. The person sees a partial answer with no note; deliberately
  no synthetic "continued below" line, because the Channel cannot post anything while it is broken.
- `gone` (the Thread was deleted) stops the loop at the first piece; nothing is retried.

## Acceptance

1. A 5,000-character answer through the fake: 3 posts in order, each within the budget, piece 0 as the reply, and
   concatenating the pieces reproduces the text apart from newlines dropped at piece edges. Asserted in core
   (`packages/core/test/`), so the rule is proven at the seam and not only in Discord's unit tests.
2. The same text through the real messenger on a fake transport (`extensions/messenger/test/fake-transport.ts`): 3 posts,
   nonces `nonceFor(id)`, `nonceFor(id#1)`, `nonceFor(id#2)`; a second `send` with the same `messageId` posts nothing;
   after a crash modelled by `restart()`, a send whose first attempt landed pieces 0-1 and threw on 2 posts **only** piece
   2 and answers `sent`.
3. A single unbroken 5,000-character line (a URL, a blob) splits by hard cut, not by dropping text: the concatenation is
   the original.
4. A text of exactly the declared max posts once, unchanged (`byte for byte`, no trim).
5. The channel contract case fails for an entry that declares a `textLimit` and posts the whole text anyway, and for one
   that splits into pieces over its declared limit (`packages/extension-api/test/fakes.test.ts` has both patterns already).
6. `rest.ts` survives a `429` with `retry_after` in the middle of a chunk loop: all pieces land, one `sent`, no extra
   attempt counted.
7. Discord still refuses nothing: a live `.agents/skills/verify-pivot` journey where Main's answer is over 2,000 characters
   (`features/new-ticket.md`, asking for a long list) shows all pieces in the Thread and one `pivot.outbox.send` with
   `result: sent`.

## Dependencies

- No file-level blocker. Land **after** issue 02, so a piece that never lands ends visibly instead of quietly.
- The in-flight branch's `splitText`/`chunkNonce`/`findOwnChunks` are the implementation to move, not to rewrite; if that
  branch lands first, this issue is "hoist, declare, retarget the fake and the contract".
- `packages/extension-api` is imported by extensions; the core is not. A helper the messenger calls must live in
  `extension-api`, not in `packages/core` (`check:deps`).

## Open questions

- Once the limit is declared, should the **console** show it (so a person editing `extensions.<id>` sees what the Channel
  carries)? Cheap, not required.
- Is `unit` worth three values, or two (`code-units` and `bytes`) until a platform actually counts code points? Keeping
  `code-points` costs nothing and Discord's own counting is the one we have not measured; if it turns out to be UTF-16
  units, the messenger's declared unit is a one-word change.
