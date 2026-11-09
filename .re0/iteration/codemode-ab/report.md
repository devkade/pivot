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
| tools | `edits` | `src/` holds 12 files with the typo `teh`; fix each **with the edit tool** |
| tools | `images` | `shots/` holds 12 PNGs; look at each and write its colour and whether it has a red band |

## Re-measured with the product configuration (codemode on, section budget 0)

The first tables below used the port's default: every callable tool re-declared in the section (2 829 characters). Pivot now
runs the switch with `executors.builtin.codemode.inlineBudget: 0`, so the section is a 112-character lead line and a script
that needs a return shape calls `describeTool(name)` inside the sandbox. Re-running the same harness with that configuration
(raw rows: `codemode-ab-{short,long,tools}.json`, `codemode-main-ab.json`; every one of them overwritten by this run):

| Set | off turns / prompt | on turns / prompt | turns | prompt | per turn on (before → after) |
|---|---|---|---|---|---|
| short | 12 / 32 504 | 13 / 38 503 | +1 | +18% | 3 855 → 2 962 |
| long | 8 / 23 574 | 8 / 27 872 | 0 | +18% | 4 591 → 3 484 |
| tools | 11 / 44 781 | 13 / 63 471 | +2 | +42% | 5 580 → 4 882 |
| Main | 2 / 13 771 | 3 / 22 139 | +1 | +61% | 9 494 → 7 380 |

Two corrections to the earlier reading:

- **The budget fix is real:** the per-turn prompt of an on arm fell 12-24% in every set, and the Executor's short set went
  from 4 335 characters of added section to 112. The switch is now about as cheap as the reference implementation's default.
- **The one save turn out of thirteen was variance.** Re-run, the short set is 12 → 13, the tools set 11 → 13. With four to
  six calls per Ticket, ±1-2 turns is inside the run-to-run spread; only the prompt difference reproduces across runs.

So with the product configuration codemode costs **+18% to +61% of the prompt and no turns**, which is the same conclusion
by a smaller bill. The numbers in the sections below are the first run, kept because the mechanism and the crash, stop and
storage findings do not depend on the budget.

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

### Tools set (two Tickets whose calls must be tool calls)

| Arm | Verified | Turns | Prompt | per turn | Output | Wall | Cost |
|---|---|---|---|---|---|---|---|
| off | 2/2 | 10 | 36 639 | 3 664 | 2 697 | 37.1 s | $0 |
| on | 2/2 | 10 | 55 796 | 5 580 | 1 800 | 26.2 s | $0 |

Twelve `edit` calls (a tool with exact-match semantics a shell does not have) and twelve image reads (only `read` attaches
a picture, so `bash` cannot do it at all) still cost **five turns in both arms**. The model issued them as parallel tool
calls in one assistant turn, which is the same batching the six `read_ticket` calls showed on Main. The one gain that
appears here is **output tokens, −33%** (2 697 → 1 800): one script replaces twelve per-call rationalisations. The prompt
still grows 52%, so on this provider, where the cache hides input, the trade is roughly even at best.

## Main: six Tickets and one question

`packages/e2e/eval/codemode/run-main.ts` builds six finished Tickets **without Main** (an unaddressed Trigger and a direct
`createTicket`), so the question cannot be answered from Main's own history, and asks for a field only the Ticket record
holds (`startedAt`). Same model, `main.codemode` off then on; the fixtures are built by a scripted Main and a scripted
Executor, so only the question reaches the real model.

| Arm | Complete | Turns | Prompt | per turn | Tools called |
|---|---|---|---|---|---|
| off | yes | 2 | 13 771 | 6 886 | `read_ticket` × 6, all in **one** turn |
| on | yes | 3 | 28 482 | 9 494 | `codemode`, `reply` |

The off arm's six reads in one assistant turn is the finding that explains every other number in this report: **the model
already batches independent calls**. Six Tickets cost one turn and six parallel `read_ticket` calls, not six turns. codemode
collapses a loop that was never a sequence of turns.

And on Main the prompt cost is worse than the Executor's: the codemode section re-declares Main's eight tools
(`create_ticket`, `deliver`, `reply`, `stop_ticket`, `list_tickets`, `read_ticket`, `find_tickets`, `read_health`, plus
`handback`), so the switch doubles the prompt (13 771 → 28 482) and adds a turn.

## Answer

For Pivot's built-in Executor, **codemode does not earn a place, and a longer task does not change that.** Its only
leverage is over a loop whose iterations must be *tool* calls; the Executor's `bash` is unrestricted, so any loop over
files, text or commands is one `bash` call and codemode just adds prompt. The switch stays **off by default**, and no ADR
is written, because the answer is negative.

The same holds for Main, where the measured answer is 2 turns off against 3 on and a prompt that doubles: its read tools
are queries that return a page, and its conversation already carries every report, its evidence and its status.

Three batching primitives already exist and codemode duplicates the weakest: the model batches independent calls itself
(proved on twelve `edit` calls, twelve image reads and six `read_ticket` calls, each one turn), `bash` batches anything a
shell can express, and the read tools return pages. What is left for a script is a **dependency
chain** deeper than a turn or two, where each call's arguments come from the last result, or results too large to keep in
context where only a digest is needed. Neither experiment had that shape. The tools that would make it common — plugin
Durable tools (MCP, 2nd milestone) and images — are not in the Executor yet. [ADR 0015](../../docs/adr/0015-codemode-stays-off-in-main-and-the-executor.md)
records the answer so the question is not reopened without a new harness run.
