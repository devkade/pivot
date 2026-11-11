# Console: type into an Executor, and switch a conversation's model

Status: in-progress
Type: task

## Why

A person watching the console can only message Main. Two things are missing for them: talking to a Ticket's Executor directly (the way a subagent is given input), and changing a conversation's model or thinking level while it is open.

## What this layer guarantees (core and host)

Each line names what proves it.

- **`chat.deliver` hands a Trigger to one Ticket's Executor, with no Main turn.** `receive(trigger, { deliverTo })` skips the filter and the relay, records the Trigger, and hands over through `deliver`, so an ended Ticket resumes. `packages/core/test/receive-deliver-to.test.ts` (an open Ticket delivers, an ended one resumes, Main's conversation grows one entry and its model is not called), `packages/host/test/operator-services.test.ts` (the same through the socket, with the note arriving in Main's conversation).
- **Main hears about it once, as a system line.** The entry kind is `pivot.operator-input`, drawn as `kind: "system"`, so Main's conversation does not read as if a person spoke in a thread Main never answered. `receive-deliver-to.test.ts` (the note names the Trigger and not the person's words), `operator-services.test.ts` (`chat.deliver`'s note reaches `chat.follow` as a system entry).
- **An unknown Ticket is refused before anything is recorded.** The check runs inside the commit that would record the Trigger, before its first write. `receive-deliver-to.test.ts` (`unknown_ticket`, and the Disposition read stays empty).
- **A Stopped Ticket is refused, and nothing is left for Recovery to retry.** The same in-commit check; the rare stop that lands between that commit and the hand-over drops the index key and rethrows. `receive-deliver-to.test.ts` (`ticket_stopped` with an empty hand-over index; and a stop injected at `receive.after-fanout-commit`).
- **A repeat hands over once.** The same `(source, triggerId)` is a `duplicate`, the second call delivers nothing, and the answer carries the recorded `delivered` or `resumed`. `receive-deliver-to.test.ts`, `operator-services.test.ts`.
- **A Trigger fan-out already owns stays that Ticket's.** `trigger_owned` still answers `createTicket`, and the operator route cannot take it. `receive-deliver-to.test.ts`.
- **`agent.settings` and `agent.configure` read and set a conversation's model and level.** Only the named fields change, `null` clears one, and the read says what the next request would ask for. `packages/core/test/agent-settings.test.ts` (both conversations, the same record `probe` reads, a call naming no field, `null`), `operator-services.test.ts` (through the socket).
- **A requested level is clamped to what the model takes.** pi-ai's own `clampThinkingLevel` against the registry the host holds; a model Pi does not know is `invalid_input`. `operator-services.test.ts` (`xhigh` comes back `high`, `minimal` stays, an unknown model and an unknown level are refused).
- **`agent.catalogue` offers only models with a credential, with their window and levels.** `operator-services.test.ts`.
- **What a reopen does to a setting is stated and tested.** Main is re-applied from the host's settings on every open, since Durable applies an agent only when it creates a conversation; a Ticket's period sets its model at its start phase and its seal clears it; a level set through `configure` survives both. `agent-settings.test.ts` reopens the same storage and checks all three.
- **The console can show which model said what.** `assistant` entries carry `model`, `thinkingLevel` and `usage`; `thinking` entries carry `model`. Observer only: no model prompt is built from a rendered entry. `packages/core/test/entries.test.ts`.

## Known limits

- With `routing.fanout` off, an operator hand-over's key stays in `TicketThreadsDoc.pending` after the delivery: nothing reads that index without fan-out, so nothing prunes it. With fan-out on, the period's own settle prunes it.
- A Ticket's Executor model is the period's, not the conversation's: a resume re-applies the Executor's model. A console that lets a person pick a model for an Executor Ticket is choosing what the next period runs on, not what this one does.
- A Main conversation's model and level are overwritten by the host's settings on the next open. The console should read them again after a restart rather than cache them.
- The browser half (the two controls, and what the page draws from the new entry fields) is not in this layer.

## Where

Commits on `feat/console`: `receive`'s `deliverTo` and the hand-over notice (core), `setAgent` and the `agent` read query (core), the observer fields on rendered entries (core), the four operator calls (host).
