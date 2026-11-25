# Model-specific bias-correction prompts

Status: needs-triage
Type: research
Deferred: the running benches compare prompts byte for byte; no prompt file or hash pin changes until they finish.

## Question

Soulstream keeps a rules card per model family (`common.rules_scoped.codex.*` for sessions on a Codex backend,
`claude_common.rules.bias_correction` for Claude Code), each naming a habit that model repeats and the behaviour to use
instead: for example, "end a sentence with what you confirmed, not with what you will not conclude", or "a task is done
when it works end to end, not when the code is written". The card is injected only for sessions on that model.

Should Pivot do the same for Main and the Executors, whose prompts are `packages/core/prompts/*.md` (and the Watchdog's
in `extensions/watchdog/prompts/`), pinned by hash (AGENTS.md, "Rules no check enforces")?

## What it would take

- **A scope key.** The prompt layers (`npm run prompts -w @pivot/host`) would need a layer chosen by the model a
  conversation runs on. The model is a setting the host reads, and a running conversation keeps
  the prompt it started with, so a model change mid-conversation would not change its layer.
- **Evidence per habit.** Each line should come from a measured failure on that model: a bench trial, an eval scene,
  or a mistake record (`.agents/skills/mistake-to-rule/`), never from a general impression. A line is kept only while
  a measurement shows it changes the behaviour.
- **The pin rule.** Every new layer file is pinned like the core prompts, and the core text is only appended to.
- **Bench neutrality.** The benches compare prompts across models; a per-model layer makes the prompt differ by model
  on purpose, so a bench must either report it as part of the arm or switch it off.

## Not now

The benches running on `experiment/*` branches compare prompts byte for byte, so this issue changes no prompt, layer
or pin. It is a design note to pick up after them, with their per-model failure lists as the first evidence.

## Comments
