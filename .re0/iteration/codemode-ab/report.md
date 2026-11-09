# codemode in the Executor Session: the A/B

`.scratch/codemode/issues/01`, acceptance 4. Measured 2026-11-10 with `node packages/e2e/eval/codemode/run.ts --yes`.
Raw rows: [codemode-ab-short.json](codemode-ab-short.json) and [codemode-ab-long.json](codemode-ab-long.json). A first, short-only
run was re-run with corrected token accounting; the correction is explained with the numbers, and the table below is the
re-run.

## What ran

Program-checked Tickets, the same briefs and the same model in both arms, each Ticket in a fresh work directory and each
arm in its own process. A Ticket counts as completed only when its verifier passes; the model's own `ready` is not the
score. Model `opencodex/anthropic2/claude-sonnet-5-5`, thinking level from the settings file, turn cap 40 (short) and 60
(long) in both arms. Main was scripted (create the Ticket, answer the report), so only the Executor's tokens are counted.

| Set | Ticket | Work |
|---|---|---|
| short | `numbers` | `numbers.txt`, 1 to 100 |
| short | `greet` | `greet.sh` printing `hello, <name>` |
| short | `trio` | `a.txt`, `b.txt`, `c.txt`, each holding its own name |
| short | `csv` | `data.csv` plus `count.txt` = 3 |
| long | `sweep` | `in/` holds 12 files with one integer each; write `out/<name>` with the value doubled |
| long | `search` | `notes/` holds 30 files; find the one containing `NEEDLE` and write its path to `found.txt` |

## Why the prompt grows: the mechanism

`node packages/e2e/eval/codemode/run.ts --explain` counts it without a model. The harness's own self-check is `--dry`
(a scripted Executor must verify every Ticket, a lazy one must verify none: 4/4 and 2/2 against 0 in both sets). Turning the switch on adds **4 465
characters, about 1 116 tokens, to every request**, in two pieces:

| Piece | Chars | What it is |
|---|---|---|
| the `codemode` tool declaration | 1 636 | 1 456 of them the description: the sandbox rules, the globals (`text`, `image`, `store`/`load`, `searchTools`/`describeTool`/`describeNamespace`) and the `@options` line |
| the `codemode` prompt section | 2 829 | a lead line plus every callable tool **re-declared as TypeScript** for scripts: `bash` 269, `read` 310, `write` 140, `edit` 338 chars, and `report`/`handback` below them |

The schemas are sent **twice**: once as JSON, because the model has to call `codemode` itself, and once as TypeScript,
because a script has to call `tools.read(...)` with the right arguments. That duplication is the whole cost, and it is
structural: nothing can make it smaller except sending fewer tools to scripts.

Beyond that, each script turn adds the script's own source (a few hundred characters) and its result to the conversation,
so every later request in that Ticket carries them too.

## Numbers

Token accounting is the provider's: `prompt` is uncached input + cache write + cache read, i.e. everything the request
carried. The first version of this table reported only *uncached* input and read as "+266% input"; with the prompt total
the growth is +42% and the per-turn cost is what matters.

### Short set (four Tickets)

| Arm | Verified | Turns | Prompt | per turn | Output | Cache share | Wall | Cost |
|---|---|---|---|---|---|---|---|---|
| off | 4/4 | 13 | 32 515 | 2 501 | 1 475 | 99% | 33.8 s | $0 |
| on | 4/4 | 12 | 46 260 | 3 855 | 1 284 | 99% | 24.2 s | $0 |

Per turn **+1 354 tokens** (+54%), which is the 1 116 of new content plus the script and its result in the history.
Turns 13 → 12: one Ticket (`csv`, four calls off, three on) folded its shell calls into one script.

### Long set (two Tickets, where a script should pay)

| Arm | Verified | Turns | Prompt | per turn | Output | Wall | Cost |
|---|---|---|---|---|---|---|---|
| off | 2/2 | 8 | 23 574 | 2 947 | 869 | 25.5 s | $0 |
| on | 2/2 | 8 | 36 728 | 4 591 | 842 | 18.6 s | $0 |

Per turn **+1 644 tokens** (+56%) and **no turn saved at all**. The reason is the finding that matters: the off arm's
`sweep` finished in 4 turns, not 25, because one `bash` command loops over the twelve files. `search` likewise: one
`grep -rl NEEDLE notes/`. A shell is already a batch primitive, so a loop over files is not a loop of tool calls.

## Reading it

- **Completion did not move.** 4/4 and 2/2 in both arms, all verified by their own check.
- **Turns move only where bash cannot already batch.** A Ticket of two or three shell calls saves at most one turn.
  A Ticket of twelve or thirty files saves none, because the model writes one shell loop either way.
- **The prompt grows by a structural ~1.1k tokens per request**, and the provider's prompt cache hides it in the input
  column while it is warm: 98-99% cache share in both arms, and the money cost is `$0` from this provider, so tokens are
  the only honest measure. Cold, that 1.1k is paid per request until the cache warms.
- **Output fell** 1 475 → 1 284 (short) and 869 → 842 (long): within noise, and no gain.
- **Wall time is not trustworthy** at this size; 24.2 s vs 33.8 s is one slow API call away from reversing.

## Answer

For Pivot's built-in Executor, **codemode does not earn a place, and a longer task does not change that.** Its only
leverage is over a loop whose iterations must be *tool* calls; the Executor's `bash` is unrestricted, so any loop over
files, text or commands is one `bash` call and codemode just adds prompt. The switch stays **off by default**, and no ADR
is written, because the answer is negative.

The shape that could change this is the one the Executor does not have yet: plugin-contributed Durable tools (MCP in the
2nd milestone), where the iteration is a tool call nothing in the shell can batch, or image work where only the `read`
tool can attach a picture. Re-run this harness with such a tool installed before reconsidering the switch.
