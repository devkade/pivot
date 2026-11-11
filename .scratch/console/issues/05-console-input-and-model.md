# Console: type into an Executor, and switch a conversation's model

Status: ready-for-human
Type: task

## Why

A person watching the console can only message Main. Two things are missing for them: talking to a Ticket's Executor directly (the way a subagent is given input), and changing a conversation's model or thinking level while it is open.

## What this layer guarantees (core and host)

Each line names what proves it.

- **`chat.deliver` hands a Trigger to one Ticket's Executor, with no Main turn.** `receive(trigger, { deliverTo })` skips the filter and the relay, records the Trigger, and hands over through `deliver`, so an ended Ticket resumes. `packages/core/test/receive-deliver-to.test.ts` (an open Ticket delivers, an ended one resumes, Main's conversation grows one entry and its model is not called), `packages/host/test/operator-services.test.ts` (the same through the socket, with the note arriving in Main's conversation).
- **Main hears about it once, as a system line.** The entry kind is `pivot.operator-input`, drawn as `kind: "system"`, so Main's conversation does not read as if a person spoke in a thread Main never answered. `receive-deliver-to.test.ts` (the note names the Trigger and not the person's words), `operator-services.test.ts` (`chat.deliver`'s note reaches `chat.follow` as a system entry).
- **An unknown Ticket is refused before anything is recorded.** The check runs inside the commit that would record the Trigger, before its first write. `receive-deliver-to.test.ts` (`unknown_ticket`, and the Disposition read back stays empty).
- **A Stopped Ticket is refused, and nothing is left for Recovery to retry.** The same in-commit check; the rare stop that lands between that commit and the hand-over drops the index key and rethrows. `receive-deliver-to.test.ts` (`ticket_stopped` with an empty hand-over index, and a stop injected at `receive.after-fanout-commit`).
- **A repeat hands over once.** The same `(source, triggerId)` is a `duplicate`, the second call delivers nothing, and the answer carries the recorded `delivered` or `resumed`. `receive-deliver-to.test.ts`, `operator-services.test.ts`.
- **A Trigger fan-out already owns stays that Ticket's.** `trigger_owned` still answers `createTicket`, and the operator route cannot take it. `receive-deliver-to.test.ts`.
- **`agent.settings` and `agent.configure` read and set a conversation's model and level.** Only the named fields change, `null` clears one, and the read says what the next request would ask for. `packages/core/test/agent-settings.test.ts` (both conversations, the same record `probe` reads, a call naming no field, `null`), `operator-services.test.ts` (through the socket).
- **A requested level is clamped to what the model takes.** pi-ai's own `clampThinkingLevel` against the registry the host holds; a model Pi does not know is `invalid_input`. `operator-services.test.ts` (`xhigh` comes back `high`, `minimal` stays, an unknown model and an unknown level are refused).
- **`agent.catalogue` offers only models with a credential, with their window and levels.** `operator-services.test.ts`.
- **What a reopen does to a setting is stated and tested.** Main is re-applied from the host's settings on every open, since Durable applies an agent only when it creates a conversation; a Ticket's period sets its model at its start phase and its seal clears it; a level set through `configure` survives both. `agent-settings.test.ts` reopens the same storage and checks all three.
- **The console can show which model said what.** `assistant` entries carry `model`, `thinkingLevel` and `usage`; `thinking` entries carry `model`. Observer only: no model prompt is built from a rendered entry. `packages/core/test/entries.test.ts`.

## What this layer guarantees (browser)

- **A Ticket view's composer reaches that Ticket's Executor directly through `POST /api/deliver`; a target chip switches it to Main through `POST /api/say`, prefixed as before.** The hint line and the placeholder name the destination, so the one control that can misroute a message says where it is going. `packages/console/test/console.test.ts` (`POST /api/deliver` reaches the fake operator's Executor conversation with no `[re: ticket]` prefix, and is refused on a foreign Origin; `/api/say`'s own three tests are unchanged).
- **`GET /api/agents` answers one conversation's settings and the full catalogue in one round trip, and `POST /api/agent` forwards a model and a level to `agent.configure`; the toolbar then redraws from what the host set, not from what was asked, by re-reading `GET /api/agents`.** `console.test.ts` proves both routes (`/api/agents` carries the settings and the catalogue together, `/api/agent` forwards model and level); the redraw is `static/app.js`'s own code and has no test. A refusal surfaces in `#error` in the host's own words.
- **The sidebar splits Tickets into `in flight` and `finished` from `status` alone, through one lookup table, `finished` collapsed by default and remembered in `localStorage`.** The `All` view's own definition of open is untouched. `packages/console/test/ui.test.ts` (`TICKET_SECTION` maps every status to exactly one section).
- **A quiet divider row marks an assistant response whose model or thinking level changed from the previous one, derived from the entries on every render; a hover line on each assistant row names its model, level, tokens and cost.** `ui.test.ts` (a divider appears only on a change, names only the field that changed, and never on the first response).
- **The status line under the composer reads the newest assistant entry: tokens, the cache hit rate, the cost, and the context use percentage against the catalogue's window for that model; omitted, not guessed, when the model is not in the catalogue; its tone crosses to warning above 70% and error above 90%.** `ui.test.ts` (the cache rate and context percentage arithmetic against a fixed window; the tone thresholds).

## Known limits

- A console message lands in one call that commits the Trigger and then hands it over. A crash between those two steps loses the message: with `routing.fanout` on, Recovery finishes or releases it; with fan-out off no scan reads that index, and the console's failed call is the only signal. A landed hand-over now takes its key back (`receive`), so the index does not grow per message.
- A model picked for a Ticket's Executor applies to the next request of the open period, and the next period's start phase re-applies the Executor's configured model, so the pick does not survive a resume. A level picked there does survive, because a period's start sets only the model.
- A Main conversation's model and level are overwritten by the host's settings on the next open. The console reads them again on every view switch rather than caching them, but does not re-read them on a silent host restart while a view stays open.
- The page's DOM glue (`static/app.js`: the target chip, the picker's open and close, the sidebar's remembered sections) has no automated test. The pure modules and every route are tested; the first real check of the glue is the journey below.
- The picker does not show a model its own provider stopped offering after it was picked for this conversation; `agent.settings` still reports it, and the toolbar draws it, but the picker's rows come only from `agent.catalogue`.

## What is left

A person runs the `verify-pivot` journey, which needs the Discord bot: a console message reaching a real Executor, a live model switch on an open conversation, and the page drawn from a real browser. Nothing else is open on this issue; `ready-for-human` means that run, not a review.

## Where

Commits on `feat/console`: `receive`'s `deliverTo` and the hand-over notice (core), `setAgent` and the `agent` read query (core), the observer fields on rendered entries (core), the four operator calls, `chat.deliver`, `agent.settings`, `agent.configure` and `agent.catalogue` (host). On top of that: `POST /api/deliver`, `GET /api/agents`, `POST /api/agent` (`packages/console/src/server.ts`); the composer's target chip, the sidebar split, the model and thinking toolbar, and the status line (`packages/console/src/static/app.js`, `index.html`, `style.css`); the divider and the per-row hover line (`static/model.js`, `static/transcript.js`).
