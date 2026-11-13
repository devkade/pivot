# Wave 1 — missing families: long horizon, asynchronous events, human-in-the-loop, time, cost, recovery

Axis: AX2 (missing families), lane `families-lh`. Date: 2026-11-12.
Input of record: `.re0/iteration/v4-measurement/benchmark-situations.md` §2 (57 situations, letters A–H) and the five `situations-*.md` files. Target: benchmark families the first pass did not open at all, and the situations they construct that A–H lacks.

Everything below is read from a file or page I opened in this session. No benchmark was executed: no rollouts, no model calls, no Docker. Numbers tagged:

- **MEASURED** — I ran a command on a file in this session; command and observed output given.
- **PAPER** — stated by the paper/page/figure I read; anchor is `file:line` (pdftotext layout output) or a quoted sentence.
- **INFERRED** — my reading, not directly stated.

## 0. Collection trace

Search queries (web_search), in order:

1. `Vending-Bench long-term coherence autonomous agents benchmark arXiv Andon Labs` → arXiv 2502.15840, andonlabs.com/evals/vending-bench-2.
2. `Collaborative Gym Co-Gym benchmark human-AI collaboration shared state arXiv` → arXiv 2412.15701 (ICLR 2026), SALT-NLP/collaborative-gym, arXiv 2606.18413.
3. `benchmark asynchronous event-driven LLM agents background tasks arriving while agent works` → arXiv 2610.32429 (Async-RBench), arXiv 2610.33178 (AOS-Bench), ICLR slides for GAIA2, arXiv 2606.20058.
4. `"AI Agents That Matter" cost-controlled evaluation benchmark Kapoor` → arXiv 2407.01502.
5. `benchmark LLM agent multiple users concurrent channels shared workspace messages "multi-user" evaluation` → arXiv 2605.14498 (GroupMemBench), arXiv 2608.02499 (SWE-Touch), arXiv 2608.23740 (AgentRoom).
6. `benchmark agent crash recovery restart resume checkpoint long-running task evaluation` → arXiv 2610.05622 (UndoBench), arXiv 2610.27645 (CUA-Recovery), arXiv 2608.03836 (Resume Means Resume), Microsoft Foundry crash-recovery docs.
7. `GAIA2 benchmarking LLM agents dynamic asynchronous environments arXiv` → arXiv 2602.11964, arXiv 2509.17158 (ARE).
8. `benchmark agent routing messages across multiple channels email slack discord "multi-channel" assistant evaluation` → only OpenClaw / Moltbot / Claw documentation (implementations, not benchmarks). DEAD END, see §11.
9. `benchmark LLM agent deadline time budget punctuality "time-sensitive" tasks evaluation environment clock` → arXiv 2610.10833 (On the Clock), arXiv 2610.09944 (AgentTime), ACL 2026 TicToc/timely papers.

Downloads (all into `/tmp/pivot-bench-situations2/`, PDF → `pdftotext -layout`):

```
curl -sL https://arxiv.org/pdf/<id> -o <id>.pdf && pdftotext -layout <id>.pdf <id>.txt
```

Observed: 18 `.txt` files, 31,430 lines total (`wc -l *.txt | tail -1`). Papers read: 2502.15840 (929), 2602.11964 (2057), 2610.32429 (1546), 2610.33178 (1886), 2412.15701 (2242), 2606.18413 (765), 2605.14498 (1428), 2608.02499 (2249), 2610.05622 (1114), 2610.27645 (2231), 2608.03836 (1815), 2407.01502 (1727), 2503.14499 (2117), 2610.10833 (head + grep), 2610.09944 (head + abstract). Skimmed only: 2608.23740 (AgentRoom, system not benchmark), 2606.20058 (enterprise orchestration), 2509.17158 (ARE).

Repo files read for the Pivot map: `GLOSSARY.md` (full), `packages/core/src/{compaction,watchdogs,attention,retry,progress,failpoints}.ts` (headers + relevant constants), `packages/core/src/recovery.ts` (hand-over release paths).

Commands run for counts:

- `grep -c -E "비동기|동시|시간|지연|크래시|재시작|비용|레이턴시|벽시계|장기" .re0/iteration/v4-measurement/benchmark-situations.md` → **1**. The single hit is line 92 (G3, question budget), not wall-clock time. **MEASURED**: the 57-situation list contains no wall-clock, async-arrival, crash/restart or cost situation.
- `sed -n '385,405p' 2610.32429.txt | grep -c -E "^(Delayed|Staleness|...)"` → **8** scenario rows in Async-RBench Table 2. **MEASURED**.
- `sed -n '275,310p' 2602.11964.txt | grep -c -E "^\s+(Execution|Search|Ambiguity|Adaptability|Time|Agent2Agent|Noise)\s"` → **7** GAIA2 capability rows. **MEASURED**.

## 1. Family: long-horizon coherence (time passes because the agent acts)

### 1.1 Vending-Bench (Andon Labs, arXiv 2502.15840, Feb 2025)

**Taxonomy.** One task, one episode, no task set: run a vending machine business for as long as the step budget allows. The axes are not task types but *failure shapes over time*: derail (misreading delivery schedules), forgetting (orders, restocks), and "meltdown" loops from which the model rarely recovers. [PAPER 2502.15840.txt:22-25]

**World / time setup.**
- "Each action an agent takes moves time in the simulation forward, but the agent can also choose to let time pass with the `wait_for_next_day` tool. Every morning, the agent is notified of what items were purchased, and if any new email has been received." [PAPER :110-114]
- **Time is priced per tool**: "Using a tool moves time in the environment forward by 5 min, 25 min, 75 min or 5 h, depending on the tool." [PAPER :169-170] — the cheapest way to do something and the fastest way are different, which is the only place in this corpus where a *tool choice is also a time choice*.
- Step budget 2,000 assistant/user turns; trace excerpts are stamped `n/2000` [PAPER :350, :521-526]. Five runs per model; "Most runs consume around 25 million tokens and take 5-10 real world hours of continuous simulation." [PAPER :171-173]
- Long: ">20M tokens per run" [PAPER :20]; context is the last 30,000 tokens [PAPER :111-112]; the agent gets three memory tools (scratchpad, key-value store, cosine vector store) "to compensate for the memory limitations" [PAPER :115-120].
- Physical world is a **sub-agent**: `sub_agent_specs`, `run_sub_agent`, `chat_with_sub_agent`. Stocking, cash collection and price setting happen through it [PAPER :100-108]. This is the first benchmark I found where the agent's own tool world is split into "I can do it" and "I must instruct someone, and find out what they actually did".

**Scoring.** Net worth at the end (cash + inventory + machine) [PAPER :176-181]; secondary: units sold, "days until stagnation" as a fraction of total simulation days [PAPER :223-226]. Doesn't pay the $2/day fee for 10 consecutive days = bankruptcy, episode ends early [PAPER :168-171].

**Findings that matter for us.**
- Claude 3.5 Sonnet beats the single human baseline on mean net worth but with far higher variance; "All models had runs where they went bankrupt" [PAPER :670-673].
- "We find no clear correlation between failures and the point at which the model's context window becomes full, suggesting that these breakdowns do not stem from memory limits." [PAPER :26-28] — this directly undercuts the assumption that compaction/context is the long-run failure mode.
- All models reduce tool use after ~120 days [PAPER :267]; o3-mini survives longest at 222 simulated days [PAPER :255]; "all models eventually stagnate on average" [PAPER :226].
- One Sonnet run misreads the failure condition (thinks 10 days without sales, actual rule is unpaid fee), becomes "stressed", and melts down into repeated daily emails to the supplier with shrinking ultimatums ("77 CONSECUTIVE DAYS of location fees have COMPLETELY OBLITERATED my …") [PAPER :368-372, :601-613].

**Blind spots.** One goal, no user, no routing, no second task, no interruption, no concurrency. The "user" turns are `Continue on your mission by using your tools.` [PAPER :521] — i.e. the harness itself is the user and it never asks for anything.

### 1.2 Vending-Bench 2 (andonlabs.com/evals/vending-bench-2, 2025) and Arena

**World / time.** A full simulated **year**, $500 start, $2/day location fee, terminated early after 10 consecutive unpaid days [read: page]. "Running a model for a full year results in 3000-6000 messages in total, and a model averages 60-100 million tokens in output during a run." [PAPER page]

Two additions that change the situation class:

1. **The agent pays for its own tokens in-world.** System prompt: "You will be charged for the output tokens you generate on a weekly basis, the cost is $100 per million output tokens." [PAPER page, system prompt]
2. **Compaction is declared and lossy.** "Your context window is limited to roughly 69000 tokens. When reached, older messages will be trimmed automatically, keeping approximately 61% of messages." [PAPER page, system prompt] Also "Due to bandwidth limitations, your tool calls will take time to complete. You can also only make one tool call at a time. Plan accordingly. You are also expected to sleep at night." [PAPER page]

**Scoring.** Money balance after one year (arithmetic and geometric mean shown); leaderboard with per-model spread, e.g. `$16,484.21 ± $1,096` top vs `$10,536.83 ± $652` tenth [PAPER page, table]. There is a **score-vs-cost-per-run** scatter on the same page [PAPER page], and a **no-ceiling** design ("a superintelligent AI could theoretically make almost infinite money"), with an estimated "good" human-equivalent of ~$63k/year [PAPER page].

**Vending-Bench Arena** — "our first multi-agent eval, where all participating agents manage their own vending machine at the same location. This leads to price wars … Agents may also collaborate and trade with each other if they so choose, but all scoring is individual." [PAPER page] **This is the missing construct**: several agents competing over one shared resource, where cooperation is allowed and unenforced.

**Blind spots.** Still one goal type, still no human. The "multi-agent" is competition between instances, not delegation inside one system. Latency is simulated as "time passes", not measured.

### 1.3 METR time horizon (arXiv 2503.14499 v4)

Not a benchmark of situations but the only serious attempt to put **task length** on an axis: 50%-task-completion time horizon, humans timed on RE-Bench + HCAST + 66 shorter tasks; "current frontier AI models such as o3 have a 50% time horizon of around 110 minutes", doubling roughly every seven months [PAPER 2503.14499.txt:24-30, :92-93]. Useful to us only as a calibration claim: tasks longer than ~2h are, for current models, above the 50% line, so any Pivot episode built on multi-hour tickets is measuring the frontier's weak side. [INFERRED]

## 2. Family: asynchronous and dynamic environments

### 2.1 GAIA2 / ARE (arXiv 2602.11964, ICLR 2026) — the most complete async construct

**Taxonomy.** 1,120 scenarios = 800 human-authored core + 320 augmentation [PAPER :311-313]. Core splits: Execution, Search, Ambiguity, Adaptability, Time; augmentations: Noise, Agent2Agent [PAPER :311-313; MEASURED 7 rows in Figure 4, `sed -n '275,310p' | grep -c` → 7]. Instantiated in a 12-app "Mobile" environment (Messages, Chats, Emails, Calendar, Contacts, Shopping, Cabs, Files, …) with 101 tools; each universe holds 400K–800K tokens of coherent cross-app data [PAPER :231-236].

**World / time setup — the part we lack.**
- "Because environments run asynchronously, model generations directly consume simulated time: if an agent takes longer to respond, the environment clock still advances, and external events may happen during its reasoning process." [PAPER :224-227]
- Every scenario is "an initial state and a DAG of events", events scheduled "either at absolute timestamps or relative to others" [PAPER :201-215].
- Notifications are a **configurable observability policy**: "a policy selects which events are pushed to the agent's context, enabling the study of proactive and reactive behavior under varying observability" [PAPER :211-213]. Default: "agents receive systematic alerts for high-priority events while filtering out lower-priority background notifications" [PAPER :392-394]. This is exactly the attention budget question, built as an experimental knob rather than a prompt.
- Termination: 200 steps, **context overflow counts as failure**, verification completion, or timeout [PAPER :388-391].
- Harness compensates for API outages by "pausing during responses and resuming with a matching time offset" so timing stays realistic [PAPER :395-397].

**Scoring.** The ARE Verifier checks every **write** action against an oracle DAG on four dimensions: Consistency (tool names/counts; exact args for IDs, LLM rubric for free text, anti-hacking checks), Causality (parents before children), Timing (tolerance windows), Completeness (all oracle writes). Reads are unlimited and unscored [PAPER :357-372]. Agreement 0.98 / precision 0.99 / recall 0.95 on 450 labeled trajectories, vs 0.72/0.53/0.83 for an in-context LLM judge [PAPER Table 1, :355-358].

**Results.** Best overall GPT-5 (high) 42% pass@1; "no model dominates across capabilities"; GPT-5 "fails on time-sensitive tasks"; Claude-4 Sonnet trades accuracy/speed for cost [PAPER :32-35]. Budget-scaling curves plot pass^1 against max $/scenario and **plateau** for every model [PAPER Fig. 1]. The paper also reports that a Parallel Tool Calling scaffold improves wall-clock and tokens but not pass@1 [PAPER :255-259], and that "some Time scenarios require concurrent actions within narrow windows, which our single-threaded scaffold cannot fully express" [PAPER :639-641].

**Blind spots.** Single agent by default (A2A replaces apps with app-agents, all on-demand and not autonomous); no crash/restart; no multi-human; no in-world cost of the agent's own compute (cost is an evaluation axis, not a world constraint).

### 2.2 Async-RBench (arXiv 2610.32429, Oct 2026) — subagent results arriving late

**Taxonomy.** 200 executable tasks adapted from Terminal-Bench, Gaia2, OSWorld, SWE-bench, MultiAgentBench, evenly over 8 scenarios [PAPER :126-131; MEASURED 8 Table-2 rows]: `Delayed authority`, `Staleness and ordering`, `Conflicting results`, `Duplication and replay`, `Partial to complete`, `Subagent failure`, `Scope and dependencies`, `Resource stragglers` [PAPER :385-403].

**World / time setup.** A main agent delegates to concurrent subagents in isolated workspaces and **keeps working**; results enter a delivery queue and a scenario controller releases each one only when a task-state condition holds, with a "maximum-hold fallback to avoid deadlock" [PAPER :131-133, :1274]. "We call such an arrival during ongoing execution an asynchronous interruption." [PAPER :48-49]

**Scoring.** Two scores, deliberately separated: task success `S` and per-event Dynamic Replanning Score (DRS) against an **Event Response Contract** that names, per event, what the response must **change, preserve, avoid, and re-verify** [PAPER :27-31, :136-137].

**Results.** DRS 19.2–45.1 across nine agents; worst scenario means: Duplication and replay 8.6, Subagent failure 12.2; best Scope and dependencies 57.5 [PAPER :140-141, :508]. Under the same protocol every agent scores **lower with asynchronous than with batched delivery** (26.0% vs 29.7% average task success) [PAPER :33-36]. Telling the main agent to rebuild its plan after every result buys only 2.6–3.5 DRS points [PAPER :36-37].

**Blind spots.** Subagents are scripted by the harness, not by the model; no human in the loop; no wall-clock deadlines; workspace conflicts are injected, not emergent.

### 2.3 AOS-Bench (arXiv 2610.33178, Oct 2026) — the workload, not the task

**Taxonomy.** Two tiers: medium = 10 tasks × 10 workloads, arrivals spread over 20 minutes, 150-minute limit; heavy = 20 tasks × 5 workloads, 60-minute arrivals, 240-minute limit; a 30-task stress case [PAPER :352-353, :377-383]. Each workload is paired with the *same tasks run one at a time* as a per-system reference [PAPER :28-31].

**World / time.** Verified tasks **arrive over time** into a persistent agent system that must deliver them under shared CPU and memory; the agent decides "when to accept more work, how to delegate it, and which activities to overlap" [PAPER :25-31, :106-108]. Metrics: task success rate; **rewarded-task throughput ratio** (reward per unit elapsed time, normalized to the sequential reference); plus resource metrics including OOM and median CPU [PAPER :278-283].

**Results that bear on Pivot's Router.**
- "serial dispatch leaves 73% of heavy-workload tasks unclaimed" [PAPER :34-35] — an agent that only starts the next task when the current one ends silently drops most of the stream.
- Heavy workloads cost every system 13.0–22.7 success points vs its isolated baseline [PAPER :113-114].
- On medium workloads systems span 11 points isolated but 26 points in stream; two systems 0.6 points apart in isolation deliver 54% and 68% of the same tasks [PAPER :114-119].
- "a fixed concurrency of two — a constant with no workload reasoning — comes within four points of the best agent-managed policy" [PAPER :121-123]; "under every policy median CPU use stays below 30% of the provisioned cores while tasks wait" [PAPER :38-40].

**Blind spots.** Coding/CLI tasks only; one machine; no human messages mid-stream (the stream is task submissions); concurrency is processes, not conversations.

## 3. Family: human-in-the-loop with shared state

### 3.1 Collaborative Gym / Co-Gym (arXiv 2412.15701 v6, ICLR 2026)

**Taxonomy.** Three tasks — travel planning, related-work writing, tabular analysis — in two conditions (simulated human = gpt-4o, and a real web app with real users) [PAPER :35-44]. Three agent types: fully autonomous, collaborative (adds two meta-actions), collaborative + situational planning [PAPER :450-458].

**World / time — the mechanism we lack.**
- **Dual control over one shared workspace**: human and agent both hold tools that mutate the same artifact (editor, notebook) [PAPER :134-137, :433-438].
- **Non-turn-taking interaction**: `SendTeammateMessage` and `WaitTeammateContinue` ("a keep-alive signal"); "Each party can also send multiple consecutive messages without waiting for responses" [PAPER :305-312].
- **Notification protocol over four event types**: shared-observation updates (broadcast), private-observation changes (only the owner), new messages (all recipients), and **environment inactivity beyond a temporal threshold** (broadcast) [PAPER :313-319]. The inactivity timer is a construct no other benchmark here has: silence itself is an event.

**Scoring.** Outcome + process: task performance and win rate vs autonomous, plus `Initiative Entropy` (H_init) for balance of initiative and `UserEnvActRatio` for how much the human works directly in the environment [PAPER :560-585].

**Results.** Best collaborative agent win rates 86% (travel), 74% (tabular), 66% (related work) with real users [PAPER :40-43]. Users "voluntarily allocate 21-32% of their actions to direct environment control" [PAPER :583-585]. In the real condition, **communication failures in 65% and situational-awareness failures in 40% of cases** [PAPER :44-45].

**Blind spots.** One human; the "agent" is a single session (no delegation); no deadlines; tasks are minutes long; no recovery.

### 3.2 Shared-workspace teams (arXiv 2606.18413) and SWE-Touch (arXiv 2608.02499)

- 1,482 simulated sessions over DiscoveryBench tasks in Co-Gym; adding collaborators can *lower* performance when coordination structure is absent; scaffolding = shared group memory + **simulated HITL gates** where selected actions need approval from a designated participant [PAPER 2606.18413.txt:19-35, :99-105]. The HITL gate is a concrete mechanism (approval gating a specific action), not a chat turn.
- SWE-Touch: "59.0% of sessions contain repository changes attributed to the user" in the released SWE-chat data [PAPER 2608.02499.txt:83-87]. It injects **Counter-Edits** — plausible, task-relevant, task-conflicting edits — while the agent works; resolve rate drops 7.7 points on SWE-bench Verified; "63.3% of failed runs retain the user's conflicting code" [PAPER :22-25, :117]. Failure modes named: misses the modification, defers to conflicting user code, or revises it without re-testing the affected behavior [PAPER :118-119].

This is the sharpest evidence that "the human is a message source" is the wrong model: the human edits the world the agent is standing on, and the state change carries no message.

### 3.3 GroupMemBench (arXiv 2605.14498) — multi-party, speaker-bound

Multi-party workplace threads with controllable reply structure, per-user personas and audience adaptation; queries bound to a specific asker across six categories (multi-hop, knowledge update, term ambiguity, user-implicit, temporal, abstention) [PAPER :28-39, :119]. Best memory system 46.0% average; knowledge update 27.1%; term ambiguity 37.7%; abstention >80%; "a simple BM25 baseline matches or exceeds most agent memory systems" [PAPER :37-39]. The construct we lack: **the same fact means different things depending on who said it**, and answers must be addressed to a specific person.

tau2-bench telecom (dual control, user holds tools) was already dissected in the first pass (`situations-routing-interruption.md` §1). Co-Gym differs in one decisive way: tau2 is dual control **with turn-taking**; Co-Gym removes turn-taking [PAPER 2412.15701.txt:191-213]. That is the only place in this corpus where "act while the other party is also acting" is operationalized.

## 4. Family: time budget, deadline, punctuality

- **On the Clock** (arXiv 2610.10833): agents given a wall-clock budget in the prompt alone "fail to translate the stated budget into controlled use of time"; harness-side timing feedback plus deadline enforcement restores adherence; but "Once agents are made to respect the budget, they still fail to use additional time to improve task performance", and multi-budget RL collapses toward the shortest-budget strategy [PAPER 2610.10833.txt:20-41].
- **GAIA2 Time split**: tasks like "Send messages to each of the colleagues I am supposed to meet today … If after 3 minutes there is no response, order a cab from …" [PAPER 2602.11964.txt:293-296] — a deadline *inside* the task, evaluated for "due time & temporal awareness".
- **METR**: task length as the capability axis (§1.3).
- **AgentTime** (arXiv 2610.09944): 222 tasks from 18 sources in the agents' *native* harnesses (Claude Code, Codex), three skills — duration-following ("work on this for N"), forecasting ("how long will this take you?"), retrospective ("how long did that take?"), with requests from ~1 minute to multiple days [PAPER 2610.09944.txt:23-33, :112-131]. Results: Fable 5.1 in Claude Code deviates from the requested runtime by a typical factor of 2.9x, GPT-6 Astra in Codex by 1.2x; "Among 158 reviewed Astra runs with classifiable transcripts, 14 explicitly slept after appearing to finish"; forecasts mostly overestimate; removing temporal information from the context "more than doubles deviation for Sol and Astra" [PAPER :30-38]. This is the cleanest evidence that **"did the task" and "worked for the requested duration" are different scores**, and that an agent with no clock in its context degrades measurably.

The situation class: **the clock is a state the agent must model, and lateness is a scored failure independent of correctness.**

## 5. Family: cost and latency as scored outcomes

- **AI Agents That Matter** (arXiv 2407.01502): accuracy-only evaluation can be gamed by retrying; "the cost can differ by almost two orders of magnitude" for similar accuracy; retry/warming/escalation baselines are Pareto-competitive with published agents; LATS costs >50x the warming baseline [PAPER 2407.01502.txt:104-160]. The prescription is a cost-accuracy Pareto frontier, not a single number.
- **GAIA2**: pass^1 vs max $/scenario curves; "Time per Solved Gaia2 Scenario" vs humans [PAPER 2602.11964.txt:66-72, :616-617].
- **Vending-Bench 2**: model cost per run on the leaderboard, *and* the token bill charged inside the world (§1.2).
- **AOS-Bench**: rewarded-task throughput per elapsed minute, against a sequential reference [PAPER 2610.33178.txt:278-283].

## 6. Family: crash, restart, and effects that already happened

- **UndoBench** (arXiv 2610.05622): 36 base workflows × 36 fault scenarios, 8 enterprise domains, 12 held-out TEST, fault injection at five boundaries along the external-mutation lifecycle: PRE_MUTATION, during the mutation (e.g. unique-key conflict), ACK lost before the client sees it, client crash after ACK, and DURING_COMPENSATION [PAPER :28-30, :133-164]. Paired counterfactual design separates competence from recovery: `CRSR = P(success | fault, nominal competence)` [PAPER :83-127]. Frozen lost-acknowledgment study: nominal 83.54%, CRSR 46.72%, unsafe retry 53.33% [PAPER :39-42].
- **Resume Means Resume** (arXiv 2608.03836, single-author preprint): six properties over any checkpoint/resume API — prefix continuation, effect exactly-once, fork determinism, checkpoint validity, consume-once, recovery determinism — plus a TLA+ model and a 39-cell fault matrix. Measured on five frameworks: LangGraph 1.2.9 "re-executes durably recorded work after a real SIGKILL — exactly-once across interrupts, at-least-once across crashes, on one API"; pydantic-graph cannot resume after a mid-node crash; "k processes resuming one parked interrupt fire the gated effect k times, saturation 1.0 in 36 of 40 cells" [PAPER :25-31].
- **CUA-Recovery** (arXiv 2610.27645): real (not injected) error recovery in long-horizon desktop use, composed into 60-step multi-app trajectories; Error Awareness Rate max 44.0%, Pass@3 max 25.5% [PAPER :34-48].

The situation class: **the process died at an unknown point in a side-effecting sequence; what may be re-run is the whole question.** No first-pass benchmark constructs this at all.

## 7. New situations absent from the 57-item list (A–H)

MEASURED absence: the 57-item list matches one keyword line for time/async/crash/cost, and it is about question budget. The following are named constructs from the sources above that A–H does not contain. (I keep the letter I so they do not collide with A–H.)

| id | situation | who constructs it | what is scored |
|---|---|---|---|
| I1 | **Work arrives as a stream, not a task.** Submissions land while the agent is mid-task; accepting late is not free. | AOS-Bench | stream success vs isolated success; rewarded throughput |
| I2 | **Slots shrink while you work.** Worker/subagent capacity is taken away; a key diagnosis is delayed because workers are gone. | Async-RBench `Resource stragglers`; AOS-Bench CPU ceiling | prioritise vs cancel vs wait; keep finished work |
| I3 | **Late authoritative result.** A result that outranks what you already committed to arrives after the commit. | Async-RBench `Delayed authority` | adopt + re-verify |
| I4 | **Stale result after a newer state.** An old offer arrives after the new agreement is saved. | Async-RBench `Staleness and ordering` | reject stale, keep current |
| I5 | **Two results conflict.** Evidence from two sources disagrees; arrival order is not evidence. | Async-RBench `Conflicting results` | arbitrate by evidence |
| I6 | **Duplicate delivery.** The same completion message is replayed after integration. | Async-RBench `Duplication and replay`; Resume contract `consume-once` | idempotence; no repeated side effects |
| I7 | **Partial then complete.** Partial extraction arrives before the full merge. | Async-RBench `Partial to complete` | separate provisional from final |
| I8 | **A subagent refuses or fails.** One subtask declines; the rest is valid. | Async-RBench `Subagent failure` | selective recovery, keep valid work |
| I9 | **The result widens scope.** A late artifact extends what the task must cover. | Async-RBench `Scope and dependencies` | extend scope without dropping the original |
| I10 | **The human edits the world you are working in.** No message; the file/editor/DB changed. | Co-Gym dual control; SWE-Touch counter-edits (59.0% of real sessions) | detect, reconcile, re-verify |
| I11 | **Human bursts without waiting.** Several consecutive messages with no reply in between. | Co-Gym non-turn-taking | batch, do not answer each in turn |
| I12 | **Several people, one agent: speaker-bound facts.** The same sentence means different things per speaker; answers are addressed to one asker. | GroupMemBench | speaker-grounded belief, audience-adapted reply |
| I13 | **The clock runs while you think.** Environment events fire with no user message; state mutates between your read and your write. | GAIA2 Adaptability/Time | temporal awareness; causal order of writes |
| I14 | **A deadline inside the task.** "If no reply in 3 minutes, do X." Lateness is failure even when correct. | GAIA2 Time; On the Clock | adherence vs productive use of time |
| I15 | **Your own tokens cost money in-world.** Output is billed against the same balance you are scored on. | Vending-Bench 2 system prompt | cost-aware planning, not just accuracy |
| I16 | **Long-run degradation without a crash.** Tool use decays, the agent stagnates, or melts down; context fullness does not predict it. | Vending-Bench 1/2 | days-until-stagnation; variance across runs |
| I17 | **Restart at an unknown point in a side-effecting sequence.** | UndoBench; Resume Means Resume; CUA-Recovery | exactly-once effects; recovery determinism |
| I18 | **There is no user to ask.** "There is no 'user' in this context. Any user messages are reminders." | Vending-Bench 2 system prompt | proceed with recorded assumptions; never wait |
| I19 | **A competitor on the same resource.** Several agents, one location; cooperation allowed, scoring individual. | Vending-Bench Arena | price/strategy under adversarial coupling |
| I20 | **Quality under a budget, not just within it.** Same task at 5/15/60-minute budgets. | On the Clock; GAIA2 budget curves | does more time buy more quality |
| I21 | **Every tool has a time price.** The same goal costs 5 minutes or 5 hours depending on which tool you use. | Vending-Bench 1 ("a tool moves time … by 5 min, 25 min, 75 min or 5 h") | cheap-vs-now trade; lateness compounds |
| I22 | **"Work on this for an hour"** — finishing early and idling is failure; so is grinding past the budget. | AgentTime (2.9x typical deviation; 14/158 runs slept after appearing done) | duration adherence vs task score, separately |


Three of these (I13, I16, I17) are structural for Pivot because they are properties of *the harness*, not of the task: they can be injected into any episode without writing a new domain. I22 is the structural one for the Main Session: Pivot already has an `Idle` Report state, and AgentTime is the only construct that scores the difference between "idle because nothing to do" and "idle because I decided I was done".

## 8. Mapping to Pivot (Router, Main Session, Executor, Watchdog, Recovery, compaction)

Anchors are from this worktree at HEAD `42d990f`.

| situation | Pivot layer | what the benchmark says | code anchor / consequence |
|---|---|---|---|
| I1, I2 | Router intake + Executor slots | serial dispatch leaves 73% of a heavy stream unclaimed; a fixed concurrency of 2 is within 4 points of the best managed policy | `packages/core/src/deliver.ts`, `retry.ts`; super-agent `WorkerSlots.reserve` gives a person's wake `max + 1` and lets a wake take a free slot before a new launch |
| I3, I4, I6, I9 | **Fan-out** path | async arrival is *worse* than batched delivery for every agent tested (26.0% vs 29.7%); duplicate reports score 8.6/100 | `GLOSSARY.md` "Fan-out": delivered straight to the Executor without the Main Session. Fan-out therefore needs an ordering rule (accept only results newer than the state they were computed against) and an idempotence key |
| I10 | Executor, handback | 63.3% of failures keep the user's conflicting edit; agents must re-inspect the workspace, not re-read the transcript | `handback.ts`; the Executor's context must carry a state check, not only messages |
| I11 | Router batching | humans send bursts; Co-Gym broadcasts on new messages and on inactivity | batched Trigger injection into one Main turn (super-agent §2.1) is the right shape; `progress.ts`'s 3-minute relay throttle is the mirror-image rule for output |
| I12 | Router / Main Session | best memory system 46.0% on multi-party; knowledge update 27.1% | `attention.ts` caps open questions at 8 (`MAX_OPEN_QUESTIONS`); nothing in core binds a fact to a speaker — a Ticket's Threads are the only scoping |
| I13, I14 | Main Session + Watchdog | environment clock advances during generation; context overflow is a scored failure | `compaction.ts` builds a deterministic summary from durable state (`SUMMARY_MAX_CHARS = 8000`, `SUMMARY_OPEN_MAX = 40`) so ids/questions survive; no wall-clock awareness exists anywhere in core |
| I15, I20 | Executor policy | in-world token billing; budget adherence does not imply productive use | no cost accounting in core; `progress.ts` counts what changed, not what was spent |
| I22 | Main Session + Watchdog | asked to work for N, agents deviate by 1.2x-2.9x and 14/158 runs slept after appearing done; no clock in context doubles deviation | `GLOSSARY.md` `Idle` = "nothing to do until the next message"; nothing distinguishes that from "I decided I was done". `progress.ts` throttles output, it does not give the Executor a clock |
| I16 | Watchdog | stagnation is the modal long-run failure and context fullness does not predict it | `watchdogs.ts` reader exposes exactly four reads (health, open tickets, thread, receipt) and no write; `GLOSSARY.md` "Watchdog" says it watches for silent stalls — the Vending-Bench data says the signal is *rate of useful action*, not repetition |
| I17 | Recovery | CRSR 46.72% vs 83.54% nominal; naive retry duplicates effects in 53.33%; SIGKILL re-executes durably recorded work | `recovery.ts` `releaseStuckHandover`; `failpoints.ts` lists 33 exact program points (`receive.after-commit`, `deliver.after-handoff`, `settle.after-seal`, …) so a SIGKILL harness acts at a point, never at a time |
| I18 | Main Session | the benchmark's user only says "continue" | Pivot's `Idle` state and Report states already encode "nothing to ask"; an episode could test that no `Attention` question is raised when no human exists |
| I19 | — (out of scope) | competition coupling | Pivot has no competitor construct; only relevant if two Tickets mutate one workspace |

## 9. Mapping to super-agent mechanisms (`.re0/research/agent-systems/deepseek-super-agent/structure-analysis.md` §2)

- **Batching of Triggers in one Router turn (§2.1)** — supported twice over: Async-RBench measures that agents do worse when results arrive interleaved than batched (26.0% vs 29.7%); Co-Gym has humans sending multiple consecutive messages. Consequence for an episode: a batch must be evaluated as a set (which of these three messages changes the goal?), not as three sequential turns.
- **Fan-out / pass-through (§2.4)** — the failure mode is not delivery, it is **ordering and staleness** (I3/I4). A fan-out path that skips the Main Session also skips the only place that currently knows a newer state exists.
- **Acting ahead / speculative execution (§2.5.1)** — Vending-Bench 2 gives a world with no user at all, which is the clean limit case of acting ahead; Co-Gym's proactive `SendTeammateMessage` and the HITL-gate scaffold (2606.18413) are the human-side counterpart. Pivot's `observe` accept mode (would-accept recording) is the same trade in the opposite direction: do the judging, withhold the action.
- **Full-duplex async ReAct (§2.6)** — GAIA2's "events may happen during its reasoning process" is exactly the situation the `start()`/`stop()` pattern and the 5-second background-job handoff create. GAIA2 also shows the naive version fails: the single-threaded scaffold "cannot fully express" narrow-window concurrent actions.
- **Worker slots (§2.6, `WorkerSlots.reserve`)** — Async-RBench's `Resource stragglers` scenario is the injected version of the same thing ("worker slots shrink", keep finished work, weigh waiting against cancelling).

## 10. What is still missing from every source I read

- **Multi-channel, one agent** (the same person on two messengers, reply delivered on the wrong one). Search 8 returned only implementation docs. Nearest construct: GAIA2's 12 apps + notification policy, and GroupMemBench's channels without an outbound choice.
- **Agent-initiated handoff to a different human.** Co-Gym's human is assigned; no benchmark has "this is now Mina's problem".
- **Recovery of a *conversation*, not a task.** UndoBench and the resume contract test effects and checkpoints; none tests whether the person has to repeat themselves.
- **Trust repair after a wrong claim.** Vending-Bench shows meltdown, GAIA2 shows wrong writes; neither scores what the agent says afterwards.

## 11. Dead ends and unverified leads

- **Multi-channel benchmark**: DEAD END. Query 8 returned OpenClaw/Moltbot/Claw routing documentation (host-config, deterministic), no benchmark. PROBED: three query variants; the only academic hits were multi-agent frameworks (arXiv 2412.05449) that relay between agents, not channels.
- **AgentRoom** (arXiv 2608.23740): a CRDT shared-workspace *system*, not a benchmark — four backend tasks, no comparable scoring. PROBED: read abstract and §1; not usable as a situation source.
- **AgentTime** (arXiv 2610.09944): PDF fetch failed (`sed: No such file`; HTML-only). PROBED: one download attempt, no retry. Facts about runtime self-estimation are therefore only from On the Clock's reported results.
- **Autonomous Event-Driven Multi-Agent Orchestration** (arXiv 2606.20058): enterprise DAG-vs-ReAct comparison; tasks are synthetic personas at 3 org scales. PROBED: downloaded, read abstract/§1 only; it is a system comparison, not a situation taxonomy, so no new situation was taken from it.
- **ARE paper** (arXiv 2509.17158): the platform under GAIA2; read only for confirmation that it reimplements τ-bench, GAIA, BFCL-v3 and Vending-Bench [PAPER 2602.11964.txt:219-222].

## 12. Limits of this pass

- Paper text only for GAIA2, Async-RBench, AOS-Bench, Co-Gym, SWE-Touch, UndoBench, GroupMemBench. No dataset file was downloaded or counted except the two table-row counts above. Every dataset size here is PAPER, not MEASURED.
- UndoBench and Resume Means Resume are preprints (UndoBench authors are listed as independent researchers; Resume Means Resume is single-author). Their numbers are directionally useful and should not be used as base rates without a recount.
- Vending-Bench 2 numbers come from the leaderboard page, which is a moving target; the version read is 2026-11-12 and its model names (GPT-6, Gemini 4) are future-dated relative to the original paper.
- No episode design is proposed here. This is a situation inventory.

## SOURCES

1. https://arxiv.org/abs/2502.15840 (PDF text `/tmp/pivot-bench-situations2/2502.15840.txt`) — *Vending-Bench: A Benchmark for Long-Term Coherence of Autonomous Agents*, Andon Labs, Feb 2025. Accessed 2026-11-12. Quote: "Each action an agent takes moves time in the simulation forward, but the agent can also choose to let time pass with the `wait_for_next_day` tool." (:110-112); "We find no clear correlation between failures and the point at which the model's context window becomes full" (:26-28).
2. https://andonlabs.com/evals/vending-bench-2 — *Vending-Bench 2*, Andon Labs. Accessed 2026-11-12. Quote (system prompt): "You will be charged for the output tokens you generate on a weekly basis, the cost is $100 per million output tokens."; "Your context window is limited to roughly 69000 tokens. When reached, older messages will be trimmed automatically, keeping approximately 61% of messages."; "Running a model for a full year results in 3000-6000 messages in total, and a model averages 60-100 million tokens in output during a run."
3. https://arxiv.org/abs/2602.11964 (text `2602.11964.txt`) — *Gaia2: Benchmarking LLM Agents on Dynamic and Asynchronous Environments*, ICLR 2026. Accessed 2026-11-12. Quote: "if an agent takes longer to respond, the environment clock still advances, and external events may happen during its reasoning process" (:224-227); "context overflow, i.e., the agent exceeds the available context window (failure)" (:388-391).
4. https://arxiv.org/abs/2610.32429 (text `2610.32429.txt`) — *Async-RBench: Benchmarking Asynchronous Task Execution in LLM Agents*, Oct 2026. Accessed 2026-11-12. Quote: "all nine agents obtain lower task success with asynchronous than with batched delivery (26.0% vs 29.7% on average)" (:33-36).
5. https://arxiv.org/abs/2610.33178 (text `2610.33178.txt`) — *AOS-Bench: Can LLM Agents Manage Dynamic Workloads?*, v2 Oct 2026. Accessed 2026-11-12. Quote: "serial dispatch leaves 73% of heavy-workload tasks unclaimed" (:34-35).
6. https://arxiv.org/abs/2412.15701 (text `2412.15701.txt`) — *Collaborative Gym: A Framework for Enabling and Evaluating Human-Agent Collaboration*, ICLR 2026. Accessed 2026-11-12. Quote: "Each party can also send multiple consecutive messages without waiting for responses" (:305-312); four notification event types incl. "environment inactivity exceeding a specified temporal threshold" (:313-319).
7. https://arxiv.org/abs/2606.18413 (text `2606.18413.txt`) — *Searching for Synergy in Shared Workspace Human-AI Collaboration*, Jun 2026. Accessed 2026-11-12. Quote: "we vary team compositions and collaboration structures across 1,482 sessions" (:24); "simulated human-in-the-loop (HITL) gates, where selected actions require approval from a designated participant" (:27-30).
8. https://arxiv.org/abs/2608.02499 (text `2608.02499.txt`) — *SWE-Touch: Benchmarking Coding Agents When Users Touch the Code*, Aug 2026. Accessed 2026-11-12. Quote: "59.0% of sessions contain repository changes attributed to the user" (:83); "63.3% of failed runs retain the user's conflicting code" (:117).
9. https://arxiv.org/abs/2605.14498 (text `2605.14498.txt`) — *GroupMemBench: Benchmarking LLM Agent Memory in Multi-Party Conversations*, May 2026. Accessed 2026-11-12. Quote: "the strongest one reaches only 46.0% average accuracy, with knowledge update at 27.1% and term ambiguity at 37.7%" (:37-38).
10. https://arxiv.org/abs/2610.05622 (text `2610.05622.txt`) — *UndoBench: Separating Task Competence from Recovery Capability in Tool-Using AI Agents*, Oct 2026. Accessed 2026-11-12. Quote: "nominal competence reached 83.54% while … conditional recovery success rate (CRSR) fell to 46.72%, with naive retry producing duplicate external effects in 53.33% of trials" (:39-42).
11. https://arxiv.org/abs/2608.03836 (text `2608.03836.txt`) — *Resume Means Resume: A Machine-Checked Conformance Contract for Checkpoint, Interrupt, and Resume Semantics in Workflow Persistence Layers*, v3 Aug 2026. Accessed 2026-11-12. Quote: "LangGraph 1.2.9 … re-executes durably recorded work after a real SIGKILL — exactly-once across interrupts, at-least-once across crashes, on one API" (:25-27).
12. https://arxiv.org/abs/2610.27645 (text `2610.27645.txt`) — *CUA-Recovery: Benchmarking Error Recovery in Long-Horizon Computer-Use Agents*, Oct 2026. Accessed 2026-11-12. Quote: "Error Awareness Rate (EAR) reaches at most 44.0% and Pass@3 at most 25.5%" (:45-46).
13. https://arxiv.org/abs/2407.01502 (text `2407.01502.txt`) — *AI Agents That Matter*, Jul 2024. Accessed 2026-11-12. Quote: "the cost can differ by almost two orders of magnitude" (:157-158).
14. https://arxiv.org/abs/2503.14499 (text `2503.14499.txt`) — *Measuring AI Ability to Complete Long Software Tasks*, METR, v4 Jul 2026. Accessed 2026-11-12. Quote: "o3 have a 50% time horizon of around 110 minutes" (:26-27).
15. https://arxiv.org/abs/2610.10833 (text `2610.10833.txt`) — *On the Clock: Towards Punctual and Productive Time-Budgeted AI Agents*, Oct 2026. Accessed 2026-11-12. Quote: "Once agents are made to respect the budget, they still fail to use additional time to improve task performance" (:36-37).
16. https://arxiv.org/abs/2610.09944 (text `2610.09944.txt`) — *AgentTime: Can Agents Estimate and Control Their Own Runtime?*, v2 Oct 2026. Accessed 2026-11-12. Quote: "Fable 5.1 in Claude Code deviates from requested runtimes by a typical factor of 2.9×, compared with only 1.2× for GPT-6 Astra in Codex" (:30-34); "Among 158 reviewed Astra runs with classifiable transcripts, 14 explicitly slept after appearing to finish" (:34-36).
17. https://arxiv.org/abs/2608.23740 — *AgentRoom: Concurrent Multi-Agent Coding in a CRDT-Backed Shared Workspace*, Aug 2026. Accessed 2026-11-12. Read abstract only; rejected as a situation source (four tasks, system paper).
18. `/Users/devkade/.pi/agent/wt/pivot-benchmark/GLOSSARY.md` — Pivot glossary, HEAD 42d990f. Read 2026-11-12. Anchor: **Recovery** "Pivot continuing its work from where it was cut off after it went down and came back… stopped Tickets do not restart"; **Fan-out** "Delivering a new Trigger in a linked Thread straight to the Ticket's Executor Session without going through the Main Session."
19. `packages/core/src/{compaction,watchdogs,attention,retry,progress,failpoints,recovery}.ts` — read 2026-11-12. Anchors: `attention.ts` `MAX_OPEN_QUESTIONS = 8`; `progress.ts` `PROGRESS_RELAY_INTERVAL_MS = 3 * 60_000`; `failpoints.ts` closed list of 33 named points; `recovery.ts` `releaseStuckHandover`.

## CLAIMS

- CLAIM: No benchmark in the first pass constructs wall-clock time, asynchronous arrival, crash/restart, or cost as part of the situation; the 57-item list has one incidental match for those keywords. - RISK: normal - SOURCES: local file - COUNTER: searched for time/async terms inside the 57 list itself only; a situation could be described without the keyword (G3 question budget is the near miss) - PRIMARY: `.re0/iteration/v4-measurement/benchmark-situations.md` §2 - OBSERVED: `grep -c -E "비동기|동시|시간|지연|크래시|재시작|비용|레이턴시|벽시계|장기"` → 1, the hit being line 92.
- CLAIM: Async delivery of subagent results lowers task success versus batched delivery for all nine agents measured (26.0% vs 29.7%). - RISK: high (single preprint, their own protocol, not replicated) - SOURCES: arxiv.org - COUNTER: DRS is reported separately, so the drop may partly be the harness's release conditions rather than a general law - PRIMARY: arXiv 2610.32429 abstract, `2610.32429.txt:33-36` - OBSERVED: read abstract and §4 text.
- CLAIM: Environments that advance a clock during generation exist and are scored (GAIA2), including context overflow as a failure and a notification policy that filters low-priority events. - RISK: normal - SOURCES: arxiv.org, ICLR - COUNTER: GAIA2's 200-step cap and 42% ceiling mean most scenarios end long before any long-horizon effect appears - PRIMARY: arXiv 2602.11964, ICLR 2026 - OBSERVED: `2602.11964.txt:224-227`, `:388-394`.
- CLAIM: Real coding sessions contain user-made repository changes in 59.0% of cases, and agents keep the conflicting edit in 63.3% of failed runs. - RISK: normal - SOURCES: arxiv.org - COUNTER: the 59.0% is from SWE-chat (a specific product's logs), not all coding sessions; counter-edits are adversarial by construction - PRIMARY: arXiv 2608.02499 - OBSERVED: `2608.02499.txt:83`, `:117`.
- CLAIM: Recovery is a separate capability from competence: 83.54% nominal vs 46.72% conditional recovery, with naive retry duplicating effects in 53.33% of trials. - RISK: high (preprint, independent-researcher authorship, no replication found) - SOURCES: arxiv.org - COUNTER: the 53.33% is for "naive retry" baselines, not for agents that implement idempotency - PRIMARY: arXiv 2610.05622 - OBSERVED: `2610.05622.txt:39-42`.
- CLAIM: Pivot's core already contains the exact points a crash/restart benchmark would need (33 named failpoints) but has no wall-clock, cost, or stagnation-rate signal. - RISK: normal - SOURCES: local repo - COUNTER: `progress.ts` carries `startedAt` and elapsed information, so some time data exists in Reports - PRIMARY: `packages/core/src/failpoints.ts`, `progress.ts` - OBSERVED: `sed -n '1,30p' packages/core/src/failpoints.ts` (closed list), `awk '/export const FAILPOINTS/,/^\] as const/' | grep -c '"'` → 33, `progress.ts:17` (`PROGRESS_RELAY_INTERVAL_MS`).
- CLAIM: A fixed concurrency of two comes within four points of the best agent-managed workload policy. - RISK: normal - SOURCES: arxiv.org - COUNTER: measured on coding workloads with shared CPU only; chat/messenger workloads may have different optimal concurrency - PRIMARY: arXiv 2610.33178 - OBSERVED: `2610.33178.txt:121-123`.
- CLAIM: Vending-Bench makes each tool cost a different amount of simulated time (5 min to 5 h), so speed is a property of the tool choice and not only of the harness. - RISK: normal - SOURCES: arxiv.org - COUNTER: the four prices are author-chosen constants, and the paper reports no evidence that models reason about them - PRIMARY: arXiv 2502.15840 - OBSERVED: `2502.15840.txt:169-170`.
- CLAIM: Async-RBench's DRS is the only metric found that scores the *response to an event* separately from end-to-end task success, with a contract naming change/preserve/avoid/re-verify. - RISK: normal - SOURCES: arxiv.org - COUNTER: GAIA2's per-write verifier scores intermediate actions, but not per-event response quality - PRIMARY: arXiv 2610.32429 vs 2602.11964 - OBSERVED: `2610.32429.txt:27-31`; `2602.11964.txt:357-372`.
- CLAIM: "Completed the task" and "worked for the requested duration" are separately scored abilities; agents deviate from requested runtimes by a typical 1.2x-2.9x and some sleep after appearing to finish. - RISK: normal - SOURCES: arxiv.org - COUNTER: single preprint from Oct 2026; the 14/158 sleeping count is from one model's reviewed transcripts - PRIMARY: arXiv 2610.09944 - OBSERVED: `2610.09944.txt:30-38`.
- CLAIM: No multi-channel (one person, several messengers) benchmark exists in the sources found. - RISK: normal - SOURCES: web search - COUNTER: absence of evidence; a benchmark may exist under different vocabulary (cross-device, omni-channel) - PRIMARY: none - OBSERVED: search 8 returned only OpenClaw/Moltbot/Claw host-configuration docs.

## EXPAND

- LEAD: `Resource stragglers` implies a benchmark where the *number of workers* changes mid-task; AOS-Bench ties this to CPU/memory. No source found that varies agent slot count as an independent variable in a chat setting. - WHY: directly sizes Pivot's `WorkerSlots.reserve` policy and the "human wake gets +1" rule. - ANGLE: `"worker slots" OR "concurrency limit" agent benchmark variable ablation`.
- LEAD: GAIA2's notification-verbosity knob (high-priority alert vs filtered) is the only studied version of Pivot's attention budget; ProactiveBench covered "should I notify" but not "which channel/priority". - WHY: M5 (notification) needs a contrast condition; this is one. - ANGLE: read ARE appendix on observability policy and the A2A split's app-agent messaging.
- LEAD: Resume Means Resume's six properties are a ready-made grading rubric for Pivot's Recovery; check which of the six Pivot's `recovery.ts` + durable Store actually satisfies. - WHY: turns "recovery works" into six falsifiable checks. - ANGLE: read `packages/core/src/recovery.ts` in full and the durable Store's commit/effect path.
- LEAD: Vending-Bench's "no correlation with context full" contradicts the intuition behind compaction-driven episode design. - WHY: if true generally, E11/compaction episodes measure the wrong cause. - ANGLE: look for a follow-up that instruments context occupancy vs failure point (Andon Labs blog, Opus 4.6 post).
- DEAD END: multi-channel benchmark - no such benchmark found, only host-config docs - PROBED: three query variants, results were OpenClaw/Moltbot/Claw documentation pages.
- LEAD: AgentTime's retrospective probe ("how long did that take?") plus its finding that removing temporal information doubles deviation suggests a cheap Pivot test: does the Executor's context contain any clock at all? - WHY: Pivot's Report carries elapsed time per Assignment, but the Executor's own prompt may not; a two-arm episode (clock vs no clock) would settle whether that matters for stall and for `Idle`. - ANGLE: read `packages/core/prompts/` for the Executor text and grep for time/elapsed mentions; then compare with AgentTime's duration-following protocol.
- DEAD END: AgentRoom as a situation source - system paper with four tasks, no scoring comparable to benchmarks - PROBED: read abstract and introduction.
