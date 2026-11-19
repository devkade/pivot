# Models: a model window shaped like Ultimate's

Status: needs-triage
Type: task

## Why

Kade asked for a look at how Ultimate (`~/src/lab/ultimate`, read at `75d8f498`) lays out choosing a model, to see what Pivot's console should take from it. Pivot's Models view today (`packages/host/src/server/static/models.js`, `packages/host/src/models-panel.ts`) has two rows, Main and Executor (new Tickets), each a `<select>` over the catalogue, plus Main's thinking level. What it lacks showed on 2026-11-19 (see `02`): the Executor ran on a model whose upstream had stopped answering, and nothing on the page said so or offered another.

## What Ultimate does (file:line at 75d8f498)

**Picker** (`extensions/models/picker.tsx`):
- A searchable command list grouped by provider (`Map.groupBy(found, model => model.provider)`, :139). By default only models with a login are listed; typing searches every provider (:129-135, the footer reads `logged-in providers · type to search all`, :310).
- Each row shows availability (dimmed when no login, :66), the highest thinking level it supports with the full list in a tooltip (:83-89), the context window (:92) and price per million tokens in/out (:95).
- Picking a model with no login opens that provider's login instead of failing (:151, :172).
- Families appear at the top of the same list, so "fast" or "review" is one pick (:141-148, :248).

**Families** (`lib/families.ts`, `extensions/models/families.ts`, `family-editor.tsx`, README "Model families"):
- A family is a named role with one model, one thinking level and a color. Built in: `default`, `review`, `fast`, `tiny`, `design` (`lib/families.ts` `BUILTIN_FAMILIES`). Everything that calls a model names a family, never a model: agent definitions (`family: fast`), summaries (`tiny`), previews (`fast`).
- One panel configures them: each family heads a group showing its model and thinking on one line; under it, the agents and features that run on it, then those that pin a model of their own (README).
- The family popover (`family-editor.tsx`) edits model, thinking (only the levels the chosen model supports, :103) and color, warns when the model has no login ("what runs on it takes the default model until there is one", :165-168), and says that new conversations take a change while open ones keep their model (:219).
- Layers: built-in → user `~/.ultimate/settings.json` → project `.ultimate/settings.json` (team) → the person's own per-project `~/.ultimate/model-families.json`; a save stores only what differs (`familyOverridesOnly`, `families.ts`).

**Where a change took effect** (`extensions/models/switches.ts`): a response that ran on another model or level than the one before it gets a quiet divider (`model a → b · thinking high → max`), derived from what each stored response records. Pivot's console already has this (`58be3c4`, `ca9e2fa`).

**Login** (`extensions/models/server.ts`, `login.tsx`): login and logout for any pi-ai provider from the page, with flows recorded on the conversation that started them.

**Provider health** (`extensions/health/README.md`): every real response is classified (auth, capacity, transient, billing); three transient failures in a row, or one five minutes into a streak, mark the provider `failing` and the status line names it. Nothing pings a provider.

## What Pivot could take

Ordered by what the 2026-11-19 incident needed first.

1. **Health on the row.** Next to each role's model, whether its provider answered lately: last success, last failure and its kind, from the `pi.ai.request` spans Pivot already records in `telemetry.sqlite` (no ping, as in Ultimate). On 2026-11-19 the Executor row would have read "5 timeouts in a row since 22:51" while `zai/glm-5.3-flash` on the same proxy answered in 1 s.
2. **A picker instead of a `<select>`.** Grouped by provider, credential-only by default with search over all, and context window, thinking levels and price on each row. `agent.catalogue` already returns the window and levels (`.scratch/console/issues/05`); price is in Pi's registry.
3. **Say what a change reaches.** The view says "saved; this Pivot took it now", but a running Main turn and every open Ticket keep the model they started with, and nothing says so. On 2026-11-19 Main's model was switched to `claude-opus-5-5` at 22:33 and its turn kept asking `deepseek-v4.1-flash` until 22:40, and the open Ticket kept it for 40 minutes. The view should name what is still on the old model (Main's turn in progress, the open Tickets) and offer to move it, which needs `02`.
4. **Roles, maybe families.** Pivot has two roles, and a Ticket can name an executor entry with its own model. Ultimate's families answer "many callers, few models"; Pivot does not have many callers yet, so this is the last to take, if at all. Not taken: colors, per-project layers, login flows (Pivot reads Pi's `auth.json` and leaves login to `pi`).

## Open questions

- Should health come from telemetry spans (already recorded, seven-day retention) or from an `afterResponse` hook the way Ultimate's health does (a file of its own)? Spans need no new write path; a hook sees the response before classification.
- Does the Executor row keep the label "new Tickets", or does it also list the open Tickets with their models?
