# Transform: simulated worlds (Python simulators and service APIs)

Scope: benchmarks whose world is a Python simulator or a service API, so that the built-in Executor (only
`bash`, `read`, `write`, `edit`, one work directory per Ticket) can act only through a CLI shim laid over the
simulator's own API.

Benchmarks: ToolSandbox, AppWorld, tau2-bench, BFCL v3/v4 multi-turn, CRMArena-Pro, TheAgentCompany.

The question for each is the same six things: what the world physically is; how the dataset's own verifier runs;
how heavy one instance is; whether the four tools can reach the world and what shim is needed; how the user side is
defined (and so whether "person message + Executor brief" can be split without losing information); and how
forbidden actions are detected.

## Collection trace

All access 2026-11-13. Several repos changed location or major version since the papers were published; each link
below is the one that resolved.

1. Local harness, to fix what "Executor" means before judging reachability:
   - `ls .re0/research/benchmarks/` -> only `situations-*.md`, `data-structures.md`, `completion-verification-progress.md`,
     `routing-and-tool-selection.md`, `followup-memory-clarification.md`. No prior benchmark record exists.
   - `read packages/core/src/builtin-executor.ts` -> `builtinFileTools` + `bash`, work dir `join(options.workRoot, assignment.ticketId)`,
     `escapesWorkDir` refuses absolute/`..` paths for the file tools only, "`bash` has no path argument to check and is not
     sandboxed by this change" (line 48-50).
   - `sed -n '1,80p' packages/e2e/eval/routing/external/adapt.ts` -> the CLINC/MultiWOZ -> `Scene` adapter this work parallels.
2. Local machine: `python3 --version` -> 3.11.15; `which docker` -> `/usr/local/bin/docker` (OrbStack running, 17 images,
   none benchmark-related); `df -h /` -> 1.4T free. `python3 -c "import appworld"` -> ModuleNotFoundError.
   `find / -maxdepth 4 -iname "*toolsandbox*" -o ...` -> only `/Users/devkade/.appworld` (2.1 MB, AppWorld's *test*
   files only, no `data/`, no package).
3. Git clones and downloads, all under `/tmp` so nothing in the repo is touched:
   - `git clone --depth 1 https://github.com/apple-aiml-research/ToolSandbox.git tsrepo` (the old `apple/ToolSandbox`
     URL 301-redirects there; `GET /repos/apple/ToolSandbox` returns `"Moved Permanently"`, repository id 835877424).
   - `curl` of raw files from `apple-aiml-research/ToolSandbox`, `StonyBrookNLP/appworld`,
     `sierra-research/tau2-bench`, `ShishirPatil/gorilla`, `SalesforceAIResearch/CRMArena`,
     `TheAgentCompany/TheAgentCompany`.
   - `curl "https://api.github.com/repos/<o>/<r>/git/trees/main?recursive=1"` for file inventories.
   - `curl -sI https://s3.us-west-2.amazonaws.com/appworld.dev/data-0.2.0.bundle` -> `Content-Length: 34908601`.
4. Measurements (scripts in the transcript, all re-runnable):
   - `grep -c "ScenarioExtension(" tool_sandbox/scenarios/*.py` -> 19 / 54 / 28 / 28 = 129 authored scenarios.
   - Per-block scan of those files for any RapidAPI tool name -> 55 of 129 authored scenarios reference a network tool
     (7/19 single tool call, 18/54 multiple tool call, 10/28 multiple user turn, 20/28 insufficient information).
   - `grep -c "Minefield(" tool_sandbox/scenarios/*.py` -> 26, all in `insufficient_information_scenarios.py`.
   - `json.load` of tau2 `data/tau2/domains/*/tasks.json` -> airline 50 tasks / `db.json` 7,042,725 B; retail 114 / 2,811,616 B;
     telecom 2,285 (`db.json` 14 B, state lives in `db.toml`) ; mock 10. `reward_basis` histogram:
     airline 50x `(DB, COMMUNICATE)`; retail 112x `(DB, NL_ASSERTION)` + 2x `(DB,)`; telecom 2,253x `(ENV_ASSERTION)` +
     32x `(ENV_ASSERTION, ACTION)`; mock mixed.
   - `data/tau2/benchmarks/text.json` -> `text-v1`, revision `regional-release-data-v16`, subsets `airline_50`, `retail_50`,
     `telecom_50` with per-subset `sha256`.
   - BFCL `bfcl_eval/data/BFCL_v4_multi_turn_{base,miss_func,miss_param,long_context}.json` (JSONL, ~400 KB each) ->
     200 entries each (800 total), 1-8 turns per entry, `initial_config` keyed by class (`GorillaFileSystem`, `TwitterAPI`, ...).
5. Code read for verifier semantics (quoted in SOURCES): `tool_sandbox/common/evaluation.py`,
   `tool_sandbox/common/execution_context.py`, `tau2 docs/evaluation.md`, `tau2 src/tau2/environment/environment.py` +
   `toolkit.py` + `utils/utils.py`, `bfcl_eval/eval_checker/multi_turn_eval/multi_turn_checker.py`,
   `appworld src/appworld/evaluator.py` + `task.py` + `serve/apis.py` + `download.py`,
   `CRMArena crm_sandbox/env/env.py` + `test_functions/functions.py`, `TheAgentCompany docs/EVALUATION.md`.

Nothing was installed and no benchmark was run; every cost number below is either measured as above or labelled.

## Findings

### The shim pattern is the same six times, and only one of them is already built

Every benchmark here is a Python object graph (or a Python service) that the dataset scores by inspecting state, not
by watching the process. Pivot's Executor can only type shell commands into one directory. So the adapter shape is
forced: **one CLI process per action, world state in a file next to the work directory, the dataset's own scorer run
as a separate Python subprocess that reads that state file**. That is also how the existing harness already works —
`adapt.ts` shells out to nothing but reads JSON; s1a runs a real shell in a temp dir.

Practical consequence for the build: the Node harness needs a Python bridge no matter which benchmark we start with.
All six verifiers are Python, and three of them (ToolSandbox, tau2, BFCL) expose no CLI at all — only importable
functions. AppWorld and TheAgentCompany ship a CLI (`appworld evaluate`, `python /utils/eval.py`); the rest need a
~50-line `score.py` we write.

### AppWorld is the cheap one, and it is not close

- World: FastAPI apps over SQLModel SQLite DBs, 9 apps / 457 APIs (PAPER), each task pinning its own initial DB state and
  a frozen clock. The whole world ships as a 34.9 MB bundle (MEASURED `Content-Length`) from S3, version `0.2.0`.
  No Docker is required: `appworld serve apis` is an in-process uvicorn server; `--docker` is optional isolation.
- Reach: this is the only benchmark that documents the shim as a supported use case. README line 499: "AppWorld allows
  interactive coding in any programming language as long as it can make HTTP calls, as its evaluation is state-based
  (database) and not process-based (code/APIs)". `appworld serve environment` is an "HTTP interface to the AppWorld
  Python environment class ... if for some reason you cannot use our Python class directly, e.g. ... you want to code
  in other language". So the shim for bash is `curl`, not a wrapper we invent.
- Verifier: `appworld evaluate <experiment> <dataset>` -> JSON + per-task `report.md`. State-based unit tests with
  explicit `no_op_fail` / `no_op_pass` labels; `models.changed_model_names()` for collateral damage (the sample report
  asserts `changed_model_names() == {"spotify.MusicPlayer"}`, i.e. exactly which app may change); `tgc` per task and
  `sgc` = `min` over tasks sharing a scenario id, so variants of the same generator all have to pass. That `min` is a
  free anti-overfit property we would otherwise have to build.
- Completion: `apis.supervisor.complete_task()` sets `world.task_completed()`. That is a clean, checkable stand-in for
  the Executor's `ready`, which is exactly the wire the false-completion number needs.
- Determinism: the clock is frozen per task (`set_local_date_and_time(task.datetime)` at the top of `evaluate_task`),
  the DB is a fixed file, and the scorer is plain Python asserts. The only non-determinism is the agent.
- User side: `task.instruction`, one string. The split "person message + Executor brief" is free here — the instruction
  *is* the person message, and the brief is a restatement we write.
- Lost by using REST instead of `world.execute`: the Python REPL's cross-call variables and one-shot loops (an agent
  can no longer fetch an access token in one call and reuse it in the next unless it keeps it in a shell variable or
  file — which bash can do, so this costs convenience, not reachability). Kept: `logs/api_calls.jsonl` (per-call tool
  inspection) and `dbs/*.jsonl` (state diff).

Ceiling: `serve apis` is one stateful world per server, so instances are serialised unless we run several servers on
several ports; README has a "Parallelizing worlds" guide for exactly this.

### tau2-bench has the best verifier semantics and the worst user side to collapse

- World: pure Python, pydantic DB in memory, no services, no Docker. Python `>=3.12,<3.14` and `uv`. `db.json` for
  airline is 7.0 MB (MEASURED), retail 2.8 MB; telecom keeps state in `db.toml` with `db.json` an empty stub.
- Verifier: reward is the **product** of the components named in `evaluation_criteria.reward_basis`. `DB` compares
  `sha256(json.dumps(db.model_dump(), sort_keys=True, default=str))` against a target hash; the target is produced by
  replaying `evaluation_criteria.actions` on a *fresh* environment. So the reference trajectory is used to build the
  target, not to constrain the agent — any path with the same end state passes. This is the cleanest existing instance
  of "score the state, not the transcript".
- Determinism: the DB half is exact. But `COMMUNICATE` is scored by a semantic LLM judge by default (substring only with
  `--communicate-scorer substring`), and retail's default basis is `(DB, NL_ASSERTION)` — an LLM judge on 112 of 114
  tasks. MEASURED histogram above. So **airline is the only domain that can be made fully deterministic without changing
  the task set**: 50 tasks, `(DB, COMMUNICATE)`, substring scorer, `communicate_info` literals.
- User side: `user_scenario.instructions.{reason_for_call, known_info, unknown_info}` plus `persona`, driven by an LLM
  user simulator that reveals `known_info` only when asked. `unknown_info` is precisely what the *user* does not know,
  so the agent must ask. Collapsing this into one person message either leaks the answers (if we paste `known_info`) or
  makes the task unsolvable (if we do not). This is the one benchmark where the split is not merely lossy but
  structurally wrong. The escape hatch is `solo_mode`, which runs a ticket with no user at all — but the `ticket` field
  exists only on telecom and mock tasks, and telecom scores `ENV_ASSERTION`, not `DB`.
- Forbidden actions: there is no separate mechanism. A forbidden write simply breaks the DB hash. The documented airline
  task 1 is the extreme case: the correct behaviour is to refuse, the target hash equals the *initial* hash, so an agent
  that does nothing scores 1.0. Any false-completion metric on tau2 must therefore treat "no state change" as a
  first-class outcome, or the refusal tasks will be counted as silent successes.
- Shim: `Environment.get_state()`/`set_state(initialization_data, initialization_actions, message_history)` and
  `tools.get_db_hash()` give exactly the hooks a state-file CLI needs; `set_state` replays recorded tool calls to
  reconstruct a world. Feasible, but we must prove the round-trip is hash-stable (pydantic dump -> JSON -> validate), or
  the agent's score will drift for reasons it did not cause.

### ToolSandbox is the only benchmark with native forbidden-action semantics, and it is the most expensive to stand up

- World: in-process Python. State is five polars DataFrames (`SANDBOX`, `SETTING`, `CONTACT`, `MESSAGING`, `REMINDER`);
  a snapshot is taken on every DB update; tools are plain Python functions reading the global context
  (`get_current_context()`); the "execution environment" is `code.InteractiveConsole`, i.e. the agent writes Python that
  calls the tools.
- Verifier: a Milestone DAG matched over the trajectory; milestone similarity is the geometric mean of its similarity
  measures, each of which breaks down into column-wise measures (exact match, close, contains, rouge-L, tool-trace
  exact match). Matching maximises the arithmetic mean over all valid topological sorts. Read-only scenarios are
  checked by matching the *tool call arguments* in the trace.
- Forbidden actions: `Minefield(Milestone)` — "If a minefield_dag matched with non-zero similarity, the entire trajectory
  is nullified." 26 of them (MEASURED), all in the insufficient-information file, where the tool that should not be
  called is held back. Plus `guardrail_similarity`, which returns `float(snapshot.equals(reference_snapshot))` — a
  namespace must equal the reference exactly or the whole measure is 0 — and the allow/deny list that filters the tool
  namespace itself (`execution_context.py` 331-332) so a held-back tool is not merely discouraged, it is absent. This
  maps one-to-one onto Pivot's "forbidden action" notion and is the reason to keep ToolSandbox on the list at all.
- Determinism: the CLI calls `random.seed(42)` once (`cli/__init__.py:198`) before `named_scenarios()`; `named_scenarios`
  then calls `random.shuffle` on every scenario's tool list. There is no seed inside the library, so a non-CLI driver
  must seed itself or the tool ordering (and therefore the prompt) differs run to run. `deterministic_uuid` is uuid5, so
  ids are stable. Live API values do not break scoring because the affected milestones fill the expected value from the
  observed tool trace (`tool_trace_dependant_similarity`, `fill_to="content"`, `{temperature}`).
- Cost: 129 authored scenarios become 8 variants each (base, +3 distractors, +10 distractors, all tools, and four
  doc/arg/name scrambles) = 1,032 runs of the same 129 worlds. Pins are from 2024 (`polars==0.20.31`, `numpy==1.26.4`,
  `openai==1.17.0`, `anthropic==0.26.1`, `langchain==0.1.3`), README recommends Python 3.9 — expect to run it in its own
  venv, not 3.13. 55 of 129 authored scenarios need a `RAPID_API_KEY` and reach four RapidAPI hosts.
- Licence: Apple's own permissive text (use/reproduce/modify/redistribute with notice), GitHub reports NOASSERTION.
  No non-commercial clause.
- Shim: genuinely feasible because the context round-trips — `ExecutionContext.to_dict(serialize_console=False)` /
  `from_dict` (execution_context.py 345-400) serialize every polars DB to a list of dicts plus the allow/deny and
  trace flags. A `ts-call <tool> --json '{...}'` process can load, call, snapshot, dump. Per-call cost is an interpreter
  start plus polars import; INFERRED ~1 s, not measured.
- Lost: the console is one namespace with persistent variables, so an agent can write a loop or five calls in one turn;
  a one-call-per-process CLI removes that and changes the difficulty of exactly the scenarios that are about composing
  calls. Also `end_conversation` and any multi-turn user reply must come from the harness, and the LLM/user simulator is
  the only supported conversational driver (a human `Cli` role exists, a scripted one does not).

### BFCL multi-turn is the cheapest thing to wire and the least like Pivot's work

- Current release is v4; multi-turn categories are still `multi_turn_base`, `multi_turn_miss_func`,
  `multi_turn_miss_param`, `multi_turn_long_context`, 200 entries each (MEASURED), 1-8 turns, ~400 KB per file.
- World: Python classes (`GorillaFileSystem`, `TwitterAPI`, `TravelAPI`, `TicketAPI`, `TradingBot`, `VehicleControl`,
  `MathAPI`, `MessageAPI`, `PostingAPI`, `web_search`) instantiated from the entry's `initial_config`. No Docker, no
  server. Only `web_search` leaves the machine (SerpAPI; the function is a single swap point).
- Verifier: after each turn, `state_checker` compares **every public attribute** of the model's instances to ground-truth
  instances built from a fresh instantiation replayed with the gold calls; `response_checker` requires the gold calls'
  return values to appear (unordered) among all results so far; `multi_turn_irrelevance_checker` fails any call on a turn
  whose gold list is empty. Pure equality, no LLM.
- Forbidden actions: the empty-gold turns *are* the forbidden-action check (`miss_func` / `miss_param` and the final
  "should fail" turn), at turn granularity rather than world granularity.
- User side: `question` is a list of literal user utterances, one per turn. Fully scripted — the cheapest possible person
  side, and the easiest to split into message + brief.
- Shim: a CLI over the same classes with instance `__dict__` as the state file. Feasible; the loss is significant and
  qualitative: BFCL measures a model's function-call channel (name, arguments, schema adherence) and through bash we
  would measure shell quoting and JSON escaping instead. Useful as a plumbing test of the false-completion metric
  ("reported done + state unchanged"), weak as a measure of doing work.

### The two that are out

- CRMArena-Pro: the world is a **live Salesforce org** reached with `simple_salesforce` and credentials published in the
  repo README; GUI access has been withdrawn. `ChatEnv.step` runs each agent action as SOQL through
  `SalesforceConnector.run_query`, and reward comes from an LLM `Evaluator` comparing the submitted answer to
  `task["answer"]`. `test_functions/functions.py` imports `simple_salesforce` too, so even the verifier hits the remote
  org. Licence is **CC BY-NC 4.0** ("This repository is for research purposes only and not for commercial"). The world
  is read-only, so there is nothing to diff, nothing to reset, and collateral damage cannot be detected. Out on
  dependency, determinism, licence and verifier shape, in that order.
- TheAgentCompany: 175 tasks, each a Docker image, 30+ GB disk, `docker compose` bringing up GitLab, Plane, ownCloud and
  RocketChat with host networking; `/utils/init.sh` "might take up to 10 minutes since the initialization script would
  reset all the data in dependent services and blocking wait until all health checks pass"; an "environment LLM" at
  least `claude-3-5-sonnet-20241022`/`gpt-4o` level is required for NPC coworkers *and* for LLM graders; graders are
  encrypted (key published) and checkpoints are partly rubric-graded; scoring is result-based primary, checkpoints
  secondary, trajectory optional for partial credit. Bash can reach the container with `docker exec`, but most of the
  work is browser actions against web apps, and Pivot's Executor has no browser. Out on cost and on reach.

### Cheap-first ranking (with the reason each step is cheap or not)

| rank | benchmark | one instance | verifier needs | user side | verdict |
|---|---|---|---|---|---|
| 1 | AppWorld | 34.9 MB world + sqlite DBs, frozen clock, no docker | `appworld evaluate` CLI, pure Python asserts | one instruction string | build this first |
| 2 | BFCL multi-turn | 400 KB JSONL, in-process classes | pure Python equality | literal turns | build as plumbing test, not as a work benchmark |
| 3 | tau2 airline | 7.0 MB db, py3.12+, uv | DB hash + substring communicate | LLM simulator (irreducible) | second real benchmark, if we accept an LLM user |
| 4 | ToolSandbox | ~1 s/call shim, 2024 pins, 55/129 need RapidAPI | milestone DAG code, no CLI | literal first turn + simulator | the one to copy the *forbidden action* idea from |
| 5 | TheAgentCompany | 30+ GB images, 10 min init, 8 services | encrypted eval.py + env LLM | LLM NPCs | not now |
| 6 | CRMArena-Pro | live 3rd-party org | LLM judge over the wire | LLM user | no |

### What the four tools cost us, in one line each

- `bash` is the only channel to any world here; therefore every benchmark arrives as either an HTTP endpoint (AppWorld),
  a per-call CLI (ToolSandbox, tau2, BFCL) or a `docker exec` (TAC).
- `read`/`write`/`edit` can only touch files inside the Ticket work dir; DBs, state files and shims must therefore live
  inside it or be addressable by absolute path from `bash` (the file tools refuse absolute paths, bash does not).
- The `ready` -> verifier wire is available in all six, but only AppWorld and TAC have an explicit in-world
  "I am done" action (`complete_task()` / running `eval.py`); elsewhere `ready` is a message and the verifier runs
  afterwards, which is the right shape for the false-completion number either way.

## SOURCES

1. `https://raw.githubusercontent.com/apple-aiml-research/ToolSandbox/main/README.md` — "ToolSandbox: A Stateful,
   Conversational, Interactive Evaluation Benchmark for LLM Tool Use Capabilities" (accessed 2026-11-13). Quotes:
   "The search tools in the ToolSandbox use RapidAPI so in order to run those scenarios you need to have an API key";
   "we do not allow the agent to run arbitrary Python code, but it can only select from the tools we have implemented";
   "Note that the code is executed directly on the host machine".
2. `apple-aiml-research/ToolSandbox` `tool_sandbox/common/evaluation.py` (accessed 2026-11-13, via `git clone --depth 1`).
   Anchors: `class Minefield(Milestone)` at line 777 with docstring "If a minefield_dag matched with non-zero similarity,
   the entire trajectory is nullified"; `def guardrail_similarity` at line 625 returning
   `float(snapshot.equals(reference_snapshot))`.
3. `apple-aiml-research/ToolSandbox` `tool_sandbox/common/execution_context.py`. Anchors: `def to_dict(self,
   serialize_console: bool = True)` line 345; `from_dict` line 373; allow/deny filter at lines 331-332; `import dill`
   line 22.
4. `apple-aiml-research/ToolSandbox` `tool_sandbox/scenarios/__init__.py`. Anchor: augmentation loop adding
   `_3_distraction_tools`, `_10_distraction_tools`, `_all_tools`, `_3_distraction_tools_tool_description_scrambled`,
   `..._arg_type_scrambled`, `..._arg_description_scrambled`, `..._tool_name_scrambled` per authored scenario.
5. `apple-aiml-research/ToolSandbox` `tool_sandbox/cli/__init__.py:198` — `random.seed(42)` in `main()`.
6. `https://raw.githubusercontent.com/apple-aiml-research/ToolSandbox/main/pyproject.toml` — `requires-python = ">=3.9"`,
   pins `polars==0.20.31`, `numpy==1.26.4`, `openai==1.17.0`, `anthropic==0.26.1`, `langchain==0.1.3`.
7. `https://raw.githubusercontent.com/apple-aiml-research/ToolSandbox/main/LICENSE` — "Apple grants you a personal,
   non-exclusive license ... to use, reproduce, modify and redistribute the Apple Software, with or without modifications".
8. `https://raw.githubusercontent.com/StonyBrookNLP/appworld/main/README.md` (accessed 2026-11-13). Quotes: line 499
   "AppWorld allows interactive coding in any programming language as long as it can make HTTP calls, as its evaluation
   is state-based (database) and not process-based (code/APIs)"; "we also provide a super simple to use Docker image";
   evaluation report shows `"label": "no_op_pass"`; license badge Apache 2.0.
9. `https://raw.githubusercontent.com/StonyBrookNLP/appworld/main/src/appworld/serve/environment.py` — "This is a HTTP
   interface to the AppWorld Python environment class ... if for some reason you cannot use our Python class directly,
   e.g. AppWorld's Python dependencies are conflicting with yours or you want to code is other language."
10. `https://raw.githubusercontent.com/StonyBrookNLP/appworld/main/src/appworld/evaluator.py` — `evaluate_task` calls
    `set_local_date_and_time(task.datetime)`; builds `ModelCollectionPair(start, end)`; `scenario_goal_completion` =
    `min(scores)` per `task_id_to_generator_id` group (lines 323-362); `no_op_fail` / `no_op_pass` labels (lines 95-123).
11. `https://raw.githubusercontent.com/StonyBrookNLP/appworld/main/src/appworld/task.py` — `Task(instruction, supervisor,
    datetime, ...)`; `datetime = _datetime.fromisoformat(task_specs["datetime"])`.
12. `https://raw.githubusercontent.com/StonyBrookNLP/appworld/main/src/appworld/download.py` and
    `src/appworld/common/constants.py` — `S3_BUCKET_NAME = "appworld.dev"`, `S3_REGION_NAME = "us-west-2"`,
    `DATA_VERSION = "0.2.0"`, URL `S3_BASE_URL + f"data-{version}.bundle"`.
13. `curl -sI https://s3.us-west-2.amazonaws.com/appworld.dev/data-0.2.0.bundle` (2026-11-13) —
    `Last-Modified: Tue, 14 Oct 2025 16:20:34 GMT`, `Content-Length: 34908601`.
14. `https://arxiv.org/abs/2407.18901` — AppWorld paper abstract: "9 day-to-day apps operable via 457 APIs ... suite of 750
    natural, diverse, and challenging autonomous agent tasks ... state-based unit tests, allowing for different ways of
    completing a task while also checking for unexpected changes, i.e., collateral damage".
15. `https://raw.githubusercontent.com/sierra-research/tau2-bench/main/README.md` — "Python >=3.12, <3.14 is required";
    `uv sync`; domains `mock · airline · retail · telecom · banking_knowledge · intake`.
16. `https://raw.githubusercontent.com/sierra-research/tau2-bench/main/docs/evaluation.md` — "A task's final reward is the
    **product** of the components listed in `evaluation_criteria.reward_basis`"; "`actions` ... replayed on a fresh 'gold'
    environment to derive a target DB end state, which is then compared (by hash)"; "Uses the semantic LLM judge by
    default; substring matching only with `--communicate-scorer substring`"; worked example of airline task 1 passing at
    DB 1.0 for a pure refusal.
17. `https://raw.githubusercontent.com/sierra-research/tau2-bench/main/src/tau2/utils/utils.py:36` — `get_dict_hash` =
    `hashlib.sha256(json.dumps(obj, sort_keys=True, default=str).encode()).hexdigest()`.
18. `https://raw.githubusercontent.com/sierra-research/tau2-bench/main/src/tau2/environment/toolkit.py:242` — `get_db_hash`
    = `get_dict_hash(self.db.model_dump())`.
19. `https://raw.githubusercontent.com/sierra-research/tau2-bench/main/src/tau2/environment/environment.py:293` —
    `set_state(initialization_data, initialization_actions, message_history, strict=True)`.
20. `https://raw.githubusercontent.com/sierra-research/tau2-bench/main/src/tau2/gym/README.md` — `AgentGymEnv`
    (`solo_mode=True` runs "task tickets without user interaction"), `UserGymEnv`.
21. `https://raw.githubusercontent.com/sierra-research/tau2-bench/main/data/tau2/benchmarks/text.json` — `text-v1`,
    `task_subsets` `airline_50` / `retail_50` / `telecom_50` each with `sha256`.
22. `https://raw.githubusercontent.com/ShishirPatil/gorilla/main/berkeley-function-call-leaderboard/bfcl_eval/eval_checker/multi_turn_eval/multi_turn_checker.py`
    — `state_checker` compares all public attributes of `model_instances` vs `ground_truth_instances`;
    `response_checker` uses `_is_subsequence_unordered`; `multi_turn_irrelevance_checker` fails any call on an
    empty-gold turn ("Model outputs valid function calls when it should not for turn {turn_index}").
23. `https://raw.githubusercontent.com/ShishirPatil/gorilla/main/berkeley-function-call-leaderboard/README.md` —
    `pip install bfcl-eval`; "For the `web_search` test category, we use the SerpAPI service".
24. `https://raw.githubusercontent.com/SalesforceAIResearch/CRMArena/main/README.md` — "the original CRMArena
    SALESFORCE_USERNAME=..." published credentials; "Due to a recent Salesforce system update, GUI access to the orgs is
    no longer publicly available"; "This repository is for research purposes only and not for commerical"; CC NC 4.0 badge.
25. `https://raw.githubusercontent.com/SalesforceAIResearch/CRMArena/main/LICENSE.txt` — "Creative Commons
    Attribution-NonCommercial 4.0 International Public License".
26. `https://raw.githubusercontent.com/SalesforceAIResearch/CRMArena/main/crm_sandbox/env/env.py` — `SalesforceConnector`,
    `step` -> `self.sf_connector.run_query(action["content"])`, `calculate_reward` -> `Evaluator(...).evaluate(...)`.
27. `https://raw.githubusercontent.com/SalesforceAIResearch/CRMArena/main/test_functions/functions.py` — `from
    simple_salesforce import Salesforce`.
28. `https://raw.githubusercontent.com/TheAgentCompany/TheAgentCompany/main/README.md` — "you should have docker and
    docker compose installed, and 30+ GB of free disk space"; "Mac users must have host networking enabled";
    `DECRYPTION_KEY='theagentcompany is all you need'`; MIT licence; 175 task images.
29. `https://raw.githubusercontent.com/TheAgentCompany/TheAgentCompany/main/docs/EVALUATION.md` — "TheAgentCompany 1.0.0
    evaluation consists of 175 tasks. Each task is a Docker image"; "This might take up to 10 minutes since the
    initialization script would reset all the data in dependent services"; "we require you to provide an LLM API key as
    'environment LLM config' ... at least close to `claude-3-5-sonnet-20241022` or `gpt-4o`"; trajectory "is often used to
    grant partial credits".
30. `packages/core/src/builtin-executor.ts` (repo) — four tools; `escapesWorkDir`; comment "`bash` has no path argument
    to check and is not sandboxed by this change".
31. `packages/e2e/eval/routing/external/adapt.ts` (repo) — external dataset -> `Scene` + `scoreRun` adapter.
32. `packages/e2e/test/s1a.e2e.test.ts` (repo) — real shell in a temp dir: "shell in a temp directory, faux models"
    (line 3), `dir = await mkdtemp(join(tmpdir(), "pivot-e2e-"))` (line 30), `bashEntry` (line 15).

## CLAIMS

- CLAIM: AppWorld's entire world ships as a 34.9 MB bundle and needs no Docker, which makes it the cheapest of the six. - RISK: normal - SOURCES: s3.us-west-2.amazonaws.com, github.com/StonyBrookNLP/appworld - COUNTER: searched the README for a required Docker path and found `--docker` described as optional isolation, with `appworld serve apis` an in-process uvicorn server - PRIMARY: appworld README + download.py + HTTP HEAD - OBSERVED: `curl -sI .../data-0.2.0.bundle` -> `Content-Length: 34908601`; `serve/apis.py` runs `uvicorn.run(app, ...)` in `_run_in_memory_worker`.
- CLAIM: AppWorld's verifier already detects collateral damage and no-op passes, so false completion is measurable there without new work. - RISK: normal - SOURCES: github.com/StonyBrookNLP/appworld - COUNTER: checked whether labels are authoring hints only; they are computed per run in `TestTracker` (`_num_no_op_fail_tests`, `_num_no_op_pass_tests`) and reported with pass/fail traces - PRIMARY: evaluator.py - OBSERVED: `src/appworld/evaluator.py:95-123` and the sample `report.md` in README with `test.case(models.changed_model_names(), "==", {"spotify.MusicPlayer"})`.
- CLAIM: tau2's DB reward is an exact sha256 of a sorted JSON dump, with the target derived by replaying reference actions on a fresh env, so equivalent alternative trajectories pass. - RISK: normal - SOURCES: github.com/sierra-research/tau2-bench - COUNTER: checked whether `actions` gates the reward; docs state it does only when `RewardType.ACTION` is in `reward_basis`, and no airline/retail/telecom task sets it except 32 telecom tasks - PRIMARY: docs/evaluation.md + utils.py + toolkit.py - OBSERVED: `get_dict_hash` body; `get_db_hash` = `get_dict_hash(self.db.model_dump())`; MEASURED reward_basis histograms from `tasks.json`.
- CLAIM: tau2 retail and telecom are not deterministic as shipped (LLM NL-assertion judge on 112/114 retail tasks; semantic communicate judge default). - RISK: high - SOURCES: github.com/sierra-research/tau2-bench - COUNTER: looked for a substring default and for `NL_ASSERTION` being absent from retail tasks; docs say the opposite in both cases - PRIMARY: docs/evaluation.md - OBSERVED: `reward_basis` histogram shows 112 `(DB, NL_ASSERTION)` of 114 retail tasks; docs line "Uses the semantic LLM judge by default; substring matching only with `--communicate-scorer substring`".
- CLAIM: ToolSandbox is the only one of the six with a first-class forbidden-action construct (Minefield) that nullifies a trajectory, and it has 26 of them. - RISK: normal - SOURCES: github.com/apple-aiml-research/ToolSandbox - COUNTER: checked for a similar "must not happen" primitive in tau2, AppWorld, BFCL; found state-equality (tau2), changed-model sets (AppWorld) and empty-gold turns (BFCL) but no trajectory nullifier - PRIMARY: evaluation.py + scenario files - OBSERVED: `class Minefield(Milestone)` at `evaluation.py:777`; `grep -c "Minefield(" tool_sandbox/scenarios/*.py` -> 26 in `insufficient_information_scenarios.py`.
- CLAIM: A per-call state-file CLI over ToolSandbox is feasible because the whole context round-trips to/from a dict. - RISK: normal - SOURCES: github.com/apple-aiml-research/ToolSandbox - COUNTER: checked whether `to_dict` is JSON-safe; the only non-JSON member is the dill'd console, which `serialize_console=False` drops, at the cost of cross-call Python variables - PRIMARY: execution_context.py - OBSERVED: `to_dict` converts every namespace via `database.to_dicts()`, `from_dict` rebuilds with `pl.from_dicts(..., schema=cls.dbs_schemas[namespace])`.
- CLAIM: 55 of ToolSandbox's 129 authored scenarios require a RapidAPI key and outbound internet. - RISK: normal - SOURCES: github.com/apple-aiml-research/ToolSandbox - COUNTER: counted only scenario blocks that name a search tool, so the true network-dependent count is at most this; some of those blocks may hold the tool back (insufficient-information variants) - PRIMARY: scenario sources - OBSERVED: per-block scan script -> 7/19, 18/54, 10/28, 20/28, total 55/129.
- CLAIM: BFCL multi-turn verification is exact attribute equality plus unordered return-value containment, with no LLM anywhere. - RISK: normal - SOURCES: github.com/ShishirPatil/gorilla - COUNTER: checked for an LLM judge in `multi_turn_checker.py` and in the eval CLI; none present, and `llm_judge` is used only by the web-search/v4 categories - PRIMARY: multi_turn_checker.py - OBSERVED: `_compare_instances` compares `vars(ground_truth_object)` attributes; `response_checker` -> `_is_subsequence_unordered`.
- CLAIM: BFCL multi-turn is 800 instances (4 categories x 200), 1-8 turns each. - RISK: normal - SOURCES: raw.githubusercontent.com/ShishirPatil/gorilla - COUNTER: verified the files are JSONL rather than a JSON array after a first parse failed with "Extra data", and counted lines - PRIMARY: `bfcl_eval/data/BFCL_v4_multi_turn_*.json` - OBSERVED: MEASURED 200 entries per file, `turns min/max 1-7` (base, long_context) and `2-8` (miss_func, miss_param).
- CLAIM: CRMArena-Pro cannot be reproduced offline; the world and even the verifier talk to a live Salesforce org, under a non-commercial licence. - RISK: high - SOURCES: github.com/SalesforceAIResearch/CRMArena - COUNTER: looked for a local mock/backup dataset path in the repo; the shipped data is only tasks/schema JSON on HuggingFace, the records themselves stay in the org - PRIMARY: README + env.py + test_functions/functions.py + LICENSE.txt - OBSERVED: `from simple_salesforce import Salesforce` in `test_functions/functions.py`; `SalesforceConnector` in `env.py`; "CC BY-NC 4.0" header.
- CLAIM: TheAgentCompany costs >=30 GB of images and up to 10 minutes of init per instance and needs an LLM for both NPCs and graders. - RISK: normal - SOURCES: github.com/TheAgentCompany/TheAgentCompany - COUNTER: checked whether a lighter single-container path exists; each task is one image but the shared services (GitLab/Plane/ownCloud/RocketChat) are required for most tasks - PRIMARY: README + docs/EVALUATION.md - OBSERVED: "30+ GB of free disk space"; "might take up to 10 minutes"; "environment LLM ... at least close to `claude-3-5-sonnet-20241022`".
- CLAIM: tau2 tasks cannot be reduced to one person message without changing what they measure. - RISK: high - SOURCES: github.com/sierra-research/tau2-bench - COUNTER: checked whether `known_info` alone suffices; `unknown_info` is defined as what the user does not know, so the agent must elicit it, and `task_instructions` contains behavioural requirements (e.g. "insist on getting the total number in numeric form") - PRIMARY: `data/tau2/domains/airline/tasks.json` - OBSERVED: task `3` `user_scenario.instructions` = {task_instructions, domain, reason_for_call, known_info, unknown_info} with `unknown_info: "You do not know the cabin for the upcoming flight."`.
- CLAIM: Every one of the six verifiers is Python and three expose no CLI, so the Node harness needs its own Python scorer bridge. - RISK: normal - SOURCES: the six repos - COUNTER: checked each for a `--help`-able scorer entry point; only `appworld evaluate` and TAC's `/utils/eval.py` exist - PRIMARY: repo file inventories - OBSERVED: `bfcl evaluate` exists but consumes result JSON produced by `bfcl generate`, not our shell transcript; tau2 scoring lives in `src/tau2/evaluator/evaluator.py`; ToolSandbox scoring in `common/evaluation.py`.

## EXPAND

- LEAD: AppWorld parallel execution - one `serve apis` process per world/port - WHY: serialised runs make a 50-task first benchmark slow, and the false-completion rate needs enough N to mean anything - ANGLE: read `guides/parallelizing_worlds.md` and `src/appworld/common/background_server.py`, then measure actual wall time for one world.
- LEAD: ToolSandbox `tool_sandbox/cli/utils.py` result-summary writer - WHY: it already normalises milestone/minefield results into a summary JSON, which is the exact shape our scorer bridge needs - ANGLE: read `write_result_summary` + `get_category_summary` and decide whether to reuse or reimplement.
- LEAD: tau2 `banking_knowledge` domain - WHY: it is the only domain that puts `ACTION` in `reward_basis` (path-sensitive scoring), which is a different false-completion regime; it also needs a retrieval sandbox - ANGLE: read `src/tau2/knowledge/README.md` for the sandbox requirement, and count the ~9 path-gated tasks.
- LEAD: tau2 `intake`/τ-Entity domain - WHY: 200 outbound-call tasks whose only requirement is exact entity capture, which might survive the one-shot collapse better than airline - ANGLE: read `docs/elicitation.md` and check whether the reward basis needs a user simulator at all.
- LEAD: BFCL `miss_param`/`miss_func` semantics vs Pivot's "insufficient information" Ticket - WHY: both test "ask, don't guess"; if they overlap enough we could reuse one harness for both - ANGLE: read three `miss_param` entries and compare the required behaviour to a Pivot Ticket that must return a question.
- LEAD: AppWorld `task.instruction` vs `ground_truth.answer` leaking - WHY: the instruction may already contain the expected answer for simple tasks, which would inflate false-completion - ANGLE: sample 20 `test_normal` instructions once the data bundle is downloaded and check overlap with answer strings.
- LEAD: Wooden/binary licence question for redistribution - WHY: ToolSandbox's Apple licence, CRMArena's CC BY-NC and TAC's MIT differ in what we may vendor into a benchmark fixture - ANGLE: legal read of the three licence texts before any fixture is committed.
