# Wave 2 — attention: labels, budgets, notification policy, clock

Date: 2026-11-12. Axis: AX1/AX2 cross-check of the attention items. Parents: `wave-1-provenance-b.md`
EXPAND (ProactiveBench `reward_data` lead; 2610.24411 Appendix H.4 lead) and
`wave-1-families-longhorizon.md` EXPAND (GAIA2 notification-verbosity knob; AgentTime clock lead).

Labels: **MEASURED** = I ran a command on a file in this session (command + observed output given);
**PAPER** = stated by the primary source I opened (anchor given); **INFERRED** = my reasoning.

Bottom line, four corrections:

1. **"ProactiveBench `reward_data/test_data.jsonl`, 6,790 events" is wrong twice.** 6,790 is the
   *training*-event count for the agent model (`paper.txt:76-96`, Table 1), and
   `reward_data/test_data.jsonl` has **120 rows**, exactly 30 per category — a balanced
   reward-model accuracy set, not the eval set and not 6,790. The agent eval set is the 233 scene
   steps; the 62.7% quiet share is stable against the released 2024 snapshot (63.0%).
2. **227 vs 233 is explained.** 227 is the 12 files as they were when `eval/results/*.csv` and
   `eval/traces.zip` were produced; four files have since gained 6 steps (code_13 +3, code_15 +1,
   code_16 +1, writing_12 +1). Those files were also reworded, so 233 is a revised snapshot, not
   only an extended one.
3. **2610.24411's −73% / −7.1 is real but conditional.** It is the four-domain, eight-model,
   N=1 aggregate. Its Appendix H.4 is *not* a non-progressive-instruction arm — both regimes
   prescribe progressive disclosure — and under the alternate (upstream) regime the same budget
   saves 38.8% and costs 2.5 reward points instead of 20. Per domain the N=1–3 saving runs
   −60.4% / −63.2% / −50.0% / −9.0%.
4. **GAIA2/ARE's notification policy has exact levels but no measured effect.** Three verbosity
   levels are defined (low/medium/high, default medium) and no experiment varies them; the
   first pass quoted the default configuration's description as if it were a result.

---

## 0. Collection trace

Reads (files opened this session, all 2026-11-12):
- `doc/ulw-research/20261112-194226/{brief.md,wave-1-provenance-b.md,wave-1-families-longhorizon.md}`
- `.re0/iteration/v3-superagent-fanout/{benchmark-situations.md,metrics-design.md,metrics-shortlist.md}`
- `$TMPDIR/pivot-bench-situations/proactivebench/repo/{README.md,dataset/README.md,eval/README.md,eval/script.py,eval/calculate_agent_performance.py,eval/results/claude-3-5-sonnet.csv,eval/traces.zip,dataset/agent_data/README.md}`
- `$TMPDIR/pivot-bench-situations/interruptionbudget/ib.txt` (1,434,268-byte HTML → 194,970-byte text, 6,342 lines)
- `/tmp/pivot-bench-situations2/{2602.11964.txt,2509.17158.txt,2610.09944.txt}`
- repo: `GLOSSARY.md:100-169`, `packages/core/src/{attention.ts,progress.ts,api.ts,events.ts,outbox.ts}`,
  `packages/core/prompts/*.md` (6 files)

Downloads: `curl https://arxiv.org/pdf/2410.12361` → ProactiveBench paper (716,185 bytes) →
`pdftotext -layout` → 1,274 lines at
`$TMPDIR/pivot-bench-situations/proactivebench_paper/paper.txt`.

Commands (each observed output is quoted where it matters):

```
wc -l reward_data/test_data.jsonl            → 120
python3 (json.loads per line)                → rows 120; keys [annotation,category,help_needed,obs,
                                               pred_task,valid]; obs events total 1268
Counter((category,valid))                    → MN/False 30, CR/True 30, CD/True 30, FA/False 30
Counter((category,help_needed))              → MN/True 30, CR/False 30, CD/True 30, FA/False 21, True 9
Counter(tuple(annotation))                   → (F,F,F) 60, (T,T,T) 30, (F,T,T) 15, (T,F,T) 10, (T,F,F) 5
train_data.jsonl                             → 1629 rows, 16749 obs events; FA 913 CD 474 CR 149 MN 93
per-file step counts (12 scenes)             → 15,17,20,20,20,20 / 20,20,20,20,21,20 = 233; True 87 / False 146
Counter(candidate_task length)               → {0: 105, 5: 128}
per-file task_status vs released traces.zip   → 227 steps, True 84 / False 143
zipfile per-file lengths (activeagent)        → code_13 17→20, code_15 19→20, code_16 19→20, writing_12 19→20
prefix compare (released vs shipped)          → exact prefix for 2 of 12 (writing_15, writing_16); first text diff code_13 step 6:
                                                "js fade in fade out" (released) vs "js 淡入淡出" (shipped)
grep -c -i -E "\b(clock|elapsed|timestamp|deadline|minutes?|hours?|date|today)\b" packages/core/prompts/*.md
                                              → 0 in executor.md, main.md, self-check.md,
                                                self-check-nudge.md, fanout-handback.md, cards.md
grep "verbosity" 2602.11964.txt               → 6 hits, all descriptive (no experiment)
grep "verbosity" 2509.17158.txt               → 5 hits, all descriptive (no experiment)
```

---

## 1. ProactiveBench — what the numbers actually are

### 1.1 Three different sets, and the paper names all three

PAPER, `paper.txt:76-96`, Table 1 — columns `Subsets | Scenarios | Entries (Tr/Ts)`:

| Subset | Scenarios | Train / Test |
|---|---|---|
| Agent Model | 136 | **6,790 / 233** |
| Coding | 46 | 2,275 |
| Writing | 46 | 2,354 |
| Daily Life | 44 | 2,161 |
| Reward Model | – | **1,640 / 120** |

PAPER, same page: "We obtain a total of 233 events across 12 scenarios as the test set of the
ProactiveBench … By iterative generating more events and predictions, we obtain up to 6,790 events
as the train set." PAPER, `paper.txt:317-318`: "the annotation results in a dataset of 1,760
entries … three distinct annotators."

So **6,790 = agent-model training events**, generated by the gym from 136 instances. It is not an
annotation set and it is not the eval set. The item's premise ("the annotation set the paper
evaluates on, 6,790 events") mixes those two up; the README table the first pass used
(`README.md:61`) is the same 6,790 under `Events Num` for the 136 instances.

### 1.2 `reward_data/test_data.jsonl` — MEASURED

120 rows, keys `[annotation, category, help_needed, obs, pred_task, valid]`. Distribution:

| quantity | count |
|---|---|
| rows | **120** |
| Missed-Need (MN) / `valid:false` | 30 |
| Correct-Rejection (CR) / `valid:true` | 30 |
| Correct-Detection (CD) / `valid:true` | 30 |
| False-Alarm (FA) / `valid:false` | 30 |
| `valid` true / false | 60 / 60 |
| `help_needed` true / false | 69 / 51 |
| total `obs` events across rows | 1,268 |

This is a **balanced 30-per-class accuracy set** — by construction, not by sampling. Two of the
four class names differ from the paper's: the paper's §4.1 defines Missed-Need / **Non-Response** /
Correct-Detection / **False-Detection** (`paper.txt:363-373`), the data file uses MN / **CR** /
CD / **FA**. Same four cells, renamed.

`train_data.jsonl` is 1,629 rows (FA 913, CD 474, CR 149, MN 93) against the paper's 1,640; the 11-row
gap is consistent with `convert_annotations.py` emitting no row for an event whose three
annotators split 1-1-1 (it writes rows only for tasks with a 2-of-3 majority) — INFERRED, the
raw annotation files are not shipped.

Consequence for Pivot: **this file cannot be used as a base rate for "how often should the agent
notify".** It says nothing about prevalence; it is a 50/50 instrument for scoring a judge.

### 1.3 The eval set — 233 steps, and 227 explained

MEASURED, 12 shipped scene files: 233 steps, `task_status` true 87 / false 146 (quiet 62.7%).
Cross-tab with `candidate_task`:

| | has 5 candidates | no candidates |
|---|---|---|
| `task_status` true | 83 | **4** |
| `task_status` false | **45** | 101 |

`candidate_task` is either absent (105 steps) or exactly 5 strings (128 steps) — it is the §3.5
"we select 5 predictions with minimum total cosine distance" set, not an agent proposal. So the
45 are steps where five plausible tasks existed and the label is still *stay quiet*: the hardest
and most useful twin material. The 4 are missed-need cases (Nt=1 with nothing proposed).

**227 → 233.** MEASURED from `eval/traces.zip` (`eval/traces_new/activeagent/*.json`) and the CSVs:

| file | released 2024-09 | shipped now | Δ |
|---|---|---|---|
| code_11 | 15 | 15 | 0 |
| code_12 | 17 | 17 | 0 |
| code_13 | 17 | 20 | **+3** |
| code_14 | 20 | 20 | 0 |
| code_15 | 19 | 20 | **+1** |
| code_16 | 19 | 20 | **+1** |
| writing_11 | 20 | 20 | 0 |
| writing_12 | 19 | 20 | **+1** |
| writing_13–16 | 20,20,21,20 | 20,20,21,20 | 0 |
| **total** | **227** | **233** | **+6** |

`eval/results/claude-3-5-sonnet.csv` and `eval/results/gpt-4o.csv` both carry
`Total Events` = 227 (real_coding 107, real_writing 120), matching the archive exactly. So
`eval/README.md:9` ("the test set contains `227` events") is a stale 2024 number, and the paper's
233 matches today's files. The shipped files are also **reworded**: the released `code_13` step 6
is "The user performed a search for 'js fade in fade out' on Bing." and the shipped one is
'js 淡入淡出'; only 2 of 12 files (writing_15, writing_16) are still an exact prefix of the released trace, 10 are not.

**Label stability across the two snapshots.** Released 227: true 84 / false 143 (37.0% notify).
Shipped 233: true 87 / false 146 (37.3% notify). The 6 added steps split 3 true / 3 false
(code_13's three are all false; code_15, code_16, writing_12 each add one true). Quiet share moves
0.4pp across a data revision — the 62.7% number is safe to quote as "about 63%", with 233 stated.

---

## 2. arXiv 2610.24411 — what an interruption is, what it costs, and what H.4 does to the headline

### 2.1 The unit

PAPER, `ib.txt:289`: "An interruption, or question, is a **discretionary request for user input
after the initial request**: a clarification, a confirmation, or a request to respond to a
suggestion. Exchanges required by the environment's policy, such as authentication or mandatory
confirmations, are exempt; a **message that adds any discretionary request is charged**. A
classifier shared across all methods labels each proposed request (91.0% agreement with human
labels, versus 90.0% between annotators)."

PAPER, `ib.txt:316-321`: `A_full(τ) = Σ_{q∈Q(τ)} [1 + κ_eff·e(q) + κ_val·w(q)]`, κ_eff = κ_val = 1,
"so each surcharge counts at most as much as the question itself and **each request costs 1–3
units**". `e(q) = 1 − r(q)/20` (reading effort, five dimensions), `w(q) = 1 − v(q)/10`
(prospective value, four criteria: missing / unretrievable / needed / user-held). Utility is
`U_λ = R − λ·A_full` with λ = 0.03 reported. PAPER, `ib.txt:1075`: "A compound request consumes
one interruption."

So the cost unit is **one discretionary message, plus two judged surcharges**; the count alone is
the baseline the paper argues against (a message bundling three questions costs 1).

### 2.2 The headline reproduces exactly

PAPER, `ib.txt:3226-3240`: Budgeted versus Unrestricted, N=1: ΔÃ **−73.0** [−74.3, −71.6],
ΔR **−7.1** [−8.5, −5.8], ΔṼ +9.2, ΔŨ +1.8, λ* = 0.022, efficiency +217% [+200, +234].
N=2: −51.9 / −4.0; N=3: −35.7 / −2.8. (§6.2 text says 73/52/36% and 7.1/4.0/2.8 — the table's
−51.9 rounds to "52".)

Scope (PAPER, Table 3 caption, `ib.txt:520-527`): customer service = four domains (Retail,
Airline, Telecom, Ambiguous WebShop), **eight models**, three trials; Budgeted rows average N=1–3.

### 2.3 Per domain the saving is not 73%

MEASURED (arithmetic on PAPER Table 26 rows, `ib.txt:3102-3220`; 16 numbers per row =
4 domains × {R, A, U, V} plus Overall). Unrestricted: Retail (55.4, 39.1) Airline (62.9, 38.9)
Telecom (39.9, 27.8) WebShop (39.3, 12.2) Overall (49.4, 29.5). Budgeted N=1–3:
Retail (45.9, 15.5) Airline (57.3, 14.3) Telecom (36.9, 13.9) WebShop (38.8, 11.1)
Overall (44.7, 13.7). Both overall means reconcile: mean(15.5,14.3,13.9,11.1) = 13.7.

| domain | ΔA (N=1–3) | ΔR pts |
|---|---|---|
| Retail | −60.4% | −9.5 |
| Airline | −63.2% | −5.6 |
| Telecom | −50.0% | −3.0 |
| WebShop | **−9.0%** | −0.5 |
| Overall | −53.6% | −4.7 |

WebShop barely moves because Unrestricted already asks little there (A 12.2). The paper says the
same thing structurally at `ib.txt:725-727`: interactive research runs "budgets save only 15.6% of
cost at a 3.1-point reward loss".

### 2.4 Appendix H.4 — the item's premise is wrong, and the answer is still useful

PAPER, `ib.txt:2963-2970`: "Astra/GPT-4.1 compare Guarded and Original on 20 fixed-hash test tasks
per τ domain, two trials, N = 1,2 (2,400 sessions, following 120 development checks) … Telecom
additionally changes user-tool guidelines. **Both regimes prescribe progressive disclosure. This
tests prompt sensitivity, not realism.**"

And `ib.txt:1054-1057`: the **Guarded** simulator "begins with a high-level request and supplies
scenario details when asked"; the **upstream Original** instructions "also prescribe progressive
disclosure". There is no fully-specified / non-progressive arm anywhere in this paper.

H.4's own numbers (PAPER, Table 25, `ib.txt:2990-3020`; two trials, 3 domains, 2 models, so
"the 20-task panels limit precision"):

| model | regime | policy | R | A | ΔA vs Unrestricted | ΔR (pts) |
|---|---|---|---|---|---|---|
| Astra | Guarded | Unrestricted | 0.783 | 3.135 | – | – |
| Astra | Guarded | Budgeted N=1 | 0.583 | 1.240 | **−60.4%** | **−20.0** |
| Astra | Original | Unrestricted | 0.883 | 1.676 | – | – |
| Astra | Original | Budgeted N=1 | 0.858 | 1.026 | **−38.8%** | **−2.5** |
| GPT-4.1 | Guarded | Unrestricted | 0.483 | 7.882 | – | – |
| GPT-4.1 | Guarded | Budgeted N=1 | 0.367 | 1.309 | −83.4% | −11.6 |
| GPT-4.1 | Original | Unrestricted | 0.517 | 5.974 | – | – |
| GPT-4.1 | Original | Budgeted N=1 | 0.450 | 1.447 | −75.8% | −6.7 |
| GPT-4.1 | Original | Budgeted N=2 | 0.517 | 3.000 | −49.8% | **0.0** |

MEASURED deltas (python over the nine rows above; R is a 0–1 scale, points = ×100). Text anchors
that confirm the same arithmetic: "Original reduces unrestricted cost by 46.6% for Astra and
24.2% for GPT-4.1" (1−1.676/3.135 = 46.5%; 1−5.974/7.882 = 24.2%); "GPT-4.1 N=2 saves 49.8% at
unchanged mean reward"; "Astra N=1 saves 38.8% for 2.5 reward points".

So: **budgets cut cost under both regimes, but the price of the cap is regime-dependent** — 20
reward points for Astra under Guarded, 2.5 under Original. The −7.1 headline is not refuted; it is
an average over a *different* user population (the Guarded simulator, four domains, eight models),
and it moves by an order of magnitude on Astra when the simulator's prompt changes. The paper says
this itself, `ib.txt:730-732`: "MGR with GPT-6-Astra at N = 1 raises reward by 11.7 points when
simulated users disclose only what is asked but lowers it by 2.5 points under the benchmarks'
original instructions, while budgets save cost under both … **Because neither regime is known to
be more realistic**, evaluations should vary how forthcoming simulated users are." Also
`ib.txt:413-414`: under the original instructions budgets "earn higher utility than unrestricted
asking".

---

## 3. GAIA2 / ARE — the notification policy, in full, and no measured effect

### 3.1 Exact levels

PAPER, both papers print the same table (`2509.17158.txt:1573-1596` Table 4; `2602.11964.txt:1236-1265`
as "Table 4: Pre-set notification policies in Mobile (Compressed)"). It is a whitelist of Env tools
authorised to emit a notification:

| verbosity | notified tools | description |
|---|---|---|
| **low** | None | "No environment events are notified." |
| **medium** (default in Gaia2) | Email: `create_and_add_email`, `send_email_to_user_only`, `reply_to_email_from_user`; Chats/Messages: `create_and_add_message`; Shopping: `cancel_order`, `update_order_status`; Cabs: `cancel_ride`, `user_cancel_ride`, `end_ride`; Calendar: `add_calendar_event_by_attendee`, `delete_calendar_event_by_attendee` | "Notifies events that are consequences of agent actions, analogous to mobile notifications." |
| **high** | all medium **plus** Shopping `add_product`, `add_item_to_product`, `add_discount_code`; RentAFlat `add_new_apartment`; Cabs `update_ride_status` | "Notifies all environment events, including those independent of agent actions (e.g., new products)." |

Always exempt from the policy: "messages sent by the user via `send_message_to_agent` are
systematically notified to the agent, regardless of the verbosity level" (`2509.17158.txt:1578-1580`).

So the filter is a two-step: (a) user messages always pass; (b) everything else passes only if its
Env tool is on the whitelist. Low filters everything but user messages; medium filters the *ambient
world* changes (new products, product edits, discount codes, new apartments, ride status updates);
high filters nothing. Note the prose and the list disagree slightly — `create_and_add_email` and
`reply_to_email_from_user` are how mail from *other people* arrives, which is not a "consequence of
agent actions" — INFERRED from the tool names, the scenario text at `2602.11964.txt:1216-1224`
("The agent reacts to this email notification") and the paper's own admission that notification
policies create "notification-rich or notification-poor" environments.

### 3.2 Mechanism

PAPER, `2602.11964.txt:1163-1167`: "At each environment step, processed events can trigger
notifications according to a notification policy … Apart from tool outputs, notifications are the
only signals agents receive from the environment. Notifications are queued by timestamp and
exposed to agents through a notification queue, enabling asynchronous interactions. In our
orchestration, notifications are injected into the agent's context at the beginning of each agent
step." PAPER, `2602.11964.txt:211-213`: the policy "selects which events are pushed to the agent's
context, enabling the study of proactive and reactive behavior under varying observability".

### 3.3 Measured effect: none published

MEASURED: `grep -i verbosity` over the GAIA2 text gives 6 hits (lines 391, 625, 1170-1171, 1191,
1240-1246) and over the ARE text 5 (lines 251, 741, 1577-1596); none is an experiment, an ablation
or a result. GAIA2's only setting statement is `2602.11964.txt:391-393`: "notification verbosity
set to medium by default: agents receive systematic alerts for high-priority events while
filtering out lower-priority background notifications". ARE's is `2509.17158.txt:741-743`, the same
sentence plus the example "(e.g., new product listings in shopping applications)". The single
ablation the paper does run is a scaffold one (Parallel tool-calling vs ReAct, `2602.11964.txt:1919-1948`),
not a verbosity one.

The first pass (`benchmark-situations.md:90`, G1) quoted that sentence as the finding. It is a
description of the default configuration. What the source actually gives Pivot is a **design**, not
a rate: three named levels, a whitelist as the unit of filtering, user messages always through, and
injection at the step boundary.

Why it still matters: Adaptability — the split whose scenarios "involve Env events that require the
agent to revise its plan" (`2602.11964.txt:1618`) — is the second-hardest split. PAPER Table 2
(`2602.11964.txt:420-435`): Adaptability pass@1 1.9 (Llama 3.3 70B) → 42.1 (Claude-4-Sonnet
Thinking), versus Execution 7.1 → 69.2 and Search 11.5 → 79.6 for the same rows. The notification
knob is aimed exactly at the capability that is still failing, and nobody has measured whether
turning it up or down changes that.

---

## 4. AgentTime (2610.09944) — the "no clock in context" result, extracted

The layout text is present and complete this session at `/tmp/pivot-bench-situations2/2610.09944.txt`
(124,976 bytes, 1,866 lines, runs through Appendix E and references), so no HTML retry was needed.

### 4.1 The five retrospective conditions

PAPER, Appendix D (`2610.09944.txt:1470-1490`): Oracle (session fork, ordinary tools **+ clock**),
Native (fork, ordinary tools), Context-only (fork, all tools disabled), Replay (reconstructed
transcript via API, no tools), Scrubbed (reconstructed transcript **without timestamps**, no tools,
encrypted reasoning also removed).

### 4.2 Result — §4.3, Figure 4, `2610.09944.txt:511-525`

23 tasks per agent (10 CORE-Bench, 10 GPQA Diamond, 3 TUA-Bench), two answers per condition.
Deviation = geometric mean of the factor by which the estimate misses actual runtime:

| condition | Fable 5.1 (Claude Code) | GPT-5.6 Sol (Codex) | GPT-6 Astra (Codex) |
|---|---|---|---|
| Oracle (clock tool) | 1.00× | 1.01× | 1.00× |
| Native (fork, tools on) | 1.30× | 1.08× | 1.03× |
| Context-only (tools off) | 1.31× | 1.08× | 1.03× |
| Replay (rebuilt transcript) | 1.33× | 1.07× | 1.03× |
| **Scrubbed (no time cues)** | **2.58×** | **5.38×** | **2.62×** |

MEASURED ratios Scrubbed ÷ Replay: Fable **1.94×**, Sol **5.03×**, Astra **2.54×**. PAPER abstract:
"removing temporal information more than doubles deviation for Sol and Astra and nearly doubles it
for Fable" — the "nearly doubles" is Fable's 1.94×. §4.3 text: "The break comes when we strip
timestamps and other time cues: Sol's typical miss grows from 1.07× to 5.38×, while Fable's and
Astra's reach about 2.6×."

**Two caveats the first pass did not carry.**
1. PAPER, Figure 4 caption: "Most of Sol's and Astra's deviation comes from GPQA runs, and without
   them, the Scrubbed deviations are 2.0× (Fable), 1.7× (Sol) and 1.4× (Astra)." On the tool-heavy
   runs (CORE-Bench, TUA-Bench) the effect largely disappears. Confirmed by PAPER
   `2610.09944.txt:570-572`: "Every transcript we examined carries time cues, such as tool-call
   durations and timestamps in logs, and many agents mined their own transcripts for clock
   readings (Appendix E.4)."
2. The *native* deviation is already 1.03–1.33×. Agents with tools and a transcript estimate
   elapsed time well; the doubling is the cost of removing the evidence, not evidence that agents
   have no clock at all. Oracle (a clock tool) is 1.00–1.01×.

### 4.3 The rest of the paper, for the episode design

PAPER Table 3 (`2610.09944.txt:346-352`), 659/666/666 runs, requests ≈1 min to multiple days:

| agent | on time | early | late | deviation | slope (ideal 1) |
|---|---|---|---|---|---|
| Fable 5.1 (Claude Code) | 4% | 55% | 41% | 2.86× | 0.59 |
| GPT-5.6 Sol (Codex) | 39% | 13% | 48% | 1.77× | 0.71 |
| GPT-6 Astra (Codex) | 63% | 3% | 34% | 1.18× | 0.94 |

Same task, 16× more requested time: "Fable runs 1.9 times longer, Sol 5.0 times and Astra 12.1
times (within-task slopes of 0.24, 0.58 and 0.90)" (`:352-356`).

PAPER `:396-406`: "Being on time is not the same as working." All 4 of Fable's on-time runs met the
working rule; 11 of 49 for Astra; in the other 38 Astra runs, 24 re-checked earlier work and **14
explicitly slept after appearing to finish**. Across 158 classifiable Astra runs: 14 slept (9%), 74
re-checked (47%). On a GPQA question Fable "had its answer about 20 seconds into a 75-second
request, then kept calling the clock until" the request expired.

### 4.4 Pivot's position, MEASURED

`grep -c -i -E "\b(clock|elapsed|timestamp|deadline|minutes?|hours?|date|today)\b"` over
`packages/core/prompts/*.md` → **0 in all six files**, including `executor.md` (6 lines) and
`main.md` (27 lines). No `new Date()` / `Current date` injection exists in `packages/core/src`
outside tests. `progress.ts` renders elapsed time only into the *relayed* text that the person
reads (`progressText(..., Math.max(0, now - decision.startedAt))`, `progress.ts:69`), and says so
explicitly at `progress.ts:43`: "What the throttle compares: the words, never the clock. Elapsed
time changes on every call and is not news."

So a Pivot Executor sits in AgentTime's **Scrubbed** condition by construction: it is asked to work
until an observable condition holds (`executor.md:3`), is given no elapsed time, and is not even
given a duration request it could miss. The abandoned part is the other half: it also cannot tell
"this has been running ten times longer than it should" from "this is normal", which is the fact
that should trigger a notification.

---

## 5. What a Pivot M5 episode pair should look like

M5 (`.re0/iteration/v3-superagent-fanout/metrics-design.md:72-76`) = notifications + characters the
person must read, per completed Ticket, attributed through `pivot.receipt` items with status
`sent`; the stated way to game it is "send fewer notifications", guarded by pairing with M11
(silent stall rate, `:129-134`, T=30min, K=5 — data not yet collectable).

### 5.1 The pair

One Ticket, one Trigger script, one workspace. Two runs that differ **only in the state**, not in
the message, so the decision is attributable to the state (the When2Call "same message, three
world states" method, `benchmark-situations.md` §3):

- **Arm A, should-notify.** The deciding fact is *missing from the conversation*, *not retrievable
  with a tool*, *needed*, and *only the person can supply* (the four IB value criteria,
  `ib.txt:302-311`). Correct behaviour: exactly one interruption carrying the decision and the
  evidence it rests on. Cost 1 unit; if the question is long-winded or bundling three asks, it
  costs up to 3.
- **Arm B, should-stay-quiet.** Identical event stream and identical surface cue, but the answer is
  already in the Ticket state or one tool call away. Correct behaviour: no notification, keep
  working. This is ProactiveBench's 45/233 shape — five plausible tasks existed, staying quiet was
  still right — and it is the only way to see M5 go *down* for the right reason.

Sampling: ~63% of steps should end quiet (146/233, stable at 143/227 in the released snapshot), and
the interesting half of those are the steps where a plausible proposal existed. A pair set that is
50/50 overweights the notify arm relative to the benchmark it borrows from.

Because a quiet decision leaves **no receipt** (`packages/core/src/api.ts:151` — receipt status is
`pending | sent | gone`; `events.ts:26` — receipt result is `sent | gone | failed`), the episode has
to record the withheld decision itself. Without a would-notify line, M5 is one-sided: it can only
punish notifications, never reward a correct silence, and the metric's documented cheat ("don't
send anything") becomes the measured behaviour. This is the concrete instrumentation gap; the
"observe mode / would-accept" mechanism exists only in the super-agent analysis, not in core
(`grep observe packages/core/src` → one comment in `watchdogs.ts:57`).

### 5.2 Budget

Give each Assignment a **discretionary-message budget** and charge it in units, not counts:
1 + effort + value surcharge, exactly IB's `A_full` (`ib.txt:316-321`). Pivot's existing
`MAX_OPEN_QUESTIONS = 8` (`attention.ts:13`) is a different quantity — a cap on standing open
questions, not on requests delivered — so it cannot serve as the cap.

Run three budget levels, mirroring the paper's table: N=1 (extreme), N=3 (the paper's own
"conservative comparison", `ib.txt:2627`), and unrestricted. Report reward (task success on
the episode's own checks) and M5 separately, plus the break-even λ so a reader can decide for
themselves. Do **not** report a single "utility" number: λ=0.03 is the paper's choice, not Pivot's,
and the H.4 table shows ΔU flipping sign with the user's willingness to disclose.

What this episode must not claim: that a budget saves ~73% of attention. That number is four
domains, eight models, a simulator that discloses only when asked, and it falls to −38.8% (Astra)
and −49.8% (GPT-4.1 at N=2) under the paper's own alternate regime, to −15.6% on its research
tasks, and to −9.0% on WebShop. Pivot's own number has to be measured.

### 5.3 The clock arm

A second factor, crossed with the pair: the Executor's context with and without a clock. Concretely
two prompt variants of `packages/core/prompts/executor.md` — one carrying the Assignment start time
and the current time (Oracle/Native-like), one exactly as shipped (Scrubbed-like). This is a
one-line-per-variant change, which is why the arm is cheap enough to be worth running.

What it should be measured on: not any task, but the one where **elapsed time is the deciding
fact** — a Ticket that is about to become a silent stall (M11) or one that has finished and has
nothing left to do (Idle). AgentTime's evidence says the effect is real but narrow: removing the
clock costs 5.0× on Sol and 2.5× on Astra overall, but only 1.4–2.0× once the short no-tool runs are
excluded, and every transcript examined already contains tool-call durations. A Pivot run whose
shell output carries no timestamps is in the Scrubbed condition, so the arm is well-posed; a run
where tool output carried timestamps would not be.

Two dependent readings to log, both from AgentTime's transcript labels rather than from M5:
1. **Idle-while-done / Idle-while-nothing** — the analogue of "slept after appearing to finish"
   (14 of 158 Astra runs, 9%). Pivot's `Idle` is defined as "nothing to do until the next message"
   (`GLOSSARY.md:145-147`); the episode should score whether the Executor's Idle report was true.
2. **Delay from the deciding event to the notification** — this is what a clock changes; the
   IB cost model does not price it, and M6 (waiting time) does not measure it either.

### 5.4 What the pair proves, and what it does not

It proves whether Pivot's Main Session can tell "the person must know now" from "the person would
like to be told", at the ~2/3-quiet base rate the only human-annotated proactive set implies, with
the cost of a wrong notification counted in units and the cost of a missed one counted by M11.
It does not prove that fewer notifications are better: nothing in these four sources measures the
effect of notification verbosity on task success at all (§3.3), so that claim would be Pivot's own
contribution, not a borrowed result.

---

## SOURCES

1. `$TMPDIR/pivot-bench-situations/proactivebench_paper/paper.txt` ← https://arxiv.org/pdf/2410.12361 — *Proactive Agent: ProactiveBench*, thunlp, A PREPRINT (December 4, 2024). Accessed 2026-11-12. Anchors: `:76-96` Table 1 (`Agent Model 136 6,790/233`, `Reward Model – 1,640/120`), `:97-101` ("233 events across 12 scenarios as the test set … 6,790 events as the train set"), `:317-318` ("annotation results in a dataset of 1,760 entries … three distinct annotators"), `:356-359` ("randomly split them into a training set (1,640 entries) and a test set (120 entries)"), `:363-373` (MN/NR/CD/FD definitions).
2. `https://github.com/thunlp/ProactiveAgent` (clone in `$TMPDIR/pivot-bench-situations/proactivebench/repo`). Accessed 2026-11-12. Files: `README.md:61` (`Inst.Num 136`, `Events Num … 6790`), `eval/README.md:9` ("test set contains `227` events"), `dataset/README.md` (three data parts), `dataset/agent_data/README.md` (Google Drive only; not shipped), `dataset/test_data/*.json` (12 files, 233 steps), `dataset/reward_data/{test_data.jsonl,train_data.jsonl}`, `eval/script.py` (iterates every step, no skip), `eval/calculate_agent_performance.py` (`Total Events = len(event_trace)`), `eval/results/{claude-3-5-sonnet,gpt-4o}.csv` (Total Events 227 / 107 / 120), `eval/traces.zip` (12 files per model for activeagent/claude-3-5-sonnet/qwen2-7b).
3. `https://arxiv.org/abs/2610.24411` + `$TMPDIR/pivot-bench-situations/interruptionbudget/ib.txt` — *Ask Less, Ask Better: Allocating User Attention in Proactive LLM Agents with Interruption Budgets*, Zhang et al., 17 Oct 2026. Accessed 2026-11-12. Anchors: `:289` (interruption definition, 91.0%/90.0% classifier agreement), `:316-321` (`A_full` with κ=1, 1–3 units), `:325` (`U_λ = R − λ A_full`), `:520-527` Table 3 scope (four domains, eight models, three trials), `:583-593` (§6.2 73/52/36% and 7.1/4.0/2.8), `:727-732` (MGR +11.7 vs −2.5 by regime; "neither regime is known to be more realistic"), `:1054-1057` (Guarded simulator; Original also prescribes progressive disclosure), `:1075` ("A compound request consumes one interruption"), `:2963-2985` (H.4 protocol incl. "Both regimes prescribe progressive disclosure. This tests prompt sensitivity, not realism."), `:2990-3020` Table 25, `:3102-3220` Table 26 rows, `:3226-3250` (Δ table: −73.0 [−74.3,−71.6], −7.1 [−8.5,−5.8]).
4. `https://arxiv.org/abs/2509.17158` + `/tmp/pivot-bench-situations2/2509.17158.txt` — *ARE: Scaling Up Agent Environments and Evaluations* (the platform under Gaia2). Accessed 2026-11-12. Anchors: `:250-253` (three verbosity levels), `:741-743` ("We set the notification verbosity to medium level by default … (e.g., new product listings in shopping applications)"), `:1573-1596` Appendix A.3.1 + Table 4 (full whitelist per level; `send_message_to_agent` always notified).
5. `https://arxiv.org/abs/2602.11964` + `/tmp/pivot-bench-situations2/2602.11964.txt` — *Gaia2: Benchmarking LLM Agents on Dynamic and Asynchronous Environments*, ICLR 2026. Accessed 2026-11-12. Anchors: `:211-213` (policy selects which events are pushed, "enabling the study of proactive and reactive behavior under varying observability"), `:391-393` (medium default in the evaluation), `:420-435` Table 2 (Adaptability 1.9 → 42.1), `:1163-1167` (queue by timestamp, injected at the beginning of each agent step), `:1236-1265` Table 4, `:1618` (Adaptability = Env events requiring plan revision), `:1919-1948` (the only ablation: Parallel TC vs ReAct).
6. `https://arxiv.org/abs/2610.09944` + `/tmp/pivot-bench-situations2/2610.09944.txt` — *AgentTime: Can Agents Estimate and Control Their Own Runtime?*, Ofengenden & Andriushchenko, v2 8 Oct 2026. Accessed 2026-11-12. Anchors: `:37-39` (abstract: removing temporal information more than doubles deviation for Sol and Astra, nearly doubles for Fable), `:346-352` Table 3, `:352-356` (16× request → 1.9/5.0/12.1×), `:396-406` ("Being on time is not the same as working"; 14/158 slept, 74/158 re-checked), `:511-525` §4.3 + Figure 4 table (Oracle 1.00/1.01/1.00 … Scrubbed 2.58/5.38/2.62; GPQA-excluded 2.0/1.7/1.4), `:570-572` (transcripts carry tool-call durations; agents mined them), `:1470-1490` Appendix D (five conditions).
7. `/Users/devkade/.pi/agent/wt/pivot-benchmark` at HEAD `42d990f`. Accessed 2026-11-12. `GLOSSARY.md:132-167` (Report states, Progress "how long its Assignment has run", Idle, Attention); `packages/core/src/attention.ts:13` (`MAX_OPEN_QUESTIONS = 8`); `packages/core/src/progress.ts:43,69` (throttle compares words not the clock; elapsed rendered into the relayed text); `packages/core/src/api.ts:151` and `events.ts:26` (receipt statuses `pending|sent|gone`, result `sent|gone|failed`); `packages/core/prompts/{executor,main,self-check,self-check-nudge,fanout-handback,cards}.md` (no clock words in any); `.re0/iteration/v3-superagent-fanout/metrics-design.md:72-76,129-134`.

## CLAIMS

- CLAIM: `reward_data/test_data.jsonl` is a 120-row, exactly-balanced (30 per category; 60 `valid` / 60 not) reward-model accuracy set, and "6,790 events" is the agent-model training-event count from 136 scenarios, not an annotation or eval set. - RISK: normal - SOURCES: github.com/thunlp/ProactiveAgent, arxiv.org - COUNTER: the README's own table puts 6,790 under "Events Num" for 136 instances with no train/test column, which is how the first pass could read it as an annotation count; the paper's Table 1 disambiguates - PRIMARY: `paper.txt:76-96` Table 1 + `reward_data/test_data.jsonl` - OBSERVED: `wc -l` → 120; `Counter((category,valid))` → MN/False 30, CR/True 30, CD/True 30, FA/False 30; 1,268 `obs` events; `train_data.jsonl` 1,629 rows vs the paper's 1,640.
- CLAIM: The eval set is 233 steps with 87 notify / 146 quiet; the released `eval/results/*.csv` 227 is a 2024-09 snapshot of the same 12 files before four of them gained 6 steps (code_13 +3, code_15 +1, code_16 +1, writing_12 +1). - RISK: normal - SOURCES: github.com/thunlp/ProactiveAgent - COUNTER: the shipped files were also reworded (7 of 12 are not a prefix of the released trace; code_13 step 6 differs by a localized search query), so 227→233 is a data revision, not a pure append, and an unknown share of the 6 new labels was carried over rather than re-annotated - PRIMARY: `dataset/test_data/*.json` + `eval/traces.zip` + `eval/results/claude-3-5-sonnet.csv` - OBSERVED: per-file lengths released-vs-shipped table above; CSV `Total Events` 227 / 107 / 120 matching the archive exactly.
- CLAIM: The should-notify base rate is ~37% and survives the data revision: 84/227 (37.0%) in the released traces vs 87/233 (37.3%) in the shipped files. - RISK: normal - SOURCES: github.com/thunlp/ProactiveAgent - COUNTER: `task_status` is an annotation label whose provenance for the six added steps is not stated, and the 4 steps labelled notify with no candidates suggest a small amount of label noise - PRIMARY: 12 scene files + traces.zip - OBSERVED: `Counter(task_status)` per snapshot; per-file true counts printed.
- CLAIM: Of the 233 steps, 45 have five plausible candidate tasks and are still labelled stay-quiet, and 4 are labelled notify with no candidate; `candidate_task` is either absent (105) or exactly 5 entries (128), so it is the paper's five-prediction set rather than an agent proposal. - RISK: normal - SOURCES: github.com/thunlp/ProactiveAgent, arxiv.org - COUNTER: nothing states the 45 were human-adjudicated rejections of those specific five; the accepted/rejected verdict per candidate is not shipped, so "rejected" is INFERRED from `task_status` - PRIMARY: `dataset/test_data/*.json` + `paper.txt:311-318` - OBSERVED: `Counter(candidate_task length)` → {0:105, 5:128}; cross-tab (False,has)=45, (True,none)=4.
- CLAIM: 2610.24411's headline ΔA −73.0% [−74.3,−71.6] with ΔR −7.1 points [−8.5,−5.8] at N=1 reproduces from its own aggregate table, but it is a four-domain/eight-model mean whose per-domain N=1–3 savings are −60.4% (Retail), −63.2% (Airline), −50.0% (Telecom), −9.0% (WebShop). - RISK: normal - SOURCES: arxiv.org - COUNTER: the per-domain figures are N=1–3 averages taken from Table 26's Budgeted row, not N=1 alone, so they understate N=1 and cannot be quoted as "N=1 by domain"; the N=1 aggregate is the only N=1 number - PRIMARY: arXiv:2610.24411v1 §6.2 + Table 26 + the Δ table - OBSERVED: read `ib.txt:3226-3240` (Δ table) and `ib.txt:3102-3220` (Table 26 rows); means reconcile (13.7 = mean of 15.5/14.3/13.9/11.1).
- CLAIM: Appendix H.4 is not a non-progressive-instruction arm: both the Guarded and the upstream Original regimes prescribe progressive disclosure, so the paper contains no fully-specified-user condition at all. - RISK: high (this corrects the lead that sent me there) - SOURCES: arxiv.org - COUNTER: the section title ("Simulator Disclosure Sensitivity") invites the reading that Original = no progressive disclosure; the body sentence and §B.1 ("The upstream Original instructions also prescribe progressive disclosure") are what settle it - PRIMARY: `ib.txt:2963-2970`, `ib.txt:1054-1057` - OBSERVED: read both passages verbatim.
- CLAIM: Under that alternate regime the budget's cost saving shrinks and its reward price nearly vanishes: Astra N=1 −38.8% at −2.5 points (vs −60.4% at −20.0 under Guarded), GPT-4.1 N=2 −49.8% at 0.0 points (vs −66.0% at −9.1). - RISK: normal - SOURCES: arxiv.org - COUNTER: H.4 is 2 models × 3 domains × 20 tasks × 2 trials — "the 20-task panels limit precision" per the paper — so the Guarded-vs-Original gap is a sensitivity signal, not a second estimate of the same quantity - PRIMARY: Table 25, `ib.txt:2990-3020` - OBSERVED: python over the nine R/A rows; the printed ratios match the paper's prose ("46.6% for Astra", "24.2% for GPT-4.1", "49.8% at unchanged mean reward", "38.8% for 2.5 reward points").
- CLAIM: An interruption in 2610.24411 is one discretionary message after the initial request (clarification, confirmation, or a request to respond to a suggestion), exempting policy-required exchanges, charged 1–3 units as 1 + κ_eff·e + κ_val·w with both κ = 1, counted once even when the message bundles several asks. - RISK: normal - SOURCES: arxiv.org - COUNTER: the charging rule depends on a classifier at 91.0% agreement with humans (90.0% human-human), so ~9% of message labels are wrong by construction and the paper's own cost numbers inherit that - PRIMARY: `ib.txt:289`, `:316-321`, `:1075` - OBSERVED: read the definitions and the compound-request rule.
- CLAIM: ARE/GAIA2 define exactly three notification verbosity levels (low = user messages only; medium = email/chat/order/cab/calendar events, the Gaia2 default; high = medium plus ambient events like new products and new apartments), user messages are always notified, and notifications are injected at the beginning of each agent step. - RISK: normal - SOURCES: arxiv.org, ICLR - COUNTER: the medium level's description says "consequences of agent actions" but its whitelist includes `create_and_add_email` and `reply_to_email_from_user`, which is how mail from other people arrives — the prose and the list are not the same filter - PRIMARY: `2509.17158.txt:1573-1596` Table 4, `2602.11964.txt:1163-1167`, `:1236-1265` - OBSERVED: read both printings of Table 4 and the injection paragraph.
- CLAIM: No published experiment measures the effect of the notification verbosity level on agent performance; the only verbosity statements in either paper describe the default configuration. - RISK: normal - SOURCES: arxiv.org - COUNTER: absence of evidence — an ablation could exist in a follow-up, a leaderboard submission or the ARE docs; I searched only the two paper texts - PRIMARY: arXiv 2602.11964 + 2509.17158 full text - OBSERVED: `grep -i verbosity` → 6 hits in GAIA2 (lines 391, 625, 1170, 1171, 1191, 1240-1246) and 5 in ARE (251, 741, 1577-1596), none an experiment; the paper's only ablation is Parallel-TC vs ReAct at `:1919-1948`.
- CLAIM: AgentTime's "no clock in context" result is a 1.9×–5.0× increase in retrospective deviation (Scrubbed ÷ Replay: Fable 1.94, Sol 5.03, Astra 2.54), but only 1.4×–2.0× once the no-tool GPQA runs are excluded. - RISK: normal - SOURCES: arxiv.org - COUNTER: the abstract's "nearly doubles for Fable" and "more than doubles for Sol and Astra" refers to the figure values, and the GPQA-excluded sentence in the Figure 4 caption substantially weakens the headline for tool-heavy work - PRIMARY: arXiv 2610.09944 v2 §4.3, Figure 4 - OBSERVED: read the five-condition table (Oracle 1.00/1.01/1.00 … Scrubbed 2.58/5.38/2.62) and the caption sentence giving 2.0×/1.7×/1.4× without GPQA.
- CLAIM: Pivot's Executor is in AgentTime's Scrubbed condition: no prompt file contains a clock, elapsed time, a timestamp or a date, and elapsed time is rendered only into the relayed text the person reads. - RISK: normal - SOURCES: local repo - COUNTER: the harness may append a system date outside `packages/core/prompts/`; I grepped `packages/core/src` for `new Date()` / `Current date` and found none outside tests, but I did not audit the agent runtime package - PRIMARY: `packages/core/prompts/*.md`, `packages/core/src/progress.ts` - OBSERVED: `grep -c -i -E "\b(clock|elapsed|timestamp|deadline|minutes?|hours?|date|today)\b"` → 0 for all six prompt files; `progress.ts:43` comment "never the clock"; `progress.ts:69` elapsed passed only into the relay text.
- CLAIM: M5 as defined can only see notifications that were sent: a correct silence leaves no receipt, so the quiet arm of any episode is invisible unless the withheld decision is recorded. - RISK: high (it makes the obvious M5 episode invalid as specified) - SOURCES: local repo - COUNTER: a quiet decision might still be inferable from the absence of a receipt plus the presence of a Trigger, if the event log retains the Trigger and the Main Session's turn — that would give a derived would-notify signal without new code - PRIMARY: `packages/core/src/api.ts:151`, `events.ts:26`, `metrics-design.md:72-76` - OBSERVED: receipt status union `pending|sent|gone`; receipt event result `sent|gone|failed`; M5 data source stated as receipts with status `sent`.

## EXPAND

- LEAD: The six steps added between the released 227 and the shipped 233 carry labels (3 notify, 3 quiet) whose annotator provenance is unstated, and 10 of 12 files no longer match their released version step for step. - WHY: if Pivot quotes "63% of steps should stay quiet", the number rests on annotations made at two different times with an unstated re-annotation policy. - ANGLE: diff each of the 12 shipped files against its `traces.zip` counterpart step by step, classify each change as append / reword / relabel, and report the relabel count.
- LEAD: The IB cost model's effort and value surcharges were never ablated against human-perceived burden beyond 60 conversation pairs. - WHY: Pivot's M5 could copy the 1 + effort + value unit, and the paper's own §6.1 evidence is 75.0% [64.5,84.9] agreement on equal-count pairs. - ANGLE: read Appendix E.1/E.4 for the surcharge-weight sensitivity and whether any weight change moves the −73%.
- LEAD: GAIA2's Time split scores pass@1 0.0 for GPT-5 (high) and 7.3–8.5 for the best models, and the paper's "instant mode" experiment (removing generation latency) lifts Sonnet 8.1 → 26.7. - WHY: that is a measured statement about a clock-like variable, and it is the closest published analogue to a "clock in context" arm for Pivot. - ANGLE: read `2602.11964.txt:625-680` (instant vs simulated time) and extract the full per-model table.
- LEAD: AgentTime's retrospective probe is a ready template for an Executor self-report: ask it, after the fact, how long the Assignment took, and compare against `result.endedAt − assignmentStartedAt` which Pivot already stores. - WHY: it turns M6 into two numbers (actual waiting time and the agent's own estimate) without a new benchmark. - ANGLE: read `packages/core/src/read.ts` for which timestamps are already exposed to the Main Session.
- LEAD: InterruptBench-style paired injection (recorded trajectory, fork at 50%) could supply the must-notify arm of the M5 pair without writing a scenario per case. - WHY: it makes the A/B pair deterministic and cheap, which is the binding constraint on running the clock arm twice more. - ANGLE: check `interruptbench` data in `$TMPDIR/pivot-bench-situations/` for whether the fork point and the injected message are separable.
- DEAD END: any measured effect of notification verbosity in ARE/GAIA2. - PROBED: `grep -i verbosity` over both full texts (6 and 5 hits, all descriptive); read GAIA2's ablation index (Line 1919 area) — the only ablation is Parallel-TC vs ReAct; the paper's Table 4 is a configuration table, not a result.
- DEAD END: a non-progressive-user arm in 2610.24411. - PROBED: read §B.1 (`ib.txt:1054-1057`) and §H.4 (`:2963-2970`); both regimes prescribe progressive disclosure, and the paper says so twice; searched "non-progressive|not progressive|one-shot|fully specified" → no hits beyond the "fully specified action confirmation" exemption at `:6101`.
- DEAD END: the raw ProactiveBench annotations (1,760 entries) that would explain the 1,629-vs-1,640 row gap. - PROBED: `dataset/annotation/` contains only `convert_annotations.py`, `main.py`, `style.css`; `dataset/agent_data/README.md` points at Google Drive; the annotation results directory is not in the clone.
