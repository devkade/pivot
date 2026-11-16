# Message delivery: one answer path, a declared size limit, a reply that never gets lost

Status: needs-triage

## Why

On 2026-11-16 Kade decided, before more code, that Pivot's delivery is wrong at the level of the rule, not in one
function. His points, in his words:

1. `create_ticket` should not count as answering.
2. The "On it: …" ack is effectively unnecessary and can go.
3. The answer path should be unified.
4. The 2000-character rejection must be solved.
5. Splitting long messages is the right approach.
6. This is not Discord-only, so whatever we build must be general.

Point 1 needs no design left; points 2, 3, 4 and 5 do. This file records the analysis that decided them (Part A: where
the fix lives) and the target shape; `issues/` holds the work.

## Where a person's text is written today

Four writers, each with its own idea of "answered":

| Writer | What it writes | Key |
|---|---|---|
| `packages/core/src/main-answer.ts` | the run's final text, into every addressed trigger's Thread and every Report relay's Thread | `main-answer:<triggerId>`, `main-answer:report:<ticketId>:<seq>` (`:49-66`) |
| `packages/core/src/create-ticket.ts` | the start notice, into the Ticket's Start Thread | `ack:<ticketId>` (`:100-107`) |
| the `reply` tool (`packages/core/src/tools.ts:113-120`) | whatever the model says, wherever it says so | `tool:<taskId>` |
| `packages/core/src/report.ts` | nothing; it relays a card to Main (`progress`, `idle` ask nothing) | — |

All four end in `api.reply` → `reply.ts` → a Receipt → `outbox.ts` → `deliverReceipt` → `ChannelAPI.send`. The write is
already one path. The **decisions** are four, and they disagree, which is the bug.

### Measured damage

- `create_ticket` counting as an answer (`main-answer.ts:26`, `:94-102`, `:111-113`): on pivot-dev, **12 of the 49
  Discord Triggers received today carried a final text that was dropped**, against 11 on the previous count (Kade's
  measurement, 2026-11-16; not re-derived here). The text is not lost from the conversation — it is recorded in Main's
  conversation and never sent to the person, so the run reads as answered. Ticket `0ca04c6a26f34c24`
  (`fix/main-answer-unified`) already removes `create_ticket` from `ANSWERED_BY_TOOL` and drops the triggerRef
  suppression; see issue 01.
- A text over 2000 characters: `extensions/messenger/src/rest.ts:94-104` posts the whole text with one nonce; Discord
  answers HTTP 400 `Invalid Form Body`, `rest.ts:64-84` throws, `outbox.ts:53-62` records the attempt as `failed`, the
  Receipt stays `pending`, and the sweeper retries the same too-long text seven more times (`recovery.ts:15-16`,
  `:118-121`) before the Receipt sits `pending` for ever. Ticket `fd7b113d346be216` (`fix/answer-delivery`) splits the text
  and ends an out-of-attempts Receipt `failed`; see issues 02 and 03.

## Part A: where the fix lives

Three homes were compared. The references were read only. `vercel/chat` was cloned at commit `990411e` (package
version 4.45.0, 2026-11-13); **every path in A1 is relative to that clone, not to this repository**, and the clone is kept
outside the repo in the ticket's `refs/chat`. A2's paths are in `node_modules/agent-messenger` of this checkout.

### A1. vercel/chat (Chat SDK)

**What it is.** `github.com/vercel/chat`; the published package is `chat`, "Unified TypeScript SDK for building chat bots
across Slack, Microsoft Teams, Google Chat, Discord, Telegram, GitHub, Linear, WhatsApp, and more. Write your bot logic
once, deploy everywhere" (`README.md:1-8`). MIT (`LICENSE:1-3`). A pnpm monorepo of 27 packages: one core (`chat`), one
adapter per platform (`adapter-discord`, `adapter-slack`, `adapter-telegram`, `adapter-whatsapp`, `adapter-teams`,
`adapter-gchat`, `adapter-instagram`, …), shared adapter code (`adapter-shared`), a catalog (`catalog`), state backends
(`state-redis`, `state-pg`, `state-ioredis`, `state-memory`), integration tests, and a docs app. About 108k lines of
TypeScript outside tests.

**Architecture.** Three seams:

- **Adapter** (`packages/chat/src/types.ts:257-350`): one object per platform with `postMessage`, `editMessage`,
  `deleteMessage`, `addReaction`, thread-id encode/decode, `fetchMessages`, plus optional streaming and cards. The core
  never talks to a platform itself.
- **State adapter** (`packages/chat/src/types.ts:1005-1100`): `acquireLock` per thread, a per-thread message queue,
  `subscribe`/`isSubscribed`, cached values and lists. Redis, Postgres, ioredis and memory implementations. This is a
  webhook-scale model: the process that takes an event may not be the process that answers it.
- **Event handlers** (`bot.onNewMention`, `onSubscribedMessage`, cards, modals, slash commands, streaming): inbound HTTP
  webhooks front and centre — the Discord adapter *requires* a public key or webhook verifier
  (`packages/adapter-discord/src/index.ts:280-290`) and handles `handleWebhook(request)` (`:405-409`, "HTTP Interactions or forwarded
  Gateway events").

**Outbound size limits.** It has no contract for them, and the adapters disagree:

| Platform | Limit as the code states it | What the adapter does with a longer text |
|---|---|---|
| Discord | `DISCORD_MAX_CONTENT_LENGTH = 2000` (`adapter-discord/src/index.ts:111`) | **truncates**: `truncateContent` returns the first 1997 characters plus `...` (`:1584-1590`), called at `:1319` |
| Discord, components v2 | `DISCORD_MAX_TEXT_V2 = 4000` across all text (`adapter-discord/src/cards.ts:63`) | throws, telling you to shorten (`:269-273`) |
| Telegram | `TELEGRAM_MESSAGE_LIMIT = 4096` (`adapter-telegram/src/markdown.ts:58`) | splits, but only when configured: `longMessages: "truncate" \| "split"` (`adapter-telegram/src/index.ts:626-630`, `:1599-1643`) |
| WhatsApp | `WHATSAPP_MESSAGE_LIMIT = 4096` (`adapter-whatsapp/src/index.ts:73`) | splits, by paragraph, then line, then hard cut (`:257-287`), always (`:1486-1505`) |
| Instagram | `INSTAGRAM_MESSAGE_BYTE_LIMIT = 1000` **bytes** (`adapter-instagram/src/index.ts:60`) | truncates by bytes (`:437-445`) |

So "would it handle outbound limits" is: **per adapter, inconsistently, and not for Discord.** The unit differs too
(characters on Discord, bytes on Instagram), and no adapter exposes its limit to the caller — there is no
`maxTextLength` anywhere in the public `Adapter` interface.

**Splitting/chunking.** Three private implementations (`adapter-whatsapp/src/index.ts:257-287`,
`adapter-telegram/src/split.ts`, `adapter-discord/src/index.ts:1584-1590`), none shared, none on the core seam, no
core-level `splitText`.

**Retries.** None outbound. `post()` calls `adapter.postMessage` exactly once (`packages/chat/src/thread.ts:556-575`).
`RateLimitError.retryAfterMs` exists for the caller to branch on (`packages/chat/src/errors.ts:12-26`), and the docs say
so plainly: `try { … } catch (e) { if (e instanceof RateLimitError) { await new Promise(r => setTimeout(r, e.retryAfterMs ?? 5000)) } }`
(`apps/docs/content/docs/error-handling.mdx:139-151`). Retrying is the application's job.

**Idempotency.** Inbound only: a webhook dedupe TTL (`types.ts:76-81`), `deduplicate?: boolean` on webhook options
(`:199`), and per-thread locks. Outbound there is **no client-side idempotency key at all**: `post()` takes no message id,
and the Discord adapter never sends Discord's `nonce` field (`grep -n nonce packages/adapter-discord/src` finds nothing).
A crash between the POST and the caller's bookkeeping duplicates the message on retry.

**Delivery status.** `post()` returns a `SentMessage` wrapper around `{ id, threadId }` (`thread.ts:565-575`); there is no
delivered/failed state to read later, no send ledger, no "did it land" query. Multi-part sends are worse: Telegram counts
what it delivered, logs `"Telegram split message only partly sent"` and rethrows, returning nothing
(`adapter-telegram/src/index.ts:1630-1640`); the caller gets an error and no way to resume from part *n*.

**Would adopting it remove Pivot's problem?**

It would **move it, and make this instance worse**. Today a 2000-character answer fails loudly: the Receipt stays
`pending`, the text is still in state, and the sweeper retries (issue 02 makes the end of that visible). Under Chat SDK's
Discord adapter the same answer is posted as 1997 characters plus `...` — the person reads a silently cut-off answer, the
caller is told `sent`, and nothing anywhere records that text was lost. Splitting would have to be built on top anyway,
and then Pivot owns it again, only at the wrong seam.

**What adopting it would cost.** A new dependency tree (`chat` + `@chat-adapter/discord` + a state adapter; the Discord
adapter brings `discord.js ^14.25.1`, `discord-api-types`, `discord-interactions`). A rewrite of `extensions/messenger`
(998 lines, `index.ts` 562 of them) onto the adapter interface, and of the `ChannelAPI`/`TriggerAPI` contract plus the fake
every entry is tested through (`packages/extension-api/src/testing/`). A new deployment shape: inbound becomes an HTTP
route (`/webhooks/<entryId><path>`, `docs/environments.md:99`) instead of the gateway listener Pivot runs today
(`extensions/messenger/src/agent-messenger-transport.ts:24-41`), and a state backend for thread locks and queues that
Durable already holds. And Pivot's own guarantees would have to be re-implemented on top: the `messageId`-stable Receipt,
the nonce, the in-doubt history lookup (`extensions/messenger/src/index.ts:118`, `:221-240`, `:392-410`) have no
counterpart there. Benefit: cards, modals, slash commands, streaming and 29 adapters — none of which Pivot uses, on one
platform, today. Maturity: v4.45.0, MIT, a large active monorepo; release cadence not measured (the clone is shallow).

### A2. agent-messenger 2.34.0 (the package Pivot already depends on)

At `node_modules/agent-messenger`, source shipped next to `dist` (`src/`, 685 TypeScript files). It is a multi-platform
messaging CLI *and* SDK: `DiscordClient` (user token), `DiscordBotClient` (bot token), plus Slack, Teams, Telegram,
WhatsApp, LINE, KakaoTalk, iMessage, Instagram, Webex and Channel Talk.

- **Send path.** `DiscordBotClient.sendMessage(channelId, content, { thread_id?, reply_to? })`
  (`node_modules/agent-messenger/src/platforms/discordbot/client.ts:252-265`) builds `{ content }` plus an optional
  `message_reference` and POSTs `/channels/<id>/messages`. No size check, no splitting, no `nonce`, no cut/truncated
  flag. `DiscordClient.sendMessage` is the same shape (`src/platforms/discord/client.ts:292-298`), as is the CLI's
  `message send` (`src/platforms/discord/commands/message.ts:9-29`).
- **Retries.** The HTTP layer retries: `MAX_RETRIES = 3` for 429 (per-bucket and global rate-limit tracking, waiting out
  `retry_after`) and for 5xx with exponential backoff (`src/platforms/discord/client.ts:98-232`). For a POST that is the
  worst place for a retry without an idempotency key: a 5xx after the message landed re-posts it. `requestFormData`
  (attachments) has no retry at all (`:234-260`).
- **Size limits.** None, on any platform: no per-platform text-limit constant, and a search for `content.length` finds
  only Kakao/Webex internals. `docs/content/docs/sdk/discord.mdx:18` promises "automatic rate-limit handling with
  per-bucket and global rate-limit tracking" and says nothing about size.
- **Delivery status.** The returned `DiscordMessage` (id, content, author, timestamp) — no state, no ledger.
- **Threads.** The bot client can send into a thread, but Pivot needs a thread *started from the person's message*
  (`POST /channels/<id>/messages/<id>/threads`), which the pinned client does not expose. That plus the missing nonce is
  why Pivot sends through its own `extensions/messenger/src/rest.ts` (`agent-messenger-transport.ts:1-2`).

**Would an upstream change be the cheaper home for chunking?** Not for Pivot today, and taking it would be a regression.
Pivot deliberately left this client's send path; moving chunking upstream would mean moving *back* onto `sendMessage`,
losing the nonce and the in-doubt lookup and gaining a retry loop that can double-post. What to file upstream, if filing:

- `sendMessage(channel, text, { nonce?, reply_to?, thread_id? })` — Discord `nonce` + `enforce_nonce`, the equivalent on
  Slack (`client_msg_id`) and Telegram's MTProto `random_id`.
- One exported, platform-neutral `splitText(text, limit)` used by every platform's text send.
- The limit declared on the client, e.g. `readonly textLimit = { max: 2000, unit: "code-units" }` on `DiscordBotClient`,
  `4096`/`code-units` on Telegram, `4096`/`bytes` on WhatsApp: the client already knows its platform, so this belongs
  there and not in a config file.
- The text send answering what landed, `{ parts: [{ id, text }], delivered: n }`, so a caller resumes instead of guessing.
- The partial-send rule stated: one nonce per part (`<nonce>#<i>`), retry only parts not confirmed, never re-post a part
  confirmed inside the window.

Worth filing as a courtesy — it helps every agent using the CLI — but it is not where Pivot's contract can live: Pivot's
Receipt-level idempotency, its partial-failure bookkeeping and its per-messenger limit declaration are Pivot's, and a
second transport (a webhook source, a Slack extension written directly) would not inherit them from that package.

### A3. Keep it in Pivot, but platform-agnostic

What Pivot already has on the seam:

- `ChannelAPI.send(threadKey, text, messageId, attempt?)` with a documented exactly-once contract: `messageId` is stable
  across retries; `SendAttempt.earlierAttemptAt` says an earlier attempt may have landed, so establish it first and never
  post blind (`packages/extension-api/src/channel-api.ts:14-30`).
- A contract every entry that provides a channel must pass, enforced by `scripts/contract-coverage.test.ts:84`, already
  asserting "send posts once and a repeated messageId does not post again"
  (`packages/extension-api/src/testing/channel-contract.ts:20-33`).
- One write path: `reply.ts` → Receipt → outbox → `deliverReceipt`, attempt committed before the send (`outbox.ts:40-52`),
  a per-message lock, a sweeper (`recovery.ts:101-155`).
- One real messenger (`extensions/messenger`) plus the fake (`packages/extension-api/src/testing/fake-messenger.ts`).

Two gaps, exactly: **the limit is a constant inside the Discord extension** (`CHUNK_MAX_CHARS = 1900` in the in-flight
`fd7b113d346be216`) instead of a declaration the core can read, and **the split algorithm** lives there too. Fix:
`ChannelAPI` declares the limit, `@pivot/extension-api` exports one `splitText`, the channel keeps the send loop (it alone
knows its nonce and its rate limits), and the channel contract gains a case that a text over the declared limit arrives as
ordered pieces each within it. Then any messenger — Slack tomorrow — declares `{ max: 4000, unit: "code-units" }` and gets
splitting, partial-failure bookkeeping and status for free. See issue 03.

### Verdict

**Build in Pivot (A3).** Not vercel/chat: on the platform Pivot uses it would replace a loud failure with silent
truncation, it has no outbound idempotency to build on, and the rewrite cost buys features Pivot does not use. Not
agent-messenger's send path: Pivot already left it for the two things this problem needs (nonce, thread-from-message), and
its retry loop would duplicate posts. File the upstream idea (nonce, `textLimit`, `splitText`) as a courtesy, and revisit
Chat SDK if Pivot ever needs several rich-UI platforms at once — at which point the per-channel limit declaration added
here is what a new adapter would implement.

## Target shape (the delivery model after these issues)

1. **A run's final text is the answer.** Only a duplicate — this Thread already got this run's text — suppresses it.
   `create_ticket` is not an answer, and neither is a Ticket's start notice (issue 01).
2. **One decider.** `packages/core/src/answer.ts` owns every automatic answer: it turns a finished run (and, later, a
   Report) into the places that owe text and calls `api.reply` once per place, keyed by the identity of that place. `reply`
   stays the explicit exception, the model calling the same write directly, keyed per call. No other module mints an answer
   Receipt (issue 05).
3. **The Channel declares its text limit** (`{ max, unit }`) and one shared `splitText` cuts the text; the channel sends
   the pieces in order, the first as the reply, each with its own stable nonce, and answers `sent` only when every piece is
   confirmed (issue 03).
4. **A send that never lands is a fact, not a silence.** The Receipt ends `failed` when its attempts are spent, the
   Channel's own words are kept, and the health board names the undelivered answer so Main can read it and say it again
   (issue 02).
5. **A Ticket opens without ceremony**: the 👀 reaction and the Thread are the acknowledgement; nothing is posted that
   says nothing (issue 04).

## Issues

| # | Issue | From Kade's point | State |
|---|---|---|---|
| 01 | `create_ticket` is not an answer | 1 | in flight: `0ca04c6a26f34c24` |
| 02 | A failed delivery is final and visible | 4, 5 | in flight: `fd7b113d346be216` |
| 03 | One text limit per channel, one split | 4, 5, 6 | half in flight: `fd7b113d346be216` |
| 04 | Remove the start ack | 2 | blocked by 02 |
| 05 | One answer path | 3 | blocked by 01, 04 |
| 06 | `reply` is idempotent per call | — (latent bug) | fixed in `fd7b113d346be216`, needs a pinned test |

None of the issues is blocked on the Part A decision: it is made here (A3, build in Pivot), so every `Blocked by:` below
names another issue and nothing else.

Order of work: 06 (one line, already written) → 02 → 03 → 04 → 05, with 01 landing independently. 02 before 04 is
deliberate: deleting the ack removes the only Receipt a person can currently watch, so the failed-delivery path must be
visible first, or Pivot becomes silent instead of noisy.

## Not duplicated

Two Tickets are changing this code right now; these issues record the decisions and the remaining work instead of redoing
theirs:

- `0ca04c6a26f34c24` (`fix/main-answer-unified`): `ANSWERED_BY_TOOL` becomes `{"reply"}`, the triggerRef suppression goes,
  dedupe becomes "this Thread already got this run's text", `packages/core/prompts/main.md` and MA3 change with it.
- `fd7b113d346be216` (`fix/answer-delivery`): `splitText`/`chunkNonce` in `extensions/messenger`, chunk-aware
  `findOwnChunks`, Receipt `failed` + `lastError` + a `final` event, `status.failedReceipts`, the
  `core/answer-not-delivered:<messageId>` health entry, Discord's nested `errors[].message` on a 400, and the reply key
  `tool:<taskId>:<callId>`.

## Open questions for Kade

1. **After the ack goes, does the Ticket's id still need to reach the person?** Today `On it: <title> (ticket <id>)` is
   the only place a person learns it. Options: nothing (Main or the console can tell them), the display id in the Thread's
   name at open (`openThread` already names the Thread from the title), or a terse one-line `ticket <displayId>`.
   Recommendation: nothing, with the id in the Thread name when it fits. Detail in issue 04.
2. **How long may an answer be?** Splitting removes the failure, but a 40k-character report becomes about 22 Discord messages.
   Recommendation: split, cap nothing yet, and record what is actually seen (`pivot.outbox.send` spans carry the attempt
   count) before adding a cap. A cap would be a new tunable and needs a row in `docs/environments.md`.

## Notes and smaller findings

- `Receipt` is used throughout `GLOSSARY.md` (`:107`) and never defined there. Worth a definition now that its states
  become `pending | sent | gone | failed`.
- The 2000-character limit was known in the first design and dropped in implementation:
  `.re0/iteration/v2-pi-native-gateway/1st-design/sketch.ts:34` and `surface-comparison.md:29` both plan chunking at 2000
  characters; the messenger that shipped has none.
- `extensions/messenger/src/rest.ts:64-84` has no 429 handling. Before splitting, one POST per message rarely met a rate
  limit; a 20-piece answer will. Issue 03 carries it as a required part of the change.
- `packages/core/src/docs.ts:91` types the Receipt status as `pending | sent | gone`; `failed` is new state, and every
  reader of it (`api.ts`, `status.ts`, `read_health`, the console) has to be looked at, not just widened.
