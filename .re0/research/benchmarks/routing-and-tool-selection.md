# Routing / tool-selection benchmarks for Pivot's Main Session decision

Angle: datasets whose *inputs* can be reshaped into "a message arrives while N Tickets are open" and whose *labels* map onto Pivot's five decisions.

Decision codes used below:

- `NEW` = start a new Ticket
- `ATTACH` = deliver into an open Ticket (follow-up)
- `RESUME` = reopen an ended Ticket
- `IGNORE` = no action (chatter, out-of-scope, already handled)
- `ASK` = one clarifying question (ambiguous among open Tickets, or missing parameter)

No benchmark labels all five. Every entry below therefore needs a label-derivation transform; what changes is how much of the label is already in the data.

---

## A. Function / tool selection datasets

### 1. BFCL (Berkeley Function Calling Leaderboard) v3 / v4

- **Measures**: correct function selection and argument construction; v3 adds multi-turn (user<->assistant) and multi-step (assistant<->system) tool use with state-based checking instead of pure AST match. [blog](https://gorilla.cs.berkeley.edu/blogs/13_bfcl_v3_multi_turn.html)
- **Data / size**: v3 published composition: 4,441 scored entries; non-live 1,390 (incl. 240 irrelevance); live 2,251 (incl. 882 live irrelevance, 18 live relevance); multi-turn 800 (base 200, augmented 600 per the leaderboard tree, while the blog text describes four 200-item augmented sets: missing-parameter, missing-function, long-context, composite). [blog](https://gorilla.cs.berkeley.edu/blogs/13_bfcl_v3_multi_turn.html)
- **Relevance / irrelevance is first class**: the irrelevance split is exactly the "should the system act at all" question. v4 adds agentic web-search, memory and format sensitivity. [leaderboard](https://gorilla.cs.berkeley.edu/leaderboard.html)
- **License**: Apache-2.0 (dataset card). [HF](https://huggingface.co/datasets/gorilla-llm/Berkeley-Function-Calling-Leaderboard)
- **Download**: HF dataset above; code `ShishirPatil/gorilla` `berkeley-function-call-leaderboard`; `bfcl-eval` on PyPI. [PyPI](https://pypi.org/project/bfcl-eval/)
- **Metric**: per-category accuracy; single-turn via AST match, multi-turn via final API/system state. [blog](https://gorilla.cs.berkeley.edu/blogs/13_bfcl_v3_multi_turn.html)
- **Adaptation**: replace the function list with the open-Ticket list (id, title, last state). Base multi-turn turns `t>0` become `ATTACH` gold; each conversation's first turn is `NEW`; irrelevance items become `IGNORE`; missing-parameter items become `ASK` (the missing arg is what to ask about); missing-function items become `ASK`/escalate. For `RESUME`, splice: take a conversation that ended at turn k and present turn k+2 with the ended Ticket in the list, gold `RESUME`. Ratings: effort **medium**, fit **good** -- the only public dataset that already spells out act / don't-act / ask-under-missing-parameter as separate labelled categories.

### 2. MetaTool / ToolE

- **Measures**: "tool usage awareness" (should a tool be used at all) plus tool selection in four settings: similar choices, specific scenario, reliability issues, multi-tool. [arXiv](https://arxiv.org/abs/2310.03128)
- **Data / size**: `ToolE` dataset of user queries that may or may not trigger tool use, single- and multi-tool. Exact query count not verified (secondary sources say roughly 21k queries / 43 tools). [repo](https://github.com/HowieHwong/MetaTool)
- **License**: unverified (repo `HowieHwong/MetaTool`; raw README fetch returned 404 on `main`).
- **Metric**: awareness accuracy and selection accuracy per subtask. [arXiv](https://arxiv.org/abs/2310.03128)
- **Adaptation**: the awareness split is a near-perfect `IGNORE` vs `NEW` binary. Give the model N synthetic open Tickets (irrelevant decoys) and score: decoy-resistant `IGNORE`, correct `NEW`, and `ASK` when the query matches two Tickets equally. Tool->Ticket substitution is mechanical because each item ships with a candidate tool list. Ratings: effort **low**, fit **good** -- purpose-built for "act or not, and which one".

### 3. MCP-Bench

- **Measures**: tool discovery, selection and multi-step coordination across real MCP servers, single- and multi-server settings. [repo](https://github.com/Accenture/mcp-bench/)
- **Data / size**: 28 MCP servers; task files for 1-server, 2-server and 3-server combinations (`tasks/mcpbench_tasks_*_runner_format.json`); total task count not verified from the fetched README. [repo](https://github.com/Accenture/mcp-bench/)
- **License**: Apache-2.0 (badge in README). [repo](https://github.com/Accenture/mcp-bench/)
- **Metric**: composite of rule-based schema checks and LLM-judge (o4-mini) scores for task completion, tool usage and planning; overall score = 0-1 average. [repo](https://github.com/Accenture/mcp-bench/)
- **Adaptation**: server selection ~ Ticket selection when Tickets are long-lived workers with different tool grants. Multi-server tasks are the honest analogue of "this message touches two open Tickets" -> gold `ASK`, or split into two Tickets. Ratings: effort **high** (LLM judge, live servers, API keys), fit **partial** -- evaluates execution quality, not the routing decision.

### 4. MCP-Universe

- **Measures**: long-horizon task completion against real MCP servers with large, unfamiliar tool spaces. 6 domains / 11 MCP servers (Location Navigation, Repository Management, Financial Analysis, 3D Design, Browser Automation, Web Searching). [arXiv](https://arxiv.org/abs/2508.14704)
- **Data / size**: 6 domains, 11 servers; per-domain task count not stated in the abstract. [arXiv](https://arxiv.org/abs/2508.14704)
- **License**: unverified.
- **Metric**: execution-based evaluators -- format compliance, static content matching, dynamic time-sensitive ground truth; reported as % task success (GPT-5 43.72%). [arXiv](https://arxiv.org/abs/2508.14704)
- **Adaptation**: weak fit for routing; its value is as a *distractor generator* -- real MCP tool spaces give realistic "open Tickets" with overlapping capabilities. Ratings: effort **high**, fit **poor**.

### 5. MCPToolBench++

- **Measures**: single-step and multi-step MCP tool calls across 6 categories (Browser, File System, Search, Map, Finance, Pay). [HF](https://huggingface.co/datasets/MCPToolBench/MCPToolBenchPP)
- **Data / size**: 1,509 instances / 87 tools / ~25k total tool-definition tokens in the published table (Browser 187, File System 241, Search 181, Map 500, Finance 90, Pay 310); claims 4k+ MCP servers across 45+ categories overall. [HF](https://huggingface.co/datasets/MCPToolBench/MCPToolBenchPP)
- **License**: unverified.
- **Metric**: AST accuracy and pass@k (k=1,3), with an LLM judge. [HF](https://huggingface.co/datasets/MCPToolBench/MCPToolBenchPP)
- **Adaptation**: AST accuracy on *which* tool is chosen translates directly to selecting among N Tickets; the category split gives a natural train/test split for a router. Ratings: effort **medium**, fit **partial** -- one tool per task, no notion of an ongoing task.

### 6. NESTFUL

- **Measures**: nested sequences of API calls where one call's output feeds the next. [repo](https://github.com/IBM/NESTFUL)
- **Data / size**: 1,861 evaluation items in `data_v2/nestful_data.jsonl`, plus executable function implementations. [repo](https://github.com/IBM/NESTFUL)
- **License**: unverified (repo root). HF dataset card exists. [HF](https://huggingface.co/datasets/ibm-research/nestful)
- **Metric**: sequence-level scoring of generated calls against gold sequences via `src/scorer.py`. [repo](https://github.com/IBM/NESTFUL)
- **Adaptation**: useful only for the `RESUME`/continuation shape -- a partially executed chain is "an open Ticket mid-plan", and the next message either continues that chain (`ATTACH`) or starts a fresh one. Ratings: effort **high**, fit **poor** -- single user, no competing tasks, no ambiguity.

### 7. API-Bank

- **Measures**: plan / retrieve / call APIs over a runnable system of 73 APIs, in three ability levels (call, retrieve+call, plan). [repo](https://github.com/AlibabaResearch/DAMO-ConvAI/tree/main/api-bank)
- **Data / size**: 73 API tools; 314 annotated tool-use dialogues with 753 API calls for evaluation; 1,888 training dialogues drawn from 2,138 APIs across 1,000 domains. [repo](https://github.com/AlibabaResearch/DAMO-ConvAI/tree/main/api-bank)
- **License**: MIT per a secondary eval catalogue; not checked in the repo LICENSE file -> treat as **unverified**.
- **Metric**: API-call correctness against the recorded call. [catalogue](https://agi-eval.studio/evals/apibank)
- **Adaptation**: level-2 dialogues (retrieve the right API, then call) map to `ATTACH`-to-the-right-Ticket when each Ticket exposes a different API set. Ratings: effort **medium**, fit **partial**.

### 8. ToolBench / StableToolBench

- **Measures**: multi-step tool use over a large crawled API pool; StableToolBench replaces live APIs with a cached/LLM-simulated server so scores are reproducible. [repo](https://github.com/THUNLP-MT/StableToolBench)
- **Data / size**: inherited from ToolBench (thousands of APIs, ~126k+ instructions in the original); StableToolBench adds a MirrorAPI cache and a simulated evaluator. Exact counts not verified from the fetched page. [repo](https://github.com/THUNLP-MT/StableToolBench)
- **License**: Apache-2.0 (repo LICENSE). [LICENSE](https://github.com/THUNLP-MT/StableToolBench/blob/master/LICENSE)
- **Metric**: Solvable Pass Rate and Win Rate judged by GPT-4-class models (the motivation for the benchmark is that live-API judging was unstable). [repo](https://github.com/THUNLP-MT/StableToolBench)
- **Adaptation**: low value for routing -- the hard part here is API grounding, not task identity. Could supply a large distractor tool pool. Ratings: effort **high**, fit **poor**.

### 9. ToolSandbox (stateful, conversational tool use)

- **Measures**: stateful, conversational, interactive tool use with on-policy user simulation and milestone/minefield sub-metrics. [Apple ML](https://machinelearning.apple.com/research/toolsandbox-stateful-conversational-llm-benchmark)
- **Data / size**: scenario count not verified from the fetched abstract page.
- **License**: unverified.
- **Metric**: milestone-based goal progress plus minefield (forbidden-action) violations. [Apple ML](https://machinelearning.apple.com/research/toolsandbox-stateful-conversational-llm-benchmark)
- **Adaptation**: "minefield" is a useful analogue of Pivot's "must not steal another Ticket's work" -- score whether the router ever attaches a message to a Ticket it may not touch. Ratings: effort **high**, fit **partial**.

---

## B. Agent + user + policy (multi-turn, delegation-shaped)

### 10. tau-bench / tau2-bench / tau3-bench

- **Measures**: a tool-using agent serving a simulated user under a written domain policy; reward compares the final database state with the goal state. [ICLR paper](https://proceedings.iclr.cc/paper_files/paper/2025/file/1b126cc38b8638e07bef37e7b2bb72bf-Paper-Conference.pdf)
- **Data / size**: original repo covers retail and airline (MIT). Current `tau2-bench` README lists domains `airline`, `retail`, `telecom`, `banking_knowledge`, `intake`; benchmark `text-v1` = 6 languages x 3 domains x 50 frozen tasks = 900 calls, `voice-v1` = 50 airline / 114 retail / 114 telecom tasks. [repo](https://github.com/sierra-research/tau2-bench)
- **License**: MIT for tau-bench (repo LICENSE). [repo](https://github.com/sierra-research/tau-bench); the tau2/tau3 LICENSE file exists but its text was not read -> **unverified**.
- **Metric**: task reward from final DB state, aggregated over trials (`pass^k` is reported by the project; definition not verified from a fetched page). [repo](https://github.com/sierra-research/tau2-bench)
- **Adaptation**: the strongest fit for `ATTACH`. Each user turn in a running conversation is a message arriving while one task is open. Transform: take a task, replay to turn k, present k+1 as the incoming Trigger with the open Ticket in the list, gold `ATTACH`; then inject a user turn from a *different* task as a distractor and the gold is still `ATTACH` to the original (or `ASK` if the distractor is genuinely ambiguous). Policy text supplies the "when to ask vs act" rubric for `ASK`. User-simulator flakiness must be removed by freezing transcripts. Ratings: effort **medium**, fit **good**.

### 11. Agent-handoff / orchestrator-delegation benchmarks

- **Status**: unverified. Searches surfaced `OrchBench`, `MAS-Orchestra`, `ClawArena-Team` and a "TAB" delegation test, but the dates and venues in those results are inconsistent and I could not fetch an authoritative repository or paper page for any of them. Do not build on these without a primary source.

---

## C. Router datasets (pick which model/agent)

### 12. RouterBench

- **Measures**: how well a router picks among 11 LLMs to maximise quality per dollar. [paper](https://arxiv.org/abs/2403.12031)
- **Data / size**: HF card says "over 30000 prompts" with responses from 11 LLMs; the paper reports 405k+ inference outcomes across 8 datasets / 64 tasks. 0-shot and 5-shot versions. [HF](https://huggingface.co/datasets/withmartian/routerbench) [paper](https://arxiv.org/abs/2403.12031)
- **License**: not declared on the HF card -> **unverified**.
- **Metric**: quality-cost curves / average performance at a cost budget (the repo emits long-format CSVs per router). [repo](https://github.com/withmartian/routerbench/)
- **Adaptation**: reframe "which model" as "which worker". Replace model ids with Ticket ids whose Executor has a known capability profile, keep the correctness column as reward, and score the router by whether it sent the request to the Ticket that would have solved it. Ratings: effort **medium**, fit **partial** -- needs a cost/capability mapping per Ticket that Pivot does not currently log.

### 13. RouteLLM

- **Measures**: routing between a strong and a weak model on Arena-style preference data. Apache-2.0. [repo](https://github.com/lm-sys/RouteLLM/)
- **Data / size**: `lmsys/lmsys-arena-human-preference-55k` plus `routellm/gpt4_judge_battles` and precomputed embeddings; benchmark suite under `benchmarks/` (MT-Bench). [config](https://github.com/lm-sys/RouteLLM/blob/main/config.example.yaml)
- **License**: Apache-2.0. [repo](https://github.com/lm-sys/RouteLLM/)
- **Metric**: quality vs cost (% of strong-model quality at a given strong-model call fraction). [repo](https://github.com/lm-sys/RouteLLM/)
- **Adaptation**: same as RouterBench but binary -- useful only as a baseline router architecture, not as a label source for NEW/ATTACH. Ratings: effort **medium**, fit **poor**.

---

## D. Intent classification with out-of-scope (the IGNORE label)

### 14. CLINC150 / OOS-Eval

- **Measures**: 150 in-scope intents plus explicit out-of-scope queries. [repo](https://github.com/clinc/oos-eval/)
- **Data / size**: 150 intents x (100 train + 20 val + 30 test) = 22,500 in-scope, plus 100 train / 100 val / 1,000 test out-of-scope -> 23,700 total. [repo](https://github.com/clinc/oos-eval/)
- **License**: `cc-by-3.0` (HF card metadata). [HF](https://huggingface.co/datasets/clinc/clinc_oos)
- **Metric**: intent accuracy and out-of-scope detection accuracy on the full split. [repo](https://github.com/clinc/oos-eval/)
- **Adaptation**: give each of the 150 intents a synthetic open Ticket; a message is `ATTACH` to the Ticket matching its intent; OOS items are `IGNORE` (or `ASK` for the "no Ticket fits, ask what they want" case). Cheapest way to get balanced `IGNORE` negatives. Ratings: effort **low**, fit **partial** -- single-turn, no Ticket history, so `RESUME` is impossible.

### 15. BANKING77

- **Measures**: fine-grained single-domain intent detection, 77 intents. [HF](https://huggingface.co/datasets/PolyAI/banking77)
- **Data / size**: 13,083 customer-service queries (10,003 train / 3,080 test). [HF](https://huggingface.co/datasets/PolyAI/banking77)
- **License**: `cc-by-4.0`. [HF](https://huggingface.co/datasets/PolyAI/banking77)
- **Metric**: accuracy. [HF](https://huggingface.co/datasets/PolyAI/banking77)
- **Adaptation**: same recipe as CLINC150 but with deliberately similar intents (`card_arrival` vs `card_delivery_estimate`) -- this is where `ASK` should fire instead of a confident wrong `ATTACH`. Best public source of hard near-miss confusion for the ambiguity case. Ratings: effort **low**, fit **partial** -- no OOS class, so `IGNORE` must be synthesized.

### 16. MASSIVE

- **Measures**: intent prediction + slot annotation, 60 intents / 55 slot types, 52 languages. [Amazon Science](https://www.amazon.science/code-and-datasets/massive)
- **Data / size**: >1M utterances across 52 languages, 19,521 utterances per language. [HF](https://huggingface.co/datasets/AmazonScience/massive)
- **License**: `cc-by-4.0`. [HF](https://huggingface.co/datasets/AmazonScience/massive)
- **Metric**: intent accuracy, slot F1. [Amazon Science](https://www.amazon.science/code-and-datasets/massive)
- **Adaptation**: same as CLINC150; unique value is multilingual Tickets if Pivot later routes non-English threads. Ratings: effort **low**, fit **poor** (for now).

---

## E. Dialogue state tracking (does this message continue the frame?)

### 17. MultiWOZ 2.2

- **Measures**: dialogue state tracking over multi-domain conversations with belief states and goals. [repo](https://github.com/budzianowski/multiwoz)
- **Data / size**: 3,406 single-domain + 7,032 multi-domain dialogues = 10,438 total; 1k dev and 1k test. [repo](https://github.com/budzianowski/multiwoz)
- **License**: MIT. [LICENSE](https://github.com/budzianowski/multiwoz/blob/master/LICENSE)
- **Metric**: DST joint goal accuracy (standard for this corpus; the repo ships data and eval scripts rather than a headline number). [repo](https://github.com/budzianowski/multiwoz)
- **Adaptation**: the domain switch is the label. Within a domain segment, turn k+1 -> `ATTACH`; at a segment boundary where the user opens a second domain -> `NEW`; when the user returns to the earlier domain after finishing it -> `RESUME`. The 7,032 multi-domain dialogues are exactly the "several Tickets open at once" setting, and the belief state gives a textual Ticket summary for free. Ratings: effort **medium**, fit **good** -- closest structural analogue to Ticket attachment, though domains are service categories, not durable work items.

### 18. Schema-Guided Dialogue (SGD / DSTC8)

- **Measures**: multi-domain task-oriented dialogue with per-service schemas; includes unseen services in eval (zero/few-shot). [repo](https://github.com/google-research-datasets/dstc8-schema-guided-dialogue)
- **Data / size**: "over 20k" annotated multi-domain conversations spanning 20 domains, multiple APIs per domain, plus SGD-X schema variants. [repo](https://github.com/google-research-datasets/dstc8-schema-guided-dialogue)
- **License**: CC BY-SA 4.0 (LICENSE.txt); share-alike, so derived datasets inherit it. [LICENSE](https://github.com/google-research-datasets/dstc8-schema-guided-dialogue/blob/master/LICENSE.txt)
- **Metric**: DST joint goal accuracy and intent/requested-slot accuracy (DSTC8 tracks). [repo](https://github.com/google-research-datasets/dstc8-schema-guided-dialogue)
- **Adaptation**: better than MultiWOZ for Pivot because each service has a *description* -- the same shape as a Ticket title+body the router must match against. Build "message + N service descriptions -> service or none", then map service -> Ticket. Ratings: effort **medium**, fit **good**.

---

## Cross-cutting label mapping

| Pivot decision | Cheapest existing label source |
|---|---|
| `NEW` | BFCL first turn of a conversation; MetaTool "tool should be used"; CLINC in-scope with no matching Ticket |
| `ATTACH` | tau-bench user turns after turn 0; BFCL multi-turn turns t>0; MultiWOZ/SGD turns inside a domain segment |
| `RESUME` | none -- must be synthesized by splicing an ended task's later turn back in (BFCL and tau-bench both support this) |
| `IGNORE` | BFCL irrelevance (240 non-live + 882 live); CLINC150 OOS (1,000 test in the downloaded data_full.json); MetaTool awareness-negative |
| `ASK` | BFCL missing-parameter (200); BANKING77 near-miss intent pairs; tau-bench policy-disallowed requests |

Two transformations are unavoidable in every recipe: (1) **Ticket synthesis** -- turn N function/domain labels into N English Ticket titles with state; (2) **decoy injection** -- none of these datasets ships multiple concurrent tasks for one user, so the candidate list must be composed and the gold item recorded.

## Ranked top 5

1. **tau-bench / tau2-bench** -- real multi-turn conversations with policy text, MIT, and the only source with a genuine "user keeps talking to one ongoing task" structure. Gives `ATTACH` and `ASK` for free; needs transcript freezing, not new annotation.
2. **BFCL v3/v4** -- irrelevance, missing-parameter, missing-function and multi-turn are already four of the five decisions as separate labelled categories, Apache-2.0, state-based scoring.
3. **MultiWOZ 2.2** -- 7,032 multi-domain dialogues are the only public data where a user genuinely maintains several open frames and returns to an earlier one; supplies `RESUME` and `NEW` boundaries with a per-turn belief state.
4. **CLINC150** -- cheapest balanced `IGNORE` vs `ATTACH` set (cc-by-3.0, one JSON file, 1,000 OOS test items in data_full.json, counted after download), useful as a fast regression suite while the Ticket-synthesis pipeline is being built.
5. **MetaTool / ToolE** -- purpose-built for "should the system act at all, and which tool", which is Pivot's `IGNORE`/`NEW`/`ASK` core; low effort, but licence and exact size still need confirming before use.

## What I could not verify

- Licences: MetaTool/ToolE, MCP-Universe, MCPToolBench++, NESTFUL, RouterBench (HF card declares none), API-Bank (MIT claim comes from a secondary catalogue, not the repo), tau2/tau3-bench LICENSE text.
- Exact sizes: MCP-Bench task count, MCP-Universe per-domain task count, ToolSandbox scenario count, ToolBench/StableToolBench instruction and API counts, MetaTool/ToolE query count.
- tau-bench's `pass^k` definition -- attributed from secondary mentions, not from a fetched primary page.
- Agent-handoff / orchestrator-delegation benchmarks: candidate names appeared in search results but no authoritative repo or paper page could be fetched, so nothing is cited. Next step: query DBLP/ACL Anthology directly for "orchestrator delegation benchmark" and "multi-agent routing benchmark" rather than a web index.
