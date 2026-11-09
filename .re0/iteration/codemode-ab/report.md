# codemode in the Executor Session: the A/B

`.scratch/codemode/issues/01`, acceptance 4. Measured 2026-11-10 with `node packages/e2e/eval/codemode/run.ts --yes`.
Raw rows: [codemode-ab.json](codemode-ab.json).

## What ran

Four Tickets a program can check, each in a fresh work directory, the same briefs and the same model in both arms:

| Ticket | Work | Checked by |
|---|---|---|
| `numbers` | `numbers.txt`, 1 to 100 | the file's 100 lines and their first and last values |
| `greet` | `greet.sh` printing `hello, <name>` | running it with `world` and comparing the output |
| `trio` | `a.txt`, `b.txt`, `c.txt` | each file holds its own name |
| `csv` | `data.csv` and `count.txt` | the header, four lines, and `count.txt` = `3` |

Model `opencodex/anthropic2/claude-sonnet-5-5`, thinking level from the settings file, turn cap 30 in both arms. Main was
scripted (create the Ticket, answer the report) so no Main token was spent and the numbers are the Executor's alone.
`executors.builtin.codemode.enabled` off, then on, each arm in its own process and directory. A Ticket counts as
completed only when its verifier passes; the model's own `ready` is not the score.

## Numbers

| Arm | Verified | Turns | Input | Output | Cache read | Cache share | Wall | Cost |
|---|---|---|---|---|---|---|---|---|
| off | 4/4 | 13 | 2 108 | 1 376 | 30 393 | 94% | 29.7 s | $0 |
| on | 4/4 | 12 | 7 717 | 1 316 | 38 537 | 83% | 23.0 s | $0 |

Per Ticket:

| Arm | Ticket | Turns | Input | Output | Cache read | Cache share | Wall |
|---|---|---|---|---|---|---|---|
| off | numbers | 3 | 131 | 306 | 7 016 | 98% | 3.8 s |
| off | greet | 3 | 624 | 310 | 6 582 | 91% | 7.6 s |
| off | trio | 3 | 660 | 360 | 6 584 | 91% | 5.0 s |
| off | csv | 4 | 693 | 400 | 10 211 | 94% | 13.3 s |
| on | numbers | 3 | 5 814 | 264 | 5 691 | 49% | 3.5 s |
| on | greet | 3 | 624 | 322 | 10 948 | 95% | 4.0 s |
| on | trio | 3 | 653 | 382 | 10 950 | 94% | 7.1 s |
| on | csv | 3 | 626 | 348 | 10 948 | 95% | 8.3 s |

## Reading it

**Completion did not move.** 4/4 in both arms, all four verified by their own check. Every Ticket already needed only two
or three tool calls, so there was almost nothing for a script to save.

**Turns moved by one, not more.** 13 → 12. Each Ticket is a short sequence of `bash` calls; codemode folds the sequence
into one call, which is one turn less per Ticket at most, and `csv` (four turns off, three on) is the only one where it
happened. On work with ten or twenty calls the saving would compound; this set cannot show it.

**The prompt got heavier.** Input went 2 108 → 7 717 (+266%) while output barely moved (1 376 → 1 316, −4%). The cause is
the `codemode` extension's own section and tool declarations, which the model receives on every request: the first Ticket
of the on arm shows 5 814 uncached input tokens with a 49% cache share, against 131 tokens for the same Ticket off. The
next three Tickets show 94-95% cache share, so the provider's prompt cache absorbs most of it — the cost is a cold start
per cache window, not per turn. On a workload that keeps its cache warm, the extra prompt is nearly free; on one that
crosses a window often, it is a 73-token-per-request surcharge that no measured saving pays for.

**Wall time and cost are not trustworthy here.** 29.7 s → 23.0 s (−23%) across four Tickets is one API hiccup away from
reversing, and the provider reports `$0` cost for every call, so there is no money number at all. Tokens are the honest
measure.

## Answer

For Tickets of this shape — a handful of shell and file operations — **codemode does not earn a place**: it changes
nothing about completion, saves about one turn in thirteen, and adds a large prompt section that only a warm prompt cache
makes cheap. The switch stays **off by default**; nothing in the product changes.

Where it could still pay is the shape this A/B did not test: one Ticket that makes tens of tool calls (a sweep over many
files, a search-then-read loop), where a script saves most of the round trips and the section is amortized. Testing that
is a separate run with such a fixture, and the same harness takes it unchanged.

The crash, stop and storage findings are in the issue; this file is the A/B only.
