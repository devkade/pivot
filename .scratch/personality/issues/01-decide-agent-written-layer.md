# Decide who writes Pivot's personality files, and when they apply

Status: resolved
Type: grilling

## Question

Given the table in the spec, should Pivot copy any of: (a) Pots' bot-written `AGENTS.md` bootstrapped from one sentence, (b) Pots' handoff `notes.md`, (c) Batty's global-plus-workspace pair, or keep ADR 0013 as it is?

## Options

1. **Keep ADR 0013.** Operator writes `SOUL.md`, `MAIN.md`, `EXECUTOR.md`; a restart applies them. Nothing to build.
2. **First-run bootstrap only.** `npm run setup` (or the future `pivot` command, see `.scratch/cli`) asks one sentence and writes `SOUL.md` from it, once, for the operator to edit. The operator is still the only writer afterwards. Cheap, copies Pots' best part and keeps ADR 0013.
3. **A lower-rank agent-written file.** For example `<PIVOT_HOME>/bot/LEARNED.md`, appended after the operator layers, quoted with its source, size-capped, listed by `npm run instructions`. Who may write it and what it may hold is the work; see questions.
4. **Handoff note only.** Main keeps a short note of what it was doing and promised across compaction (roadmap S8 concern). No persona in it.
5. **Workspace-scoped layer.** A work directory's own `AGENTS.md` (Batty's second file). Overlaps with `instructions.projects` and with the workspace spec; settle there.

6. **Verbatim record (from Ultimate).** An agent-written layer should keep the person's own words unchanged, stored beside any summary the agent writes. If the agent paraphrases, the original must remain readable.
7. **Gated, not live (from Ultimate).** Option 3 can take a lighter form: the agent writes `LEARNED.md` (or proposes it), but it applies only after the operator turns it on or reviews it. Compare to Option 4.
8. **Per-role prompts (from Dori).** Dori keeps a prompt per role; Pivot already has `MAIN.md` and `EXECUTOR.md`. Check whether a Watchdog needs its own role file; today the Watchdog keeps its text in its plugin.

## Questions to settle

- Does an Executor Session ever write a persistent file? Its lessons concern a project, which a project `AGENTS.md` already owns.
- Apply on the next Main open (as Main's instructions do) or only to new Tickets?
- How is a bad rule found and removed? `npm run instructions` already prints the composed text; is that enough?
- Does a size cap stop startup (exit 78, as ADR 0013 says for the operator's files) or truncate?
- Does the file survive copying `PIVOT_HOME` between prod, dev and lab (ADR 0012)?

## Acceptance for closing

A decision. For options 2 and 3, a short ADR stating the file, its writer, its rank in the ADR 0013 table, its size cap and the test that shows conversation text never outranks the core layer. Do not implement before the decision.

## Answer

None of options 1-5 as written. Instead: drop `SOUL.md`, `MAIN.md` and `EXECUTOR.md`; each role has one `AGENTS.md` in its own folder (`bot/` for Main, `agent/` for Executors). The Executors' file sits in the area Executors may write, so an Executor can change its own instructions for later Tickets; this is accepted. No separate agent-written layer. A first-run bootstrap (option 2) is not decided. Record: `.scratch/layout/decisions.md` (Q6, R4-5, R4-6); ADR draft: `.scratch/layout/adr-draft.md`.
