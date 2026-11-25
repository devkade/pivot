# Practices borrowed from Soulstream and kaleidoscope

Two repositories by eiaserinnys hold their agents to mechanical guards rather than prose: Soulstream
(github.com/eiaserinnys/soulstream at `162bae8`) and kaleidoscope (github.com/eiaserinnys/kaleidoscope at `a63764b`).
This effort brings the parts that fit Pivot, each as something that fails or guides, not as a rule to remember.

| Practice | Source | Lands in Pivot as |
|---|---|---|
| Tests that cannot fail (`constant-expect`, `unwired-mock`) | Soulstream `scripts/check-ts-guards.mjs` | `npm run check:tests` (`scripts/check-tests.ts`), rules `constant-assert` and `unwired-fake`, with a baseline |
| One owner per shared type or module (`canonicalModules`) | Soulstream `scripts/check-source-guards.mjs` | B17 in `npm run check:deps` (`CANONICAL_MODULES`, `CANONICAL_COPIES`) |
| A baseline that only falls (`--update` may only lower) | kaleidoscope `scripts/check-ui-css.mjs` | `scripts/ratchet.ts`, used by `check:tests` and by `npm run check:size` (file and function lengths) |
| Mistake record and retrospective | Soulstream atom seed skills `mistake-record`, `retrospective` | `.agents/skills/mistake-to-rule/`, records under `.scratch/mistakes/` |
| Shared worktree manager | Soulstream atom seed skill `worktree-manager` | Open question: [01](issues/01-worktree-lease.md) |
| Model-specific bias correction (`rules-scoped/codex-specific/*`) | Soulstream atom seed | Open question: [02](issues/02-model-bias-correction-prompts.md) |

Not borrowed: Soulstream's generated-artifact diff gate (its wire schema is generated, and CI fails when the committed
output differs from a fresh generation). Pivot generates no code, so the gate would have nothing to compare.
