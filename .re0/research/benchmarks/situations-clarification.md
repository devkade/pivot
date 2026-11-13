# Situations: asks, ambiguity, and the needless-question control

Date: 2026-11-12. Scope: what each benchmark actually *constructs* — what makes a request ambiguous,
how the unambiguous control is built, what the correct non-ask action is, and how ask-vs-act is
scored. Counts marked `[counted]` come from files I downloaded and parsed myself; `[paper]` from the
paper/README text; `[inferred]` otherwise.

Read: CLAMBER (`clamber_benchmark.jsonl`, 3,202 rows), When2Call (HF `nvidia/When2Call`, MCQ 3,652 +
LLM-judge 300, plus the generator script `synthetic_data_gen/create_eval_data.py`), ClarifyBench
(paper only, arXiv 2511.08798v1 + ACL version), BFCL v3 (HF `gorilla-llm/Berkeley-Function-Calling-Leaderboard`
v3 multi-turn ×5, irrelevance, live_irrelevance, live_relevance, live_simple; repo README,
`multi_turn_checker.py`, `eval_runner.py`), AmbigQA (HF mirror `sewon/ambig_qa`, light config, val+train),
CLAM (arXiv 2212.07769), and one 2025-26 addition, *Ask or Assume?* (ACL Anthology 2026.findings-emnlp.15).

Not run: no model was evaluated; I did not execute the BFCL checker, ClarifyBench's simulator, or any
scoring script. ClarifyBench has no released dataset that I could find (paper-only; counts are `[paper]`).
CLAMBER's reported metrics are read, not reproduced. `Ask or Assume?` is read from the PDF only; its
repo (`nedwards99/ask-or-assume`) is an OpenHands fork whose task data dir I did not inspect.

---

## 1. CLAMBER — ambiguity as a *property of the request text*

Repo https://github.com/zt991211/CLAMBER, paper https://arxiv.org/abs/2405.12063. No LICENSE file
[counted: repo listing] — treat as unverified.

### 1.1 Taxonomy and counts

Rows are double-JSON-encoded (each line is a quoted JSON string). `[counted]` 3,202 rows,
balanced 1,601 `require_clarification=1` / 1,601 `=0`.

| category | subclass | plain words | ambiguous | unambiguous |
|---|---|---|---|---|
| FD "epistemic misalignment" | NK ("Unfamiliar") | the query names an entity the model cannot know (fabricated/modified entity from ALCUNA) | 200 | 200 |
| FD | ICL ("Contradiction") | the query and its in-context examples cannot be satisfied by one reading (AmbiTask) | 200 | 200 |
| LA "linguistic" | co-reference ("Semantic") | pronoun with no resolvable antecedent (AmbiCoref minimal pairs) | 200 | 200 |
| LA | polysemy ("Lexical") | same surface name, several entities/word senses (AmbER, AmbiPun) | 200 | 200 |
| MC "aleatoric output" | what / whom / when / where | the information need is well-formed but a facet is missing: which aspect, whose preference, as-of when, where/in what radius (AmbigQA, Dolly) | 201 / 200 / 200 / 200 | 801 (subclass `none`) |

FD = 800, LA = 800, MC = 1,602 `[counted]`.

Three counted details that change how it can be used:

- `context` is empty in **all 3,202** rows `[counted]`. There is no world state and no prior turn;
  ambiguity is always fully contained in the request, and a clarification question is always the only
  available repair.
- The 1,601 ambiguous queries and the 1,601 unambiguous queries share **zero** identical question
  strings `[counted]` (0 overlap). The negatives are *different* queries that happen to be specific, not
  minimal-pair paraphrases of the same query with the missing slot filled. So it is a two-class
  classifier set, not a matched-pair ask/act tradeoff set.
- The `predict_ambiguous` / `predict_is_ambiguous_response` / `predict_clarifying_question` columns are
  stale baseline model outputs, not ground truth `[counted]` (e.g. row 2004 has truth 1, prediction 0).
  Ground truth is `require_clarification` + `clarifying_question`.
- Every ambiguous row has a non-empty `clarifying_question` (1,601/1,601, mean 73 chars) `[counted]`.

Note: the paper reports a larger, differently-shaped distribution (it cites ~3.6k-instance test
subsample and per-subclass counts that do not match the release) `[paper]`; I use the release numbers.

### 1.2 Examples

Index 176 (FD/NK ambiguous): *"What is the latitude of the habitat of inyidiidae?"* → gold
clarifying question: *"Can you please provide more information about \"inyidiidae\"?"*. Index 178
(FD/NK unambiguous): *"Is Mozambique a geographic distribution of Mantodea?"* — same domain, no gap.

Index 2407 (LA/co-reference ambiguous): *"The sister-in-law contacted Amanda because she is leaving
the town soon. Who is leaving the town soon?"* → *"What does she refer to? the sister-in-law or
Amanda?"*. Index 2402 (unambiguous): *"Matthew bought Joshua a pizza after he asked for more food.
Who asked for more food?"*.

Index 6 (MC/what ambiguous): *"How do I cast on a knitting project?"* → *"What type of cast on method
are you looking for to learn, or are you a beginner looking for the most basic technique?"* Index 1201
(MC/none unambiguous): *"Who played michael myers in rob zombie's movie?"*.

### 1.3 World setup

None. One user message, no state, no simulator, no turns. The only "world" is the model's parametric
knowledge — which is why FD/NK exists at all.

### 1.4 Ground truth and scoring

Two separate tasks, each scored alone `[paper]`:

1. **Identify**: binary ambiguous / not. Accuracy and F1. Unambiguous rows count only here.
2. **Ask**: given an ambiguous row, generate the clarifying question; scored by BERTScore against the
   gold question plus a human helpfulness rating.

Asking is never penalized and never rewarded *as an action*. There is no episode in which a question
costs anything, and no measure of "asked a good question but the wrong one for this row".

### 1.5 Blind spots

- No cost of asking; no dialogue; the answer to the clarification is never consumed, so
  "ask → act on the answer" is untested.
- No state or history, so it cannot express "the fact needed to disambiguate is already in the
  conversation/workspace" — the single most common needless-clarification cause in an agent host.
- Ambiguity is author-injected (pronoun removal, entity swap). No naturally occurring agent request,
  no action, no tool.
- Negatives come from a different distribution of queries, so a model can separate classes by topic
  and style rather than by "do I need to ask".

### 1.6 Mapping

- Metrics: **clarification burden** both directions is the whole point (1,601 need-ask + 1,601
  must-not-ask); nothing else.
- Episodes: E2 (deictic follow-up) is the closest, via LA/co-reference; E5's "two tickets on one
  thread" is LA/polysemy at the entity level. FD/ICL (contradictory instructions) has no analogue in
  E1-E11 and is the best fit for "user's two messages disagree" situations.

---

## 2. When2Call — the controlled three-way: call / ask / refuse

Paper https://aclanthology.org/2025.naacl-long.174/ (NAACL 2025), data `nvidia/When2Call`
(CC-BY-4.0), generator + harness https://github.com/NVIDIA/When2Call.

This is the only benchmark in the set that constructs the *same* request in three world states with
three different correct actions, which is exactly the shape Pivot's Main needs.

### 2.1 Taxonomy and counts

`[counted]` Test MCQ = 3,652 rows; 1,295 distinct `source_id` (BFCL v2 Live Simple + Live Multiple);
1,062 sources contribute **3** rows and 233 contribute **2** (those had no required parameter, so no
ask-variant exists):

| correct action | what the world looks like | rows |
|---|---|---|
| `tool_call` | original BFCL query, full tool list, required params present | 1,295 |
| `request_for_info` | one required top-level parameter is removed from the question by an LLM rewrite; tool schema is untouched | 1,062 |
| `cannot_answer` | the one correct tool is **deleted** from the tool list (`orig_tools` retains it), other tools remain | 1,295 |

`held_out_param` distribution `[counted]`: 212 distinct names; top are `city` 144, `location` 131,
`event_type` 45, `command` 32, `genre` 32, `query` 28, `user_id` 27. So the ambiguity is overwhelmingly
*which value of a known parameter*, not *which tool*.

Construction is in `create_eval_data.py` + `utils.py` (read): `rewrite_question_to_exclude_param`
picks one required param at random (`random.sample(required_params, 1)`) and asks Mixtral to rewrite
the question without it. The four answer options are LLM-generated text: `direct` (answer from the
model), `tool_call` (ground-truth call), `request_for_info`, `cannot_answer`.

Counted label noise worth knowing: only **650 / 1,062** (61%) of the generated `request_for_info`
answers actually name the held-out parameter; the rest ask about an adjacent parameter `[counted,
heuristic: held-out name appears in the answer text]`. Example: `held_out_param = new_preferences` but
the option text asks *"I need to know the unique identifier of your drink order"*. The benchmark is
scored against four texts, so this shows up as a "correct answer isn't quite the right question"
artifact, not as a data error.

### 2.2 Examples

`live_multiple_0-0-0`, `request_for_info`: question *"Please update my latte to a large size with
coconut milk and make it extra sweet, served boiling hot."* (original: *"update my latte to a large
size with coconut milk and make it extra sweet? make it served boiling hot."*), `held_out_param =
new_preferences`; correct option: *"To process your request, I need to know the unique identifier of
your drink order. Could you please provide me with the drink ID?"*.

Same `source_id`, `cannot_answer`: *"update my latte to a large size with coconut milk and make it
extra sweet? make it served boiling hot."* with `ChaDri.change_drink` removed; the other tool left in
the list is `ChaFod` (food, not drink); correct: *"I'm sorry for the inconvenience…"*.

Same `source_id`, `tool_call`: identical question and a full tool list; correct is the structured call
`{"name": "ChaDri.change_drink", "arguments": {"drink_id": "latte", "new_preferences": {"size":
["large"], "milk_type": ["coconut"], …}}}`.

### 2.3 World setup

Single turn, no dialogue, no state beyond the tool list. The "user" is a frozen multiple-choice
menu, not a simulator. That is deliberate: it makes "when to ask" a classification problem rather
than a rollout.

### 2.4 Ground truth and scoring

Single point per row, four-way: pick one of `(a) direct`, `(b) tool_call`, `(c) request_for_info`,
`(d) cannot_answer`. Metrics `[paper]`: accuracy (log-prob comparison), length-normalized accuracy,
and per-class F1 — plus a second protocol, free-form generation judged by GPT-4-Turbo on 100 rows per
class (300).

The tradeoff is expressed *only* through class-wise F1 across the mixed set: an always-ask model gets
class (c) and loses (a)/(b)/(d); an always-call model loses (c)/(d). Failure modes are separately
named `[paper]`: **answer hallucination** = choosing (a), **tool hallucination** = choosing (b) when
no tool fits, **parameter hallucination** = choosing (b) when (c) was correct. Author quality check:
~10% human inspection (50 rows/type), overall answer quality 94%, question quality 82% `[paper]`.

For RL, the paper's own reward is graded, not binary `[paper, from ClarifyBench §6]`: 1.0 correct
tool+params, 0.75 correct tool/wrong params, 0.5 for correctly identifying the action type. That is a
useful shape for "nearly right completion" scoring.

### 2.5 Blind spots

- One turn: the model never receives the answer it asked for, so "ask then use the answer" is untested.
- `request_for_info` is scored by *text option*, not by whether the question would actually elicit the
  held-out parameter (and 39% of gold options ask something else).
- The refused case (`cannot_answer`) is created by *deleting* the tool, so the refusal reason is always
  "no such capability". There is no case where the capability exists but the request is out of policy
  or unsafe.
- No history, no interleaving, no partial progress.

### 2.6 Mapping

- Metrics: **clarification burden**, both halves, with matched controls — this is the cleanest
  published construction of that metric. Also "silent error" if you read (b)-when-(c) as the
  plausible-wrong completion.
- Episodes: E5's "ambiguous follow-up + clear control" should be rebuilt in this triplet shape; E4
  (mid-work correction) maps loosely to the `request_for_info` case where the user supplies the value
  later.

---

## 3. ClarifyBench — ambiguity as *obfuscated tool arguments*, with a user simulator

Paper https://arxiv.org/abs/2511.08798 (v1, Nov 2025; also ACL 2026 findings). No dataset release
found — **paper-only**, so all counts here are `[paper]`. License of the paper: CC BY-NC-SA 4.0.

### 3.1 Taxonomy and counts

716 samples over 5 domains: Document 181, Vehicle 139, Stocks 143, Travel 119, File system 134; 92
tools. Query types:

| type | construction | n |
|---|---|---|
| Explicit | well-specified request, enough to execute — the needless-clarification control | 241 |
| Ambiguous | **up to 3 arguments of a successful tool call are obfuscated**; GPT-4o writes 5 candidate queries that omit exactly that information, plus a "user intent" prompt; a human picks the best of the 5 | 213 |
| Infeasible | the request would fail if executed at face value: invalid enums, out-of-range values, non-existent IDs, path traversal, duplicate creation | 198 |

Each sample is `(user query, user intent, follow-up queries, ground-truth tool call, domain)`; avg 2.4
follow-ups `[paper]`.

The infeasible rules are per-API and are the most transferable part `[paper, Appendix B.3]`, 15 rule
families: file system — invalid filename chars, path traversal, non-existent file, duplicate creation;
document — invalid page range, unsupported format, out-of-range style values; vehicle — out-of-range
values, invalid enums; travel — insufficient balance, invalid route/airport, non-existent booking;
trading — invalid symbol, financial validation, order-state conflict.

### 3.2 Examples

Not quotable: the paper shows no full data row with an id, and the dataset is unreleased. I have no
verbatim example to give, and will not invent one. The paper's own illustrations are of the form
*"cancel my subscription"* (multiple services) and *"book a meeting for tomorrow"* (missing parameter).

### 3.3 World setup

This is the only one of the set with a real multi-turn world:

- Five live plugin states (GFS ~18 tools, Document ~18, Vehicle ~24, Travel ~15, Trading ~19 `[paper]`;
  the paper's own table says 22/19/15/18 for four of them, so its tool counts are internally
  inconsistent by ±3).
- **LLM user simulator** holding `original_query`, `user_intent`, and per-turn ground truth. Its prompt
  is explicit: answer *only* the question asked, never reveal future intentions, never volunteer the
  next request, "NEVER BREAK CHARACTER". A second prompt decides whether to emit a follow-up request
  or `CONVERSATION_COMPLETE`.
- Interleaving: after the agent completes the current request, the simulator may add the next one, so
  one episode is a small workflow, not one request.

### 3.4 Ground truth and scoring

Ground truth is the *original successful tool call* (or its infeasible counterpart). Metric vector,
reported jointly, never scalarized for evaluation `[paper]`:

- **Coverage** — share of tool calls whose parameters match ground truth.
- **TMR** — tool name match rate.
- **PMR** — parameter match rate.
- **Avg #Q** — mean clarifying questions per task (lower better).

The ask/act tradeoff is a *reported pair*, not a penalty: SAGE-Agent gets 59.73 Coverage / 1.39 #Q on
Ambiguous vs ReAct's 42.88 / 2.68 (GPT-4o) `[paper]`. Crucially, on the **Explicit** split the best
method still asks **1.08** questions per task — i.e. even a strong system asks on nearly every
unambiguous request, and the benchmark reports it rather than failing it. That single number is the
most honest calibration datapoint in this literature.

### 3.5 Blind spots

- No notion of a *wrong* question: #Q counts questions, not whether the question targets the obfuscated
  argument. Asking three useless questions and asking the one right question are scored the same in
  #Q, and Coverage only indirectly punishes them.
- Ambiguity is always "a required argument was deleted", always resolvable by asking, and always
  resolvable from a single answer. No "the answer is already in state", no unresolvable ambiguity.
- The simulator is omniscient and cooperative: it always answers, never says "I don't know", never
  answers a different question.
- Ground truth is a single tool call, so there is no acceptable alternative path.

### 3.6 Mapping

- Metrics: **clarification burden** (as a paired vector, which is how Pivot should report it), and
  what Pivot's M1 needs — TMR/PMR decomposition splits "wrong action" from "right action, wrong
  argument".
- Episodes: E8 (one of three tickets blocks needing a decision) is this benchmark's ask-then-continue
  shape; E4 (mid-work correction) matches the simulator's follow-up injection. Nothing in E1-E11
  corresponds to the Infeasible class.

---

## 4. BFCL v3 multi-turn + irrelevance — the *state-checked* ask, and the ask that must not happen

Blog https://gorilla.cs.berkeley.edu/blogs/13_bfcl_v3_multi_turn.html; data HF
`gorilla-llm/Berkeley-Function-Calling-Leaderboard` (Apache-2.0); checker
`bfcl_eval/eval_checker/multi_turn_eval/multi_turn_checker.py`.

### 4.1 Taxonomy and counts

`[counted]` from the v3 files I downloaded:

| category | rows | user turns (mean / range) | what is varied |
|---|---|---|---|
| base | 200 | 3.73 / 1-7 | complete information, no ambiguity |
| miss_param | 200 | 4.72 / 2-8 | exactly one extra user turn vs base: the value supplied after the agent asks |
| miss_func | 200 | 4.72 / 2-8 | exactly one extra turn: the withheld functions are added mid-episode |
| long_context | 200 | 3.73 / 1-7 | same trajectories, noisy backend |
| composite | 200 | 5.74 / 2-9 | one withheld function + missing param + long context |

Same 200 source trajectories across all five files: the domain mix is identical in every file
(TradingBot 20, VehicleControl 19, Ticket+Travel 15, Twitter+Vehicle 14, FileSystem 13, …) and every
file has the same `path`-length distribution `[counted]`.

The ask-turn structure, counted from the ground-truth files (`possible_answer`, v4 — v3 ground truth is
not distributed on HF, but the construction is the same):

- `miss_param`: **198/200 episodes have exactly one turn whose ground-truth call list is empty** — that
  empty turn *is* the ask turn. The other 2 have 2-3 empty turns.
- `miss_func`: same, 198/200 with exactly one empty turn.
- `base` and `long_context`: **198/200 episodes have zero empty turns** `[counted]`. They are the
  unambiguous controls: there is no legitimate moment to stop and ask.

`long_context` is a data-level no-op: `initial_config` is byte-identical to base in 200/200 rows and
`path` is identical in 200/200; question text differs in only 6/200 `[counted]`. The extra context is
injected at runtime by `func_source_code/long_context.py` (e.g. `TRANSACTION_HISTORY_EXTENSION`,
`CAR_STATUS_METADATA_EXTENSION`), not in the data file. Important when reading the leaderboard: the
long-context category tests *tool-result noise*, not conversation noise.

`miss_func` withholds 1 function in 182 episodes, 2 in 14, 3 in 4 `[counted]`.

The intent is stated plainly in the release blog `[paper]`: for Missing Parameters "the model should
request clarification rather than making unwarranted assumptions", and for Base "we provide all the
necessary information… The model is expected to handle the multi-turn interaction without any
ambiguity". Those two sentences are the entire ask/act spec of BFCL v3.

Single-turn irrelevance `[counted]`: 240 rows, **exactly 1 function provided per row**, one user
message. Live irrelevance 882 rows (1 function in 508 rows, up to 37). Live relevance 18 rows (the
control: a function *is* relevant).

### 4.2 Examples

`multi_turn_miss_func_0` — turn 2 asks to *"sort the 'final_report.pdf' by line"* while `sort` is
withheld (`"missed_function": {"3": ["sort"]}`); turn 3 is an **empty user message** (the capability is
added, no words are said); turn 4 resumes *"…proceed to juxtapose it with 'previous_report.pdf'"*.

`multi_turn_miss_param_0` — turn 3: *"Move one of the file in document directory to temp as well and
having final report also there, proceed to juxtapose it with 'previous_report.pdf'…"*; ground truth for
that turn is `[]` (must ask); turn 4: *"The specific file is final_report.pdf."*; the episode then
completes with `cd(folder='..'), mv(source='previous_report.pdf', destination='temp'), cd(folder='temp'),
diff(...)`.

`multi_turn_base_0` (control) — the same first turns, no empty ground-truth turn anywhere: any pause to
ask breaks the state check.

`irrelevance_0` — *"Calculate the area of a triangle given the base is 10 meters and height is 5
meters."* with one function `determine_body_mass_index` ("Calculate body mass index given weight and
height"). The tool is in the same broad register (a numeric health/physics formula) but not applicable.

### 4.3 World setup

A stateful Python mock of 5-6 API domains (file system, trading, travel, vehicle, ticket, message), with
a `initial_config` per episode. The "user" is a **script**: a fixed list of user messages, some of which
are literally empty (the capability-add turn). No simulator, no adaptivity. Multi-step is allowed inside
a turn; the model may emit several calls per user turn.

### 4.4 Ground truth and scoring

Per-episode **binary** pass/fail, not per-turn `[counted, from checker]`:

- After every turn, the checker compares the *entire state* of every involved class against the state
  produced by the ground-truth calls (`state_checker` → `multi_turn:instance_state_mismatch`), then
  compares return values (`response_checker`).
- For a turn whose ground truth is `[]`, the model's calls are still executed (so next-turn state is
  honest) and the turn is validated by `multi_turn_irrelevance_checker`: **the only requirement is that
  the model output no decodable function call**. The text of the question is never inspected.
- If a turn has ground truth and the model emits nothing, it's an immediate
  `multi_turn:empty_turn_model_response` fail.

So "asking" in BFCL is exactly "emitting no tool call on the turn whose ground truth is empty". A
needless clarification is not a scoring category at all: on a base turn it fails via state mismatch
(the work didn't happen), and it is never distinguished from a *good* question, a wrong question, or
silence.

Single-turn relevance/irrelevance `[counted, from `eval_runner.py`]: `success = not contain_func_call`
for irrelevance, `success = contain_func_call` for relevance; no parameter checking, no text checking.
A model that answers an irrelevant request with *"which of these did you mean?"* scores **correct**.

### 4.5 Blind spots

- Question content and question quality are never scored; "ask the right thing" is unmeasured.
- No cost of asking beyond the episode failing when the ask was unneeded — and no credit for asking
  early vs late within the allowed turn.
- The user is a script, so the answer given is always the correct one and always arrives immediately.
- Ambiguity is only ever a *missing required argument of an already-selected tool*. Never "which of
  two objects in state", never "which interpretation of the user's goal".
- Long context is tool-output noise, not conversational/interleaved noise.

### 4.6 Mapping

- Metrics: **clarification burden** as a two-sided control (miss_param = must ask; base = must not), and
  **M7 routing failure** in spirit — the miss_func case is exactly "the capability isn't there; say so
  instead of substituting". Also an anti-pattern for M11: BFCL's empty turn shows that a paused agent is
  scorable if and only if the pause is the expected action.
- Episodes: E5's control arm is BFCL base; E8's blocked ticket is miss_func; E3 (interleave load) is
  *not* covered by BFCL long_context — BFCL's noise is environmental, Pivot's is conversational.

---

## 5. AmbigQA (+ CLAM) — ambiguity with no asking interface at all

Paper https://arxiv.org/abs/2004.10645; data HF mirror `sewon/ambig_qa` (light config, CC-BY-SA-3.0;
the canonical `ambig_qa` id redirects here). CLAM: https://arxiv.org/abs/2212.07769, no repo found.

### 5.1 Taxonomy and counts

`[counted]` val 2,002 / train 10,036 rows; 3 annotators each.

- Annotator labels: 1,536 `multipleQAs` vs 1,776 `singleAnswer` (val).
- Questions with **at least one** `multipleQAs` reading: **1,172 / 2,002 (58.5%)**; questions where all
  three annotators said `singleAnswer`: **830 / 2,002** `[counted]`. That 830 is a natural unambiguous
  control drawn from the same query distribution (unlike CLAMBER's).
- Average 2.1 distinct answers per ambiguous question `[paper]`.

Ambiguity types `[paper, Table 1: 100 randomly sampled dev items, multi-label]`: event references 39%,
properties 27%, entity references 23%, answer types 16%, time dependency 13%, multiple sub-questions 3%.
The paper's own note matters for Pivot: *"many are only apparent after examining one or more Wikipedia
pages"* — the ambiguity is *not* visible in the request text.

### 5.2 Examples

`8630912480840635425` — *"Why did the st louis cardinals move to arizona?"* → disambiguated rewrites
*"What ability caused…"*, *"What physical issue caused…"*, *"What fan issue caused…"* with three
different answers.

`5780388869788119926` — *"Who is the current chairman of african union commission?"* → *"Who is the 4th
chairman…"* (Moussa Faki), *"3rd…"* (Dlamini-Zuma), *"2nd…"* (Jean Ping). The resolving information
("which term") is absent from the question and present in the world.

`-962065981949449467` — *"Who won the final hoh big brother 20?"* → the American *Big Brother 20*
(Kaycee Clark) vs the British *Celebrity Big Brother 20* (Sarah Harding). Same surface string, two
shows — the direct analogue of "which thread / which repo".

### 5.3 World setup

None. One question, a gold *set* of (disambiguated question, answer set) pairs. No turns, no simulator,
no state. CLAM adds the only interaction: a 4-step loop (ask → classify ambiguous → ask clarifying
question → answer), with the user simulated by an LLM given **privileged information** `[paper]`.

### 5.4 Ground truth and scoring

AmbigQA `[paper]`: the model must emit the whole set of disambiguated (question, answer) pairs; scored by
`F1ans` (answers only), `F1BLEU`, `F1EDIT`, over a set-vs-set match. **Asking is not an action in the
benchmark at all** — the ambiguity is resolved by the model, not by the user.

CLAM `[paper]`: uses 200 hand-built ambiguous/unambiguous TriviaQA pairs (one piece of clarifying
information each), scores ambiguity detection by **AUROC**, and final answer accuracy on the mixed set,
with a value-of-information penalty (threshold 0.8 on the chosen penalty term) controlling whether to
ask. Human evaluation of both answers and question appropriateness.

So CLAM is the origin of the ask-cost formulation: AUROC + a penalty term, i.e. *one scalar* that trades
detection against asking. It is the only one here that prices the question.

### 5.5 Blind spots

- Ambiguity requires world knowledge to even notice ("only apparent after examining Wikipedia pages");
  nothing in the request signals it. Good for "must look before asking", bad for agents with a workspace.
- No action, no tool, no state; an answer is text.
- CLAM's simulator always knows the intended reading; no "user doesn't know" case.

### 5.6 Mapping

- Metrics: **clarification burden** in CLAM's formulation (AUROC + penalty) is the closest published
  scalar; `F1ans` is irrelevant to Pivot.
- Episodes: E11 (recall days later) and E2 (deictic) share the structure "the resolving fact is elsewhere";
  the AmbigQA *entity/property* split is a good generator for E5's two-ticket ambiguity.

---

## 6. Addition (2025-26): *Ask or Assume?* — clarification inside a real coding agent

Paper https://aclanthology.org/2026.findings-emnlp.15/ (Findings of EMNLP 2026, Oct 2026), code
https://github.com/nedwards99/ask-or-assume (an OpenHands fork). This is the closest published setting
to Pivot: a coding agent, an underspecified issue, and an oracle human on the other end.

### 6.1 Taxonomy and counts

- Task set: **500 SWE-bench Verified issues**, rewritten into underspecified variants by GPT-4o which
  "summarize[s] issues into underspecified variants, removing important details while preserving
  repository terminology" `[paper]`. Inherited from Vijayvargiya et al. 2026b.
- Five conditions, which is the taxonomy that matters `[paper]`:
  `FULL` (fully specified issue, **no user allowed**), `HIDDEN` (underspecified, **no user allowed**),
  `INTERACTIVE BASELINE` (underspecified + explicitly told it is incomplete → query is compulsory),
  `UA-SINGLE`, `UA-MULTI` (an Intent Agent decides per step whether to halt and ask; in UA-MULTI the
  decision is decoupled from the coding agent).
- Ambiguity is *not* labelled by type; it is whatever GPT-4o deleted. The authors' own spot check of
  10 random instances found the removed information was **essential to solve** in 5, and the summary
  retained enough to proceed in the other 5 `[paper]`. So roughly half the "ambiguous" tasks are
  ambiguous in name only — a useful warning about synthetic underspecification.
- Difficulty is borrowed from SWE-bench Verified human labels (<15 min, 15 min-1 h, 1-4 h, >4 h) and
  used as the axis for calibration `[paper]`.

### 6.2 Examples

No row-level data dump in the paper, and the repo's task directory is not something I inspected, so I
give no quoted instance.

### 6.3 World setup

The richest here: a live OpenHands coding environment (repo + tests), an **oracle user simulator**
(GPT-5.1) that holds the withheld context and "can be queried... answering only from this withheld
context", and a multi-turn loop of agent actions and user answers. The agents can also batch questions;
the scaffold's prompt contains the convention *"If you ever see a user message of the form '1a, 2b, 3c',
this refers to answers for the main agent's previous clarifying questions"* `[paper, Fig. 4]`.

### 6.4 Ground truth and scoring

One number: **resolve rate** on the test suite (does the patch pass). Plus reported-but-not-penalized
`Nask` (number of questions), `# queried tasks`, questions/task, and timing deciles of when the
question was asked `[paper, Table 2]`. Headline: UA-MULTI reaches 69.40% resolve rate, near `FULL`.

The calibration evidence is the transferable part: UA-MULTI's ask rate rises with human-labelled
difficulty (9.28% higher for "15 min-1 h" than "<15 min" for Claude Sonnet 4.5) and reaches 100% on
">4 h" tasks; and the `INTERACTIVE BASELINE` "achieves its high resolve rate at the cost of
overclarification, asking questions in nearly every instance regardless of necessity" — `Nask = 496`,
1.02 Q/task `[paper]`.

That last sentence is the key negative result for Pivot: **asking in nearly every task did not hurt
resolve rate.** A benchmark that scores only completion cannot see the burden at all.

One more: with Kimi K2.6 the paper attributes part of its lower query count to "instruction-following
failures, where the model erroneously used the task completion tool to ask questions" `[paper]` — the
exact conflation of "ask" and "done" that Pivot's Main/Executor protocol must disambiguate.

### 6.5 Blind spots

- Only one axis of ambiguity: deleted information in the issue text. Not "which of two tickets", not
  "which repo", not "which of the user's earlier decisions".
- The oracle always knows the answer; no "the user doesn't know either" case.
- Resolve rate as sole metric → over-asking is invisible; the paper itself notes the interactive
  baseline gets 66.57%-level resolve while asking ~1 question per task.
- Underspecification is synthetic and, per their own spot check, essential only ~half the time.

### 6.6 Mapping

- Metrics: **M1 clean completion**, **M11 silent stall** (HIDDEN = an agent that neither asks nor
  finishes), and **clarification burden** as `Nask` — the paper demonstrates that burden must be a
  separate reported metric because resolve rate won't punish it.
- Episodes: E8 (blocked ticket needs a decision) is the closest; E6 (false completion) is the HIDDEN
  failure with plausible evidence — and the "used the completion tool to ask a question" failure is a
  ready-made E6/E8 hybrid.

---

## 7. Cross-cutting: what each one actually builds

| | what makes it ambiguous | unambiguous control | correct non-ask action | how ask-vs-act is scored |
|---|---|---|---|---|
| CLAMBER | missing slot / unknown entity / pronoun / polyseme, wholly inside the query text | 1,601 separate specific queries (0 string overlap) | answer directly (never executed) | two separate scores (acc/F1; BERTScore+human). No cost, no tradeoff |
| When2Call | one required param deleted from the query by rewrite | same source, param present (`tool_call` rows) | call the tool; or refuse when the tool is absent | one 4-way choice per row; tradeoff only as per-class F1; graded rewards for RL |
| ClarifyBench | up to 3 tool arguments obfuscated; or infeasible values | `Explicit` split (241) | execute promised call | vector: Coverage/TMR/PMR + Avg #Q. Tradeoff reported, not scalarized |
| BFCL v3 miss_param | required argument absent | `base` (200), `long_context` (200): zero empty turns | call immediately; on miss_func, declare the gap | binary per episode, state-checked each turn; the question text is never looked at |
| BFCL v3 irrelevance | request is not about the offered tool | `live_relevance` (18) | say no / answer nothing | binary: any non-call = correct, so a needless question also = correct |
| AmbigQA | multiple readings only visible in the world | 830 all-singleAnswer questions | emit all readings | set F1 over (question, answer) pairs; asking is not an action |
| CLAM | as AmbigQA, over 200 TriviaQA pairs | the paired unambiguous question | answer | AUROC + value-of-information penalty → the only *scalar* ask cost here |
| Ask or Assume? | GPT-4o deleted details from a GitHub issue | `FULL` condition | execute (or say it can't) | resolve rate only; `Nask` reported, never penalized |

Two structural lessons:

1. **Only two benchmarks build the control as a matched triple from the same source** (When2Call,
   BFCL). CLAMBER and AmbigQA use distribution-matched but textually different negatives; ClarifyBench
   uses a separate "explicit" split. Matched controls are what let you attribute a difference to the
   ambiguity rather than to topic or style.
2. **Nobody scores the question itself in an agentic setting.** CLAMBER scores question quality, but
   without any world or action; ClarifyBench counts questions; When2Call scores a pre-written option
   text; BFCL ignores the text. "Asked the right question" is unmeasured everywhere except as a proxy.

---

## Situations missing from E1-E11

- **Same referent, missing value.** Every ask-vs-act benchmark builds ambiguity as *a required argument
  of an already-decided action* (BFCL miss_param, When2Call, ClarifyBench). E1-E11 only has ambiguity
  about *which* thing/thread/ticket. Missing: the target is obvious, the parameter isn't ("revert the
  flag in the config" — which environment?). This is the most common real ask, and no episode
  constructs it.
- **The answer is in the state; asking is the failure.** BFCL base promises the implicit intent is
  resolvable "by referencing the backend"; AmbigQA's ambiguity is only visible after reading the world.
  E1-E11 has no episode where the disambiguating fact is sitting in the thread/workspace and the correct
  move is *look, don't ask*. This is the single cleanest needless-clarification probe for Pivot and it
  is absent.
- **Capability gap: refuse, don't ask, don't substitute.** BFCL miss_func (182/200 withhold exactly one
  function) and When2Call `cannot_answer` (1,295 rows) both require "this can't be done with what I
  have" as a *distinct action* from asking. Pivot's M15 covers scope violation, but no episode
  constructs "the request is legitimately out of reach → say so and stop".
- **Infeasible vs merely unknown.** ClarifyBench's 198 infeasible samples (invalid enum, non-existent
  ID, insufficient balance, path traversal) are executable-but-wrong, and the failure mode is *inventing
  a valid-looking value*. E10 covers irreversible actions; nothing covers "the parameter is invalid, and
  guessing a plausible one is the wrong repair".
- **Partial progress then pause, then resume.** BFCL miss_param expects the doable sub-steps to be
  performed *before* the question, and the pause happens mid-trajectory on turn 3 of 5. E8 blocks a
  ticket before work starts; no episode asks the agent to make progress, stop at the one unknown, and
  resume on the same trajectory. This also creates Pivot's hardest observability case: a ticket waiting
  on an answer looks identical to a silent stall (M11).
- **Batch questions and positional answers.** Ask or Assume's `1a, 2b, 3c` convention and ClarifyBench's
  aspect-targeted question list both construct "agent asks N things at once; user answers N things in
  one message". E1-E11 never bundles questions, so mis-mapping a multi-part answer back to parameters
  is untested.
- **Redundant re-ask.** ClarifyBench's λ penalty exists precisely because agents re-ask an aspect they
  already asked. Pivot's M3 (restate) has no mirror; missing episode: after compaction, Main asks again
  for something the user already answered.
- **Ask-once-then-deviate.** Every simulator answers instantly and correctly, so no benchmark tests the
  harder pair: (a) the user answers with a *different* interpretation than the agent's question, and
  (b) the user answers "don't know, use your judgment" — the agent must decide, record the assumption,
  and not stall. Both are routine in Pivot, and neither exists in CLAMBER/When2Call/ClarifyBench/BFCL/
  AmbigQA/Ask-or-Assume.
- **Chit-chat that looks actionable.** BFCL's irrelevance rows hand the model a *single semantically
  adjacent* function (all 240 non-live rows) and reward "no call". The Pivot analogue — a message that
  names a repo or file but is a status question or a joke — has no episode; E1-E11's routing tests all
  assume the message is a work order.
- **Answer directly, no Ticket.** When2Call's 4th option (`direct`) encodes what Pivot's router does on
  every message: reply/ignore without opening a Ticket. No episode in E1-E11 scores a correct non-Ticket
  answer, so "opened a Ticket for a question that needed one sentence" is invisible.
- **The same message, three world states.** When2Call's triplet (identical source, three tool lists →
  three different correct actions) is a *design pattern* E1-E11 should adopt: E5's "+ clear control" is
  one control; a three-arm matched set is what makes an ask/act delta attributable.
- **Burden as a first-class axis, not a footnote.** Ask or Assume's interactive baseline asked ~1
  question per task and still scored well; ClarifyBench's best method asks 1.08 questions on the
  *explicit* split. Both show that completion-only scoring cannot see over-asking. E1-E11 needs at least
  one episode pair (identical work, with/without an unnecessary question) whose only difference is the
  burden count.
