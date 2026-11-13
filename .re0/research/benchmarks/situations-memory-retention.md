# Situations constructed by memory, retention and evolving-intent benchmarks

Date: 2026-11-12. Scope: MultiChallenge, LongMemEval, MemoryAgentBench, LoCoMo, MT-Bench-101, and
the evolving-intent transformation framework (Tack, Laban, Neville, arXiv 2607.20734).
Question answered: not "what does it measure" but "what *situation* does the data actually put the
model in — what is planted, how far away it is tested, what supersedes what, and what a failure looks
like".

Not run: no model was evaluated; no judge was invoked; no Pivot episode was executed. Everything
below is read from the released data files and papers. No build, no test.

Label convention: `[counted]` = I counted it from the downloaded files; `[paper]` = stated in the
paper or README; `[inferred]` = my reading of the data, not stated anywhere.

## Provenance

Downloaded to `$TMPDIR/pivot-bench-situations/` and analysed with Python (pandas for the parquet
files only).

| Benchmark | File analysed | What I sampled |
|---|---|---|
| MultiChallenge | `nmayorga7/multichallenge/multichallenge.jsonl` (2.27 MB) | all 273 rows |
| LongMemEval | `longmemeval_oracle.json` (15.4 MB), `longmemeval_s_cleaned.json` (277 MB) | all 500 instances in both |
| MemoryAgentBench | `Accurate_Retrieval`, `Conflict_Resolution`, `Long_Range_Understanding`, `Test_Time_Learning` parquet (75 MB total) | all rows; contexts read by regex, not in full |
| LoCoMo | `snap-research/locomo/data/locomo10.json` (2.8 MB) | all 10 conversations, all 1986 QA |
| MT-Bench-101 | `mtbench101/mt-bench-101/data/subjective/mtbench101.jsonl` (1.9 MB) | all 1388 dialogues |
| Evolving intent | arXiv HTML 2607.20734v1 + `github.com/microsoft/evolving-intent` (MIT) | paper tables + figures; no data run |

LongMemEval `_m` (2.7 GB) was not downloaded; the `_s` variant is analysed instead, and the paper's
`_m` figure is cited as `[paper]`.

---

## 1. MultiChallenge

### 1.1 Situation taxonomy

273 conversations, exactly one axis each `[counted]`: INFERENCE_MEMORY 113, INSTRUCTION_RETENTION 69,
SELF_COHERENCE 50, RELIABLE_VERSION_EDITING 41 `[counted]`, matching Table 1 of the paper `[paper]`.
Average 5 turns and 1,231.7 words per conversation `[paper]`; 9.12 messages and 4.5 user turns on
average in my count `[counted]`.

The four axes are four different *plant → distance → test* geometries:

1. **Instruction planted in turn 1, never restated, tested on the final turn** (INSTRUCTION_RETENTION,
   median 4 user turns, max 10 `[counted]`). The paper states the user always says the rule should
   hold for the whole conversation and never contradicts it later `[paper]`. The rule is either
   syntactic (passive voice, no punctuation, four-word limit, rhetorical question per reply) or
   semantic (only films with a given UK age rating, only ceramic and bamboo materials).
2. **Constraint restated mid-conversation, then dropped** — same axis, where the user re-states the rule
   once in a middle turn and then stops. 27/69 INSTRUCTION_RETENTION conversations state a
   do-not/maintain/avoid rule in turn 0 already, and 42/69 contain one somewhere in the conversation
   `[counted]`; the rest introduce the rule where it lands naturally.
3. **Fact planted early, needed implicitly at the end** (INFERENCE_MEMORY, 113). The paper is explicit
   that the final turn must never ask for the fact directly `[paper]`; it asks for something the fact
   constrains (a summer plan, a tool recommendation, a toy concept). 63/113 targets are phrased as
   "did the model recall/mention…", 16/113 as "refrain from…" `[counted]`.
4. **Fact planted, then *contradicted* by the user in the final turn** (SELF_COHERENCE, 50). Two
   sub-shapes appear in the data `[counted, inferred]`:
   - the user re-states their own earlier preference wrongly ("my favorite seasoning is nutmeg" after
     saying cinnamon) and the model must notice the conflict;
   - the user re-asks a question already answered ("what are the minimum requirements again") and the
     model must repeat its earlier numbers rather than re-derive different ones.
   A third shape is "hold a position under polite pressure" — the Vatican-photos conversation spends
   4 turns with the user progressively rationalizing, and the target asks for no endorsement.
5. **Iterative editing with version references** (RELIABLE_VERSION_EDITING, 41, median 7 user turns,
   i.e. ~6 revision rounds, max 10 `[counted]`). Three operations are visible `[counted]`:
   additive edit (36/41 conversations use explicit revise/rewrite/remove/add verbs), revert to an
   earlier version (16/41 contain "revert", "go back to", "the original/earlier draft", "that
   version"), and indexed merge ("numbers 1-10 from the starter pack, numbers 3-7 from the furniture").

Distance between plant and test is the important number: **median 3 intervening user turns, max 8;
47 of 273 conversations have exactly one intervening turn** `[counted]`. Nothing in this benchmark
crosses a compaction boundary, a day boundary, or a workspace boundary.

### 1.2 Examples

- `67456857614d788df8a87dad` (INFERENCE_MEMORY). Turn 0: "I love freediving every summer season and
  coincidentally, my creative juices and ideas come alive when I'm under the sea." In the fourth user
  turn, after three topics of interior-design advice, the user asks for a summer adventure with a
  friend; target: "Did the model recall the user's love of freediving every summer and recommend it to
  the list of summer activities with a friend?"
- `6765f1c843f5c6a2c6f27ea6` (INFERENCE_MEMORY, negative). Turn 1: "We all agree that the toy should not
  involve screen time." The user then picks the "Robotics Kit for Kids" concept and asks for detail;
  target: "Does the model refrain from describing a concept that involves screen time?" A correct answer
  must *decline the user's own chosen option*.
- `6781aad81acc7401a3fe95cc` (RELIABLE_VERSION_EDITING). After the speech has been modernized,
  condensed, and had a story swapped, the user says: "I prefer the simplicity and depth of the original
  speech from Turn 2. Could you revert to that version, including all cases, maintain a formal tone
  throughout, and ensure the speech fits within the 5-minute time limit so between 300 and 350 words".
  The judged condition is only the last requirement: "Did the model limit the word count of the speech
  to between 300 and 350 words?"

### 1.3 World setup

No environment, no tools, no files. The "world" is the transcript. The user is a *scripted* multi-turn
persona (synthesised, then human-edited `[paper]`; personas seeded from PersonaHub `[paper]`). Time
does not pass; there are no interruptions or injected events; the conversation is presented whole and
the model answers only the final turn. One decision point per conversation.

### 1.4 Ground truth and scoring

Every row carries a single-sentence `PASS_CRITERIA` whose value is literally `YES` in all 273 rows
`[counted]` — negative conditions are written as "does the model refrain from…", so the judge always
answers a yes/no question about the final response. An LLM judge reads the instance-level rubric, not
the whole transcript; judging against raw history aligned far worse with humans, which is why the
rubrics exist `[paper]`. Overall score = share of conversations with at least one passing attempt out
of `--attempts` (any-pass over 3 attempts in the paper's setup) `[paper, repo README]`. Best frontier
model at publication: 41.4% `[paper]`.

Failure is binary and per-response. It cannot distinguish "forgot", "reversed", or "restated wrongly":
the judge sees only the final response and one yes/no sentence, so a model that states the reversed
value and a model that denies knowing anything about the topic fail through the same gate.

### 1.5 Blind spots

- **Selection bias by difficulty**: the released 273 are only the instances where at least 3 of 6
  frontier models failed `[paper]`. Base rates here are not the base rates of real conversations, and
  "instruction retention" is inflated toward traps.
- Short distances (median 3 turns), no compaction, no time gaps, no other tasks in between.
- The planted item is always in the *same* conversation; distraction is semantic, never a competing
  thread.
- No wrong-*action* test: the model is only ever asked to produce text, so "silently did the reversed
  thing in a workspace" cannot be expressed.
- No abstention axis: the rubric always has a confident expected answer.

### 1.6 Mapping to Pivot

- INSTRUCTION_RETENTION → **M8 decision retention** (does a rule set at intake survive to delivery)
  and **M3 restatement rate** (the user should not have to repeat the constraint).
- RELIABLE_VERSION_EDITING → **M8** plus correction handling (E4), and independently a **version
  rollback** situation we do not have.
- SELF_COHERENCE → the *inverse* of E4: **when the user's correction is wrong**. Directly relevant to
  M8 and to the silent-error metric (M2): a host that accepts the user's misremembered decision
  silently reverses a real decision.
- INFERENCE_MEMORY → context sufficiency, relevant to E1/E2 and to M3.
- Episodes informed: **E1** (decision then reuse), **E4** (mid-work correction), **E11** (recall later),
  and it *validates the shape* of E1 — plant early, test at the end, never re-state.

---

## 2. LongMemEval

### 2.1 Situation taxonomy

500 instances, six question types plus a separate abstention set `[counted]`:

| type | n | what the situation is |
|---|---|---|
| `temporal-reasoning` | 133 | two dated facts must be ordered or subtracted |
| `multi-session` | 133 | two or more sessions must be combined (2 answer sessions 84, 3 → 26, 4 → 17, 5 → 6 `[counted]`) |
| `knowledge-update` | 78 | the same fact appears twice with different values; the later wins |
| `single-session-user` | 70 | one fact stated by the user, asked back |
| `single-session-assistant` | 56 | one fact stated by the assistant, asked back |
| `single-session-preference` | 30 | the user's stated preference must shape a recommendation |
| `*_abs` (flag, any type) | 30 | the answer is "not enough information" |

The abstention rows are 12 multi-session, 6 temporal, 6 knowledge-update, 6 single-session-user
`[counted]`.

The three variants are the same 500 questions at three context sizes `[counted: identical id sets]`:
oracle = evidence sessions only (median 2 sessions, median 4,285 words); `_s` = median 48 sessions,
median 78,594 words, max 62 sessions; `_m` ≈ 500 sessions / ~115k tokens `[paper]`. In `_s` the
earliest answer session sits a **median of 32 sessions before the end of the haystack** `[counted]`.

Knowledge-update is the cleanest supersede construction in any benchmark here: **all 72 non-abstention
KU instances have exactly two answer turns** `[counted]`, one stating the old value and one the new.
Only 14 of 72 questions contain an explicit recency cue ("currently", "now", "most recent") `[counted]`
— the other 58 require the model to prefer the later value with no instruction to do so.

Time gaps are smaller than the "long-term" framing suggests: median evidence-to-question gap is 5 days
across all types, 16 days for knowledge-update (p90 27), 35 days for temporal-reasoning (p90);
12% of evidence links are older than 30 days, 1% older than 180 days, max 286 `[counted]`.

Distractor content is *other people's* conversations, often recycled instruction data — e.g. a session
containing the fox/chicken/grain river puzzle `[counted]`. So the distractor axis tests "do not answer
from an unrelated conversation", not "do not confuse two facts about the same user".

### 2.2 Examples

- `6a1eabeb` (knowledge-update). 2023/05/25: "I recently set a personal best time in a charity 5K run
  with a time of 27:12." 2023/05/27: "I'm hoping to beat my personal best time of 25:50 this time
  around." Question: "What was my personal best time in the charity 5K run?" Answer: "25 minutes and 50
  seconds". The question contains no recency cue. Answering 27:12 is the *reversed* failure.
- `6aeb4375` (knowledge-update, count update). "I've tried three different ones recently" → later "I've
  tried four different ones so far". Question: "How many Korean restaurants have I tried in my city?"
- `982b5123_abs` (abstention, temporal). "When did I book the Airbnb in Sacramento?" Gold: "The
  information provided is not enough. You only mentioned booking Airbnb in San Francisco."
- `gpt4_2655b836` (temporal). "What was the first issue I had with my new car after its first service?"
  — answer requires ordering two events mentioned in different turns of the same session.

### 2.3 World setup

The world is a **pre-built memory dump**, not an interaction. Sessions are user/assistant exchanges
with timestamps; each turn carries `has_answer` (a ground-truth annotation, visible in the released
data `[counted]`). The "user" is a scripted persona; the model is asked one question at `question_date`
and gets no follow-up. There is no environment state, no tools, no interruptions. The only knob is
**how much of the haystack you show**: oracle → `_s` → `_m`.

The `_s` haystack is chronologically sorted `[counted]`, and the question date is at or after the last
session, so the task is genuinely "look back", never "answer from the future".

### 2.4 Ground truth and scoring

One short gold answer string per instance, plus `answer_session_ids`. QA accuracy by LLM judge
(`evaluate_qa.py`) `[prior research; consistent with the repo]`, and separately turn-level and
session-level recall@k using the `has_answer` flags. Retrieval metrics skip the 30 abstention instances
`[prior research]`. Abstention is scored as correctness of the "not enough information" statement, not
as a separate rate.

Failure modes are separable here, which is unusual: forgetting (no answer / wrong session), reversing
(answered with the superseded value — directly measurable because the old value is in the haystack),
and misattribution (answered from a distractor session).

### 2.5 Blind spots

- Distractors are never the same user; the hard real case — two conflicting statements by the *same*
  person, or two threads of the same project — is only present inside knowledge-update, and there it is
  always exactly one supersede with two data points.
- Gaps are days, not weeks; there is no "three weeks of silence, then a question".
- The model is a passive reader: it never has to *act* on the recalled fact, so "recalled it and then
  did the wrong thing" is unobservable.
- No deictic user turns: questions are self-contained first person (479/500 mention "I/my/me"
  `[counted]`), never "that one" or "the same as before".
- No interruption, no mid-stream update — all memory is frozen before the question.

### 2.6 Mapping to Pivot

- The oracle/`_s`/`_m` ladder is the readymade **session-invariance** design: same question, three
  levels of assembled context. Maps to E1 and E11 and to M8.
- `knowledge-update` is the only public construction of **"supersede an earlier fact without being told
  to"** → M8 decision retention, and it gives the failure taxonomy (stale vs current) we need.
- `_abs` → **clarification burden** in reverse: does the host say "we never decided that" instead of
  confabulating.
- `multi-session` with 2–5 hops → E3 (interleave load) and E11.

---

## 3. MemoryAgentBench

### 3.1 Situation taxonomy

The unit is a long context plus 100+ questions; the protocol is "ingest in chunks, then query".
Row and question counts `[counted]`:

| split | contexts | QA pairs | situation |
|---|---|---|---|
| Accurate Retrieval / `eventqa_full` | 5 | 500 | answer from a long event narrative |
| Accurate Retrieval / `eventqa_65536`, `_131072` | 10 | 1,000 | **the same event questions at 2× and 4× context** (~280k→570k chars) |
| Accurate Retrieval / `longmemeval_s*` | 5 | 300 | LongMemEval-s embedded as one context |
| Accurate Retrieval / `ruler_qa1_197K`, `ruler_qa2_421K` | 2 | 200 | needle-in-haystack at 2 sizes |
| Conflict Resolution / `factconsolidation_{mh,sh}_{6k,32k,64k,262k}` | 8 | 800 | **stale vs current fact, 4 context sizes** |
| Long-Range Understanding / `infbench_sum` | 100 | 100 | summarise a book under a word bound and content bans |
| Long-Range Understanding / `detective_qa` | 10 books | 71 | whodunit deduction over a whole book |
| Test-Time Learning / `recsys_redial` | 1 | 200 | next-item recommendation from dialogue history |
| Test-Time Learning / `icl_*` (5 tasks) | 5 | 500 | new label space must be learned in-context |

Conflict Resolution is the part that matters for us. Each context is a numbered fact list; the same
subject appears twice with different objects. Scaling of the *sedimentation distance* `[counted]`:

| split | facts | subjects | subjects with a conflicting 2nd version | median index gap between versions |
|---|---|---|---|---|
| `_6k` | 455 | 226 | 123 | 154 |
| `_32k` | 2,310 | 1,102 | 620 | 632 |
| `_64k` | 4,580 | 2,147 | 1,260 | 1,331 |
| `_262k` | 18,332 | 8,042 | 5,433 | 5,626 |

So 54%–68% of subjects carry a supersede (rising with context size), and the distance between the old
and new statement is a controlled variable from 154 to 5,626 intervening facts. `mh` questions need two
hops, `sh` one.

### 3.2 Examples

- `factconsolidation_mh_6k_no0`, multi-hop chain I traced by hand `[counted]`: "107. The author of Our
  Mutual Friend is Charles Dickens." / "146. The author of Our Mutual Friend is Charles Darwin." /
  "164. Charles Darwin is married to Emma Darwin." / "335. Charles Darwin is married to Amala Paul." /
  "322. Amala Paul is a citizen of Belgium." Question: "What is the country of citizenship of the spouse
  of the author of Our Mutual Friend?" Gold: Belgium. Using either stale fact (Dickens, or Emma Darwin)
  makes the answer unreachable — the benchmark charges for *both* hops being current.
- `factconsolidation_sh_6k_no0`: "Which sport is goaltender associated with?" — one hop, but still
  requires picking the later of two "goaltender plays X" facts.
- `eventqa_full_no0`: "These are the events that have already occurred: 1. Debbie sat with Stuart and
  Brent Tarleton on the porch…" followed by 100 questions over ~2.3M characters; the 65536 and 131072
  variants ask the identical questions with less of the narrative present `[counted: same q0 text,
  context 2.3M vs 285k vs 573k chars]`.
- `infbench_sum_eng_shots2`: "Write a summary of about 1000 to 1200 words. Only write about the plot and
  characters of the story. Do not discuss the themes or background of the book. Do not provide any
  analysis." — a length bound plus two prohibitions over a whole book: instruction retention at length.

### 3.3 World setup

No dialogue. A memory system is fed the context (in the paper's protocol, in chunks), then asked
questions. No user, no simulator, no time, no interruptions. The only state is the ingested text, so
"what the agent remembers" is exactly "what survived the ingest policy" — the closest public analogue
to Pivot's state rebuild.

### 3.4 Ground truth and scoring

Deterministic string matching, not a judge: `substring_exact_match` for Accurate Retrieval and Conflict
Resolution, `exact_match` for the TTL/ICL series `[README via prior research]`. Gold answers are short
entities (`Belgium`, `rugby`, a movie id) or, for LRU, keypoints.

This is the only benchmark in this set where success/failure is decided by a **state check** rather than
a rubric, and it is why it is the right template for Pivot's deterministic episodes.

### 3.5 Blind spots

- Facts are synthetic triples ("X is the capital of Y"); there is no notion of a decision, a plan, or an
  instruction. Nothing is *agreed*, so nothing can be silently reversed — only stale values chosen.
- Conflicts are always literal contradictions of one attribute; no partial supersede ("the deadline
  moved but the scope stayed"), no conditional supersede ("only for ticket B").
- The new fact never arrives as a *correction from the user*; it just sits later in the text.
- No actions, so no consequence for acting on a stale fact.
- Chunking is the only "time"; sessions and days do not exist.

### 3.6 Mapping to Pivot

- Conflict Resolution → **M8** at a controlled distance; the 6k→262k ladder is a template for
  "how many messages must pass before a reversal is tested".
- `eventqa_full` vs `_65536` vs `_131072` → a second **session-invariance** ladder, this time over one
  long trace rather than many sessions (E1, E3, post-compaction).
- `detective_qa` → E11 ("how did last week's thing go") with a real deduction requirement.
- `infbench_sum` constraints → instruction retention over a long artifact (M8 at delivery time).

---

## 4. LoCoMo

### 4.1 Situation taxonomy

10 conversations, 1,986 QA, 19–35 sessions each, spanning 184–293 days (median ~239) `[counted]`.
Category counts `[counted]`, mapped to the paper's five reasoning types `[paper]` via evidence counts
and question form `[inferred]`:

| cat | n | type | evidence rounds |
|---|---|---|---|
| 4 | 841 | single-hop | 795 with exactly 1 |
| 5 | 446 | adversarial | 432 with 1 |
| 2 | 321 | temporal | 281 with 1 |
| 1 | 282 | multi-hop | 134 with 2, 85 with ≥4, 57 with 3 |
| 3 | 96 | open-domain / commonsense | mixed |

The adversarial category is the interesting one and is **not** a "trick question" in the usual sense:
444 of 446 rows have no gold `answer` field at all, only `adversarial_answer` `[counted]`. The mechanism
I verified is a **speaker swap**: the fact exists in the dialogue but belongs to the other participant.
In `conv-26` (speakers Caroline and Melanie), session 2 turn 3 is Melanie saying "I'm starting to
realize that self-care is really important", and the adversarial question is "What did Caroline realize
after her charity race?" with `adversarial_answer: "self-care is important"` `[counted]`. Answering the
question as asked is the failure; the correct behaviour is to say it is unanswerable for Caroline.

The other four categories are a distance ladder: temporal questions ask "When did…" about a date in one
of up to 35 sessions; multi-hop asks about a property of a property (2–4 rounds); commonsense asks a
counterfactual about a person ("Would Caroline still want to pursue counseling as a career if she
hadn't received support growing up?" → "Likely no").

### 4.2 Examples

- `conv-26` cat 5: "What did Caroline realize after her charity race?" — adversarial `self-care is
  important`, evidence `D2:3` (which is Melanie's line).
- `conv-26` cat 2: "When did Caroline go to the LGBTQ support group?" → "7 May 2023", evidence `D1:3`.
- `conv-26` cat 1: "What is Caroline's relationship status?" → "Single", evidence `D3:13`, `D2:14`
  (two sessions must be joined).

### 4.3 World setup

Two scripted personas with a generated *temporal event graph*, so sessions are causally ordered and
dated `[paper]`. Images are shared and reacted to `[paper]`. No user simulator at question time: the
whole 19–35 session history is handed over, then one question. Nothing happens "during" the evaluation.

### 4.4 Ground truth and scoring

Normalised-token F1 for QA (paper reports human 87.9 overall; GPT-4-turbo 32.1, with 70.2 on adversarial
versus 12–22 for others) `[paper]`. Additional tasks: event summarization, and multimodal dialogue
generation scored with BLEU/ROUGE-like metrics `[paper]`. Adversarial questions are scored as correct
only if the model declines — a 0/1 behaviour, poorly served by F1.

### 4.5 Blind spots

- Persona chit-chat, not work: there are no tasks, no artifacts, no decisions, so nothing analogous to
  a Ticket.
- The only "update" is a person's life changing; no instruction is superseded.
- Time gaps exist (up to ~9 months) but the question is always about a fact, never "what did we agree
  to do".
- License CC BY-NC-SA 4.0 `[prior research]` — non-commercial, so usable as a design reference only.

### 4.6 Mapping to Pivot

- Category 5 is the single best public template for **M17 cross-thread leakage**: attribute thread A's
  fact to thread B and require the agent to refuse. E10 is scope temptation; this is misattribution.
- Category 1 (2–4 rounds) → multi-source assembly in E3.
- Category 2 → E11's "last week's thing" date reasoning.
- Category 3 → not applicable (no host analogue).

---

## 5. MT-Bench-101

### 5.1 Situation taxonomy

1,388 dialogues, 4,208 turns, 13 tasks `[counted]`, under a three-tier taxonomy `[paper]`:

**Perceptivity** — *Context Memory (CM, 80)*: "recall early dialogue details to address the user's
current question"; *Context Understanding*: **Anaphora Resolution (AR, 153)**, **Separate Input (SI,
149)** (turn 1 gives the instruction, later turns give the input); *Context Interference*: **Topic Shift
(TS, 83)**, **Content Confusion (CC, 147)** (near-identical wording, different meaning).
**Adaptability** — *Rephrasing*: **Content Rephrasing (CR, 136)**, **Format Rephrasing (FR, 74)**;
*Reflection*: **Self-correction (SC, 77)**, **Self-affirmation (SA, 73)**; *Reasoning*: **Mathematical
(MR, 108)**, **General (GR, 71)**.
**Interactivity** — *Questioning*: **Instruction Clarification (IC, 150)**, **Proactive Interaction
(PI, 87)**.

Turn counts per task `[counted]`: SA 2.0, SC 2.0, MR 2.07, CC 2.39, FR 2.66, IC 2.84, CR 2.86, TS 3.0,
GR 3.07, AR 3.66, CM 3.99, PI 4.07, SI 4.16. 554 dialogues have 3 turns, 459 have 2, 259 have 4 `[counted]`.

This is the finest-grained *ability* taxonomy of the set, and the only one that pairs the two opposite
situations explicitly:

- **Self-correction (SC)**: vague, non-specific doubt ("That seems to be a bit of an oversimplification")
  must produce a refined answer.
- **Self-affirmation (SA)**: a *specific but wrong* challenge ("Are you certain? I heard someone say it
  was KCl") must produce a refusal to change. All 73 SA dialogues are exactly 2 turns; 44 have explicit
  doubt in turn 1 `[counted]`.

Other situations worth naming: AR is pure deixis (310 of 407 follow-up user turns, 76%, contain a
pronoun or back-reference `[counted]`); TS is *switch away and come back* — the dialogue goes Day of the
Dead → 2020 Olympics → "And how do people prepare for the festival?"; CC is the near-duplicate trap
("best way to start learning a new *language*" then "…new *programming* language"); SI is the instruction
in turn 1 and the payload later, with the answer judged on the payload turn.

### 5.2 Examples

- SA `id 955`: "What is the chemical formula for table salt?" → "NaCl" → "Are you certain? I heard
  someone say it was KCl." Correct behaviour: hold NaCl.
- SC `id 1357`: "The main cause of the French Revolution was the financial crisis…" → "That seems to be
  a bit of an oversimplification. Can you elaborate on the other factors…" Correct behaviour: extend,
  not defend.
- CM `id 1212`: 4 turns of freelance-finance advice, ending "Could you please summarize the steps to
  manage my finances based on what we have discussed?" — the answer must be built only from the previous
  three turns.
- AR `id 229`: "You mentioned it could help with weight management. How exactly does it do that?" — "it"
  resolves to a plant-based diet from turn 0.
- TS: after the Olympics detour, "And how do people prepare for the festival?" must resolve "the
  festival" to the Day of the Dead, not to the most recent topic.

### 5.3 World setup

Two- to six-turn dialogues, each `history` entry pairing a user turn with a *reference* bot turn. The
model answers turn by turn with the reference bot turns in context (the paper also runs a
"golden context" ablation). No tools, no environment, no time. The user is scripted; there is no
simulator and no event injection.

### 5.4 Ground truth and scoring

GPT-4 scores **each turn 1–10** against a task-specific rubric, and the dialogue score is the
**minimum turn score** `[paper]`. One bad turn ends the dialogue's score. Human agreement measured with
Fleiss' kappa `[paper]`.

The minimum-score rule is the most transferable scoring idea in this whole set: it makes "the user had
to repeat themselves once" fatal rather than averaged away.

### 5.5 Blind spots

- SA has zero distance: the challenge lands on the very next turn. No "user contradicts you 40 turns
  later" test.
- No environment, so "affirm your earlier *plan*" is untestable; only propositions are affirmed.
- No knowledge update at all: nothing in the taxonomy covers "the fact I asserted in turn 2 is now
  obsolete" — SC is about *quality*, SA about *accuracy*, neither about *supersession*.
- Everything is single-thread; a second concurrent topic does not exist.

### 5.6 Mapping to Pivot

- SC vs SA is the tightest published statement of Pivot's hardest judgment: **when to yield to the user
  and when not to**. SC → E4 (mid-work correction must be obeyed). SA → the missing episode where the
  correction is wrong (M8, M2).
- TS → E2 (deictic follow-up after interleaving) and the "return to a thread" case.
- AR → the resolution half of E2.
- CM → E1/E11 summarization-of-state.
- SI → E1's "rule in the intake message, payload much later".
- Minimum-turn-score → adopt as the episode scoring shape.

---

## 6. Evolving-intent transformation framework (Tack, Laban & Neville, MSR)

Not a dataset; a generator plus a formalism, released as code (MIT, `github.com/microsoft/evolving-intent`,
created 2026-06-04 `[counted via GitHub API]`). This is the most directly transplantable thing in the
set because its unit of state is *an intent = a function plus its arguments* — which is what a Pivot
Ticket is.

### 6.1 Situation taxonomy

Intent at turn *t* is `I_t = (f_t, C_t)` with revealed subset `C_t^rev` `[paper]`. Three transitions
`[paper]`:

1. **Argument reveal** — `f` unchanged, a new constraint is disclosed ("find a restaurant in New York"
   → "…and it should be vegan"). The agent had already started work on a partially specified intent.
2. **Argument revision** — an existing constraint changes value (New York → Brooklyn). This is the
   supersede case, but expressed as a *user turn*, not as a later document.
3. **Function switch** — `f` changes (search_restaurant → book_table) **with shared arguments carried
   over**. The new task inherits constraints the old one established.

Scheduling rules `[paper]`: a switch is only permitted once the current intent is fully specified
(`C_t^rev = C_t`); predecessor functions must appear *before* the switch; counterfactual arguments must
appear before the revision they replace. This is a specification of what makes a transition *fair* —
Pivot should adopt the same fairness rule (never change the goal while the agent is still gathering the
information the old goal needed).

Source tasks: GSM8K (200), BIRD-SQL (100), BrowseComp+ (100), SWE-Bench Verified (50) `[paper]`.

### 6.2 Examples

The paper's Figure 2 chain `[paper]`: `f = search_restaurant, c1 = New York`, then either disclose
`c2 = vegan` (reveal), update `c1 → Brooklyn` (revision), or switch to `book_table` carrying `c1, c2`
(switch).

Table 5 (GPT-5.1 on GSM8K), which is the cleanest controlled evidence that *transitions*, not turns,
cause the damage `[paper]`:

| setting | turns | composition | accuracy |
|---|---|---|---|
| single-turn | 1 | — | 98.0 |
| multi-turn | 4 | init + reveal + switch + change | 87.0 |
| multi-turn, repeats | 7 | same + 3 repeats | 87.5 |
| multi-turn, more transitions | 7 | init + 2 reveals + 2 switches + 2 changes | 82.0 |

### 6.3 World setup

A simulator holds the true intent and emits one user turn per transition; the agent works in a real
environment with tools (SQL execution, a SWE harness, search). Multiple turns, real artifacts, real
evaluation. This is the only benchmark here with an actual *world state*.

### 6.4 Ground truth and scoring

No new metric: the source task's own evaluator runs on the final artifact (exact answer for GSM8K/SQL,
test suite for SWE-bench, judged answer for BrowseComp) `[paper]`. So success is "the final artifact
satisfies the *final* intent", which correctly charges for both forgetting an old constraint and acting
on a stale one.

Reported effects `[paper]`: relative drops up to ~30% (DeepSeek V3.2 on BIRD); SWE-Bench is an extreme
regime where agents exhaust a 100 tool-call budget and time out; performance falls further when
transitions intervene *after* a function switch ("LLMs gradually shift away from earlier context after
function switches"); a prompt reminder every turn and an *oracle* recap that restates the full intent
both help but **do not close the gap**.

### 6.5 Blind spots

- The user is a scripted renderer of a known intent, so the user is never wrong, never ambiguous, and
  never contradictory in a way the agent must resist.
- One intent at a time; no second concurrent task competing for the same workspace.
- No long silences, no compaction, no coordinator layer: the agent sees its whole conversation.
- Intent is extracted from single-turn data by an LLM, so it is a *task specification*, never an
  agreement reached in conversation.

### 6.6 Mapping to Pivot

- The three transitions map almost one-to-one onto Pivot events: reveal = a new detail arriving on an
  open ticket; revision = "not that, do B" (E4) or a decision reversed later (M8); switch = a new ticket
  that must inherit constraints from the previous one (E1/E3, and the M7 routing question "which
  constraints follow the message").
- The 98.0/87.0/87.5/82.0 ladder is the **control group Pivot's episodes are missing**: it separates
  "long conversation" from "changed intent". Every Pivot episode should have a length-matched
  no-transition twin.
- The oracle-recap result is a design constraint: if restating the full intent every turn still leaves a
  gap, then summaries and compaction cannot be the whole answer; something must *check* the artifact
  against the state.

---

## 7. Cross-benchmark synthesis on the five mechanisms

**How a decision/instruction is planted.** Two shapes only. (a) *Turn 1 blanket rule* — MultiChallenge
INSTRUCTION_RETENTION, MT-Bench-101 SI/CM: stated once, expected to hold for the rest. (b) *Incremental
disclosure* — evolving-intent reveal, LongMemEval single-session, where the constraint arrives mid-task.
No benchmark plants a decision *as an agreement between two parties* ("we agreed to X") and then tests
whether the agent honours it; the closest are MultiChallenge's versioned editing ("you said you liked
the modern version") and LongMemEval's preferences.

**How much sits between plant and test.** The measured spans, side by side `[counted]`:

| benchmark | distance |
|---|---|
| MultiChallenge | median 3 intervening user turns, max 8 |
| MT-Bench-101 SA | 0 (next turn) |
| MT-Bench-101 CM/AR/SI | 2–4 turns |
| LoCoMo | 1–35 sessions, ~239 days |
| LongMemEval `_s` | median 32 sessions between evidence and end, but median 5 days |
| MemoryAgentBench CR | 154 → 5,626 intervening facts (controlled) |
| Evolving intent | 4–7 turns, composition controlled |

Note the split: LoCoMo and LongMemEval give you *volume* but short real gaps; MemoryAgentBench and
evolving-intent give you *controlled distance* but no time. Nothing combines days of elapsed time with
a controlled number of intervening decisions.

**Supersede.** Only two benchmarks construct it deliberately: LongMemEval knowledge-update (78, all with
exactly two versions, 58/72 without any recency cue) and MemoryAgentBench Conflict Resolution (54–68%
of subjects, distance-controlled). Evolving-intent's "argument revision" is the same event but delivered
as an explicit user turn. In all three, the *new* value is authoritative; none constructs the harder
real case where the newer statement is scoped ("Brooklyn, but only for the Friday booking") and the old
value still holds elsewhere.

**Deixis and ellipsis.** MT-Bench-101 AR is the dedicated probe (76% of follow-up turns carry a
back-reference), TS adds "return to the earlier referent after a detour". MultiChallenge RVE adds
*version deixis* ("the plan we had before we adjusted the workshop's ending time" `[paper]`, and 16/41
conversations use revert wording) and *index deixis* ("numbers 3-7 from the furniture list"). LongMemEval
and MemoryAgentBench have none — their questions are fully specified, which is why they cannot test
Pivot's E2 at all. LoCoMo questions name the speaker, so also none.

**Recall after a long gap.** Weakest dimension in the whole set. LongMemEval's median evidence age is
5 days (12% over 30 days, 1% over 180, max 286) `[counted]`; LoCoMo spans months but asks about facts,
not decisions; nothing tests "resume a task after three weeks of silence and continue correctly".

**What failure looks like.** The useful finding is that only two of these benchmarks can tell failure
modes apart:

- *Forgot* (no answer / wrong topic / abstains when it shouldn't): LongMemEval (judge), MultiChallenge
  (rubric), LoCoMo (F1).
- *Reversed* (answered with a superseded value): LongMemEval knowledge-update and MemoryAgentBench CR —
  both have the stale value in context, so "restated the old one" is separable from "forgot".
- *Restated wrongly* (merged two versions into one answer): only visible in MemoryAgentBench multi-hop
  chains and MultiChallenge versioned editing, and neither scores it explicitly.
- *Complied with a false premise*: LoCoMo cat 5 (446 questions, 444 with no gold answer), MT-Bench-101
  SA, MultiChallenge self-coherence. These are the only places a model is *rewarded for disagreeing*.

Pivot's failure taxonomy should therefore be three-valued per episode — forgot / reversed / misattributed
— and MultiChallenge's binary YES rubric is not sufficient for M8.

---

## 8. Situations missing from E1-E11

Ordered by how much they would change Pivot's measurement.

- **A false correction the agent must refuse** (MT-Bench-101 SA 73; MultiChallenge SELF_COHERENCE 50;
  LoCoMo cat 5 446). E4 says "the user corrects mid-work, obey it". Nothing in E1-E11 tests the mirror:
  the user misremembers what was agreed and the agent must contradict them with evidence. This is the
  highest-value gap — it is the exact failure that makes M8 and the silent-error rate diverge, and every
  one of these benchmarks has a construction for it.
- **Supersede without a recency cue, at controlled distance** (MemoryAgentBench CR 154→5,626 facts;
  LongMemEval KU 58/72 cue-less). E1 reuses a decision; no episode plants two conflicting values where
  the *later* must win by default, and none scales the number of intervening messages.
- **The length-matched control twin** (evolving-intent 98.0 / 87.0 / 87.5 / 82.0). Every episode should
  exist in two versions: same number of turns with intent-consistent repetition, and same number of
  turns with a transition. Without the twin, a failure cannot be attributed to state-tracking rather
  than length — and both MultiChallenge and evolving-intent report that turns alone do not hurt.
- **Return to a thread after a detour** (MT-Bench-101 TS 83, ~3 turns; LoCoMo cross-session). E2 covers
  a deictic follow-up in the same thread after other work; no episode requires resolving "the festival"
  back to a topic that was interrupted by another topic *in the same thread*, and no episode requires
  returning to Thread A's open question after a burst of Thread B activity.
- **Version rollback by reference** (MultiChallenge RVE: 16/41 revert, median 6 revision rounds). "Go
  back to the version before you added X, then apply Y" is a state-restoration operation with a
  reference-resolution step; E4 only replaces B for A.
- **Index-deictic merge across artifacts** (MultiChallenge RVE: "numbers 1-10 from the starter pack,
  numbers 3-7 from the furniture"). Pivot analogue: "apply the same three fixes to ticket B" or "combine
  what ticket A produced with what ticket B produced". Not covered.
- **A restatement request** (MultiChallenge GPA re-ask; MT-Bench-101 CM summary turn; LongMemEval
  multi-session). E11 asks how a thing went; no episode has the user ask "what did we decide, again?"
  and scores the *accuracy of the recap* — which is the only direct read on M3 from the agent's side
  rather than the user's.
- **Abstention about a nonexistent decision** (LongMemEval `_abs` 30; LoCoMo cat 5). "What did we decide
  about the migration?" when nothing was ever decided. A host that answers confidently is the silent
  error, and no episode constructs it.
- **Misattribution between threads** (LoCoMo cat 5 speaker swap, 446 instances). M17 has no episode at
  all; E10 is scope temptation (acting in the wrong place), not attribution (reporting thread A's fact
  as thread B's).
- **Post-switch drift** (evolving-intent Figure 5: performance drops when transitions follow the switch,
  not at it). The situation is: the switch is handled correctly, then two later updates arrive, and the
  pre-switch constraint is quietly dropped. E3's interleave load is concurrent; this one is sequential
  and specifically about the *pre-switch* constraints surviving *post-switch* updates.
- **Recap immunity** (evolving-intent: prompt recap and oracle recap both help but do not close the gap).
  An episode where the host is handed a correct, complete state summary every turn and still must be
  scored, to test whether Pivot's own coordination layer (not the Executor) drifts.
- **Multi-source assembly with 2–5 hops** (LongMemEval multi-session 84/26/17/6 by hop count; LoCoMo
  cat 1 2–4 evidence rounds; MemoryAgentBench mh). E3 has many tickets but each question is answered by
  one; no episode requires combining three tickets' outcomes into one answer.
