# Pivot architecture overview

Terms follow [GLOSSARY.md](../../GLOSSARY.md); the reasons behind hard-to-reverse choices are in the commit history (`git log`; the old decision records are at the `adr-archive` tag). Earlier reasoning and research evidence is kept under [.re0/ at the `re0-archive` tag](https://github.com/devkade/pivot/tree/re0-archive/.re0); it is not a decision log.

Figures are SVGs rendered with [Pele](https://pele.run) from the Mermaid sources next to them in [figures/](figures/); re-render with `figures/render.mjs`.

## What Pivot is

![Components](figures/01-components.svg)

## Layers

![Layers](figures/02-layers.svg)

## Flows

![New Ticket](figures/03-new-ticket.svg)

![Follow-up](figures/04-follow-up.svg)

![Completion](figures/05-completion.svg)

![Question and Blocked](figures/06-question-blocked.svg)

![Resume](figures/07-resume.svg)

![Recovery](figures/08-recovery.svg)

## Ticket lifecycle

![Ticket lifecycle](figures/09-ticket-lifecycle.svg)

## Ownership and cancellation

![Ownership](figures/10-ownership.svg)

## Where state lives

![State locations](figures/11-state-locations.svg)

The model input is inline in the conversation entry that names the image: Main reads the picture itself, the entry never changes, so the prompt cache prefix stays stable, and compaction keeps the one-line image note in the text it summarises. A Ticket's first Assignment carries the opening Trigger's images, and a delivery or resume its own, read from the attachment documents at handoff (`packages/core/src/executor-images.ts`); ticket inputs and delivery ledgers hold refs only. Nothing sweeps the attachment family yet — conversation entries are the truth and are never deleted, so every ref a person's history holds stays valid.

## Proposed execution model

[Milestone 2 — execution nodes](execution-nodes.md) describes how one Host could place a Ticket on a local or remote computer, keep authority with Core and recover across a handover.

## Extensions and code layout

![Executor extension swap](figures/12-extension-swap.svg)

![Code layout](figures/13-code-layout.svg)

A role difference must be written down with the reason the role needs it; a new attach point or contract follows
[extension points and contracts](extension-points.md).

A Source extension is handed `report`, `cursors` (where the core last recorded each Thread of it) and `store`. The store
is the core's durable home for an extension's own state: one document per entry, holding that entry's keys, written
atomically by `commit` and read back after a restart, at most 1 MiB for the entry's keys together and with no scan, so an
extension that must find its records keeps their keys in one of them (`packages/core/src/extension-state.ts`, and the
rules a write must meet in `packages/extension-api/src/store.ts`). The entry the core handed the context to owns that
document, so one entry never reaches another's value, and the core never reads inside a value: an extension changes its
own shape without the core changing. A Watchdog's read-only context refuses the store, because a watchdog observes and
raises a Trigger and nothing else.

## Operations

- **Host:** an always-on Mac; launchd keeps the supervisor running; sleep and automatic updates must not stop it.
- **Deploy:** the service follows current; instance state stays separate. See [environments](../environments.md) for directories, settings, secrets, models, verification, activation and rollback.
