# One text limit per Channel, one split, no Discord-only code

Status: resolved
Type: task

**From:** Kade's points 4, 5 and 6 — "the 2000-character rejection must be solved", "splitting long messages is the right
approach", "this is not Discord-only, so whatever we build must be general".

**Outcome (2026-11-17): resolved.** The seam half is written on branch `feat/text-limit-seam`, commit `945074f` (not
merged, not pushed). The Discord-only version that shipped on `main` (`b0c3477`) is unchanged in behaviour for the same
text; what changed is where the number and the split live, and the unit is now measured rather than guessed:

- `packages/extension-api/src/channel-api.ts` declares a required `textLimit: TextLimit` (`{ max, unit }`,
  `unit: "code-units" | "code-points" | "bytes"`); `packages/extension-api/src/text.ts` holds `TextLimit`, `textLength`
  and `splitText`, moved from the messenger, now unit-aware and grapheme-safe (`Intl.Segmenter`: no surrogate pair,
  combining sequence, ZWJ emoji or conjoining-jamo syllable is cut in half).
- `extensions/messenger/src/index.ts` declares `DISCORD_TEXT_LIMIT = { max: 2000, unit: "code-points" }` and cuts to the
  private `DISCORD_CHUNK_LIMIT` of 1900 code points. It keeps its send loop, its chunk nonces and its in-doubt lookup.
- `packages/extension-api/src/testing/fake-messenger.ts` declares `FAKE_TEXT_LIMIT`, splits the same way, refuses a piece
  over its limit, and gains `failPost(n)` for a platform post that fails mid-text. `surface-driver.ts` carries the same
  method for every adapter.
- `packages/extension-api/src/testing/channel-contract.ts` gains the over-long case: three times the declared limit in
  ordered pieces within it that join back to the text, a repeated `messageId` posting nothing, and a failure on piece 2
  throwing instead of answering `"sent"`. `packages/extension-api/test/fakes.test.ts` runs the whole channel contract a
  third time with a 40-unit limit, so a small Channel is proven, not only Discord's 2000.
- Tests: `packages/extension-api/test/text.test.ts` (units, line splits, word/hard cuts, unit-aware piece sizes,
  grapheme boundaries) and `extensions/messenger/test/split-send.test.ts` (the messenger's pieces, nonces, partial retry).

**Kade's decisions, recorded here:**
1. **No `429`/`retry_after` path in `extensions/messenger/src/rest.ts`.** A 429 in the middle of a chunk loop throws, the
   Receipt stays `pending`, and the existing outbox retry posts the missing pieces (nonce-deduped inside Discord's
   window, matched per piece past it). Decision item 6 below is therefore dropped, not forgotten. What is untested today
   is the rate at which a 20-piece answer meets Discord's per-channel bucket; a retry that meets a 429 again simply
   spends another attempt.
2. **Discord counts Unicode code points**, measured below, so `unit: "code-points"` is a measurement, not a guess.
3. **The 1900 budget stays.** It is 100 code points under the platform limit and is safe for all four string kinds that
   were probed.

**Not run:** the `verify-pivot` journey of item 7 below (a live answer over 2,000 characters in a Thread), because this
Ticket forbids restarting the dev host. The long-answer path is proven against the messenger's fake transport and through
the channel contract; no live Thread has carried a split answer yet.

## Measured: what Discord's 2000 counts (2026-11-17)

**How.** The dev bot (`pivot-dev`) opened a private thread (type 11) in the `pivot-verify` channel of its own guild over
the REST API, posted each candidate text, deleted it immediately, and deleted the thread at the end (and the "thread created" system
message it leaves in the channel). Checked afterwards: the thread answers `404` and the channel lists no probe message.
Nothing was posted in a channel or thread a person reads. For each string kind the repeat count was binary-searched to the exact boundary, and
the stored `content` was compared with what was sent (identical: no normalization changes the count). A rejected message
answers `400 Invalid Form Body`, code `50035`, `BASE_TYPE_MAX_LENGTH`, "Must be 2000 or fewer in length."

| one repeat | code points | UTF-16 units | bytes | graphemes | max repeats accepted | at the boundary | refused |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `a` | 1 | 1 | 1 | 1 | 2000 | 2000 cp | 2001 cp |
| `😀` U+1F600 | 1 | 2 | 4 | 1 | 2000 | 2000 cp = **4000 units** | 2001 cp |
| `e` + U+0301 | 2 | 2 | 3 | 1 | 1000 | 2000 cp | 2002 cp |
| `👨‍👩‍👧` U+1F468 ZWJ U+1F469 ZWJ U+1F467 | 5 | 8 | 18 | 1 | 400 | 2000 cp = 3200 units | 2005 cp |
| `각` U+1100 U+1161 U+11A8 | 3 | 3 | 9 | 1 | 666 | 1998 cp | 667 repeats = **2001 cp** |

**The unit is Unicode code points.**
- UTF-16 code units are excluded: 2000 emoji were accepted, which is 4000 UTF-16 units.
- Bytes are excluded: those 2000 emoji are 8000 bytes.
- Graphemes are excluded: 400 ZWJ families (400 graphemes) reached the boundary of 2000 code points, and 2001 code points
  were refused.
- The jamo row pins the boundary itself: 666 repeats are 1998 code points (accepted) and 667 repeats are 2001 (refused).
  No unit other than code points lands between them.

**The 1900 budget is safe for all four kinds**: 1900 code points of any of them is under 2000 and accepted. It would also
have been safe under a UTF-16 reading, which is why the old constant never failed; the unit matters for the next
messenger, where 1900 code points of ZWJ emoji are 7200 bytes and a byte-counting API would refuse that long before.

## Other messengers: limits and rules (fetched 2026-11-17)

Each row is what the vendor's own page said on 2026-11-17. "Splits" means the platform or its SDK breaks the text;
"rejects" means the API answers an error, which is what a Channel has to split for. A dash under "unit" means the vendor
publishes no character count, only a byte size.

| Messenger | Max per message | Unit | Splits or rejects | What changes the effective length | Source |
| --- | --- | --- | --- | --- | --- |
| Discord (channel message; threads share the same content limit) | 2,000 | Unicode **code points** (measured above) | rejects `400` `BASE_TYPE_MAX_LENGTH` | embeds carry their own 4,096-code-point description; a nonce is ≤ 25 characters; the limit is the `content` field only | https://discord.com/developers/docs/resources/message (message create: "Message contents (up to 2000 characters)"), https://github.com/discord/discord-api-docs/blob/main/developers/resources/message.mdx (2026-11-17) |
| Slack (`chat.postMessage`) | 40,000 for `text`; 4,000 recommended | characters | truncates past 40,000 (`message_truncated` warning), never rejects | `blocks` replace `text` and each block type caps its own length (section text 3,000) | https://docs.slack.dev/reference/methods/chat.postMessage, https://docs.slack.dev/reference/block-kit/blocks/section-block (2026-11-17) |
| Telegram (`sendMessage`) | 4,096 | characters after entity parsing | rejects (400, "message is too long") | `parse_mode`/entities are counted after parsing; media captions cap at 1,024, so a caption is a shorter message than text | https://core.telegram.org/bots/api#sendmessage (2026-11-17) |
| WhatsApp Cloud API | free-form `text.body`: **no cap published in the field reference**; template BODY components cap at 1,024 | — (templates: characters) | template BODY over 1,024 is rejected | markup is `*bold*`-style plain text; product/interactive payloads have their own per-field caps | https://developers.facebook.com/docs/whatsapp/cloud-api/reference/messages, https://developers.facebook.com/docs/whatsapp/business-management-api/message-templates/components (2026-11-17) |
| Matrix | no per-message character limit in the client-server spec; the whole event is ≤ 65,536 bytes | **bytes** | homeserver rejects an event over the byte limit | the event size includes markup, relations and edits; a plain text and its formatted body both count | https://spec.matrix.org/latest/client-server-api/ ("The complete event MUST NOT be larger than 65536 bytes") (2026-11-17) |
| Microsoft Teams | ~100 KB per post (chats and channel conversations); Microsoft recommends ≤ 80 KB | **bytes**, approximate | rejects | the size includes the message text, mentions, links, connectors and reactions; attachments excluded | https://learn.microsoft.com/en-us/microsoftteams/limits-specifications-teams (2026-11-17) |
| Email / SMTP (RFC 5322) | no total in the standard; each line ≤ 998 octets (78 recommended) | **bytes per line**; total is the server's | server-defined reject or truncate | MIME/base64 adds ~33% to binary parts; long lines must be folded or a relay may reject or mangle them | https://www.rfc-editor.org/rfc/rfc5322 §2.1.1 (2026-11-17) |
| SMS | GSM-7: 160 in one message, 153 per concatenated segment (1,600 for ten); UCS-2: 70 in one, 67 per segment | **septets** (GSM-7) or **UTF-16 units** (UCS-2) | splits into segments | one character outside GSM-7 switches the whole message to UCS-2, halving the budget; an emoji is 2 UCS-2 units | https://www.twilio.com/docs/glossary/what-sms-character-limit (2026-11-17) |

**What this says for the next messengers.** Three of the eight do not count characters at all (Matrix and Teams in bytes,
SMS in septets), and one counts UTF-16 units — that is why `TextLimit.unit` has three values rather than a bare number.
Only Discord's 2,000 was measured here; the rest are the vendors' published numbers, and the WhatsApp free-form body has
none to publish yet. A `whatsapp` or `sms` extension should measure its own boundary the way this issue did before
declaring a unit.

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

## Decision (from Part A of `spec.md`) — the plan as written before the work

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
6. ~~`extensions/messenger/src/rest.ts` gains 429 handling (`retry_after`, bounded) on `call`.~~ **Dropped by Kade's
   decision (2026-11-17): rely on the existing outbox retry.** A 429 on piece 3 throws, the Receipt stays `pending`, and
   the retry posts only the pieces that did not land. See "Kade's decisions" above.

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

## Open questions (answered 2026-11-17)

- ~~Should the console show the declared limit?~~ Not done. It is not in this Ticket's scope and nothing depends on it; a
  Channel's `textLimit` is now one read away when that panel is next touched.
- ~~Is `unit` worth three values?~~ Yes, and the measurement settled it: Discord counts code points, so `code-points` is
  the real value rather than a placeholder. Matrix and Teams count bytes (an event size, a post size), SMS counts septets
  or UTF-16 units, so all three values are needed by platforms that plausibly come next.

## Comments

- **2026-11-17, Executor (Ticket `4c70305a8f51b451`).** Implemented on `feat/text-limit-seam`, commit `945074f`; worktree
  `~/.pivot-dev/agent/tickets/4c70305a8f51b451/wt`, not pushed, dev host not restarted. Checks: `npm run typecheck`,
  `npm run check:deps` (197 files), `npm run check:stale-paths` (624 files) and the unit suite through
  `node scripts/test-unit.ts` (1,092 tests in the second run, 0 failures; the earlier run with everything reached 1,151,
  0 failures). The Discord boundary was measured with a throwaway thread as described above; no e2e suite was run while
  working, per `AGENTS.md`.
