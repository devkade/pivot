# Personality and instruction files: Pots, Batty and Pivot

Status: needs-triage

## Decided (grilling, see `.scratch/layout/decisions.md`)

- `SOUL.md`, `MAIN.md` and `EXECUTOR.md` are removed. Each role reads its own folder's `AGENTS.md`: `bot/AGENTS.md` for Main, `agent/AGENTS.md` for Executors.
- An Executor may edit `agent/AGENTS.md`; the change reaches later Tickets only. No operator-only Executor file for now.
- No separate agent-written layer (`LEARNED.md` etc.).

Text further down that names other paths (`config/skills`, `agent/skills`, `bot/skills/main`, `agent/workspace`) is superseded by this section.

## Why

Pots and Batty each decide where "who the agent is" lives and who writes it. Pivot decided in ADR 0013 (operator-written layers). This issue records what the other two actually do, from code read this session, so the choice is made against facts and not against Pots' README.

## What each does (code read, not run)

Neither Pots nor Batty has a `SOUL.md`. Both use `AGENTS.md`.

| | Pots | Batty | Pivot (ADR 0013) |
|---|---|---|---|
| Personality file | `<bot folder>/AGENTS.md` | `<data root>/.batty/AGENTS.md` (all agents) and `<cwd>/AGENTS.md` (the agent's workspace) | `SOUL.md`, plus `MAIN.md` or `EXECUTOR.md`, in `<PIVOT_HOME>/bot/` |
| Who writes it | the bot, from a one-sentence description at its first wake (`pots init` leaves `first-wake.md`: "Write your AGENTS.md and responsibilities.md from it, and refine them as you learn more"); the operator may edit too | the operator, in the settings UI and files; no agent-writing is described | the operator only; Pivot never writes them |
| How it is found | pi's own context-file walk: `AGENTS.md` (or `AGENTS.override.md`, `CLAUDE.md`) in `~/.pi/agent`, the working directory and every folder above it. The bot's `workspace/` sits inside the bot folder, so the folder's `AGENTS.md` is found as a parent; one in `bots/` applies to every bot | read directly, no walk: exactly two files, global then workspace, joined into a `user-instructions` section on each request (`resources.ts`) | host reads each file once at start; core takes one string per role; fixed file names, no fallback |
| Fixed identity text | `identitySection`: "You are NAME. Who you are beyond your name, and how you talk, is in your AGENTS.md" | an `assistant` section in code ("a runtime with one permanent main thread…delegate all tasks to subagents") | core layer, never replaced; environment layer generated |
| When a change applies | before each request, so at once | each request | Main on next restart (re-applied when text differs); an Executor Session keeps what it started with |
| Other agent-owned files | `responsibilities.md` (the judge reads it), `notes.md` (handoff to the next page), `memory/`, `bot.json` | none found; workspace `AGENTS.md` and skills | none; `config.json` is operator-owned |
| Rendered as | pi's `<project_context>` section, built by a private pi function | plain text section | "Instance context" layers with a source label |

What this changes about the earlier framing:

- The question is not "SOUL.md or not". Pivot's `SOUL.md` is its own invention; the reference projects use `AGENTS.md`. Pivot already names its project layer `AGENTS.md`, so the real difference is who may write the personality file and when it applies.
- Pots' agent-written personality works because of a one-sentence bootstrap and a pi context-file walk, not because of a special mechanism. It has no written rule about what the agent may put there, and no size cap in the code I read.
- Batty's personality is a separate global/workspace pair, edited by a person.

## Two more references (see `.re0/research/dori.md`, `ultimate.md`)

| | Dori (code and prompts read) | Ultimate (docs and agent definitions read; code not read) |
|---|---|---|
| Personality file | no single file. `prompts/lead.md` (role, Discord reply rules, polite Korean, reports in three buckets) is appended to omo's system prompt; the `dori-mode` skill body carries writing rules (no emojis, match the owner's register, split into short messages) | `agents/ultimate.md` (frontmatter: `name`, `resident`, `family`, `tools` list; body is the prompt) is the standing agent. The user's `~/.ultimate/AGENTS.md` (or `CLAUDE.md`) goes ahead of the project's `AGENTS.md` |
| Layering | role prompts per role (lead, duty); lane rules footer added to every brief | definitions are found in `agents/`, then `~/.ultimate/agents/`, then `<project>/.ultimate/agents/`; the same name later wins; an overlay with `addTools` extends the earlier one |
| Who writes it | the operator, by hand; the lead may adapt lane briefs | the agent. "Ultimate changes itself" is the intended use; it writes settings, agent definitions, skills and the project's `.ultimate/README.md`. Project resources load only once the user has trusted the project |
| Name | asked of the owner at the start; remembered in memory | fixed (`@ultimate`) |
| Memory | memory is built as the agent works, read before asking the owner (SKILL.md) | `remember` with slugs in the root document; the user's answer about the project is kept verbatim as a memory; a dream reviews memory with the user's approval |
| Handoff | `state/handoff*.md`, a runbook, `last-handoff.json` | a "chapter" with a fresh handover (at most 12,000 characters) when context is compacted |

What this adds:

- Dori and Ultimate agree with Pots on the file name idea: **what the agent should know every request is a prompt or an `AGENTS.md`, not a database row.**
- Ultimate is the clearest case of agent-written personality that is still **gated**: the agent may write the files, but a project's own files are inert until a person chooses them. That is a lower-risk form of option 3 in issue 01.
- The user's own words about the project are stored **verbatim**, not paraphrased, so the agent cannot drift the instruction by rewriting it.
- Dori keeps role prompts per role (lead, duty), as Pivot does (`MAIN.md`, `EXECUTOR.md`).

## Constraints Pivot adds

- ADR 0013: the core layer is never replaced; Pivot never writes the operator's files. Any agent-written file is a different file with a lower rank.
- ADR 0001: Main never judges completion; a persona must not carry that judgment.
- Text from a conversation must not become a rule of core rank (ADR 0013 quotes a project `AGENTS.md` for this reason).

## Issues

- 01 Decide who writes the personality files, and when they apply (grilling)
