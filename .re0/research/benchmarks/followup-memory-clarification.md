# Benchmarks for follow-up, memory, clarification and session invariance

For Pivot's five target metrics: restate rate, correction handling, decision retention, context
sufficiency, session invariance. Sizes counted from released files where I could; otherwise
"unverified". Fit = does it exercise "a follow-up must resolve against earlier state".

## A. Multi-turn conversation quality

**A1. MultiChallenge** — https://github.com/ekwinox117/multi-challenge (paper https://arxiv.org/abs/2501.17399)
- Measures: 4 axes — `INFERENCE_MEMORY`, `INSTRUCTION_RETENTION`, `SELF_COHERENCE`, `RELIABLE_VERSION_EDITING`.
- Size/format: `benchmark_questions.jsonl`, fields `QUESTION_ID/AXIS/CONVERSATION/TARGET_QUESTION/PASS_CRITERIA`; 273 conversations, avg 9.1 turns; axes 113/69/50/41 (counted).
- License: no LICENSE file in repo — unverified. Metric: LLM judge vs `PASS_CRITERIA`; overall = % conversations with ≥1 passing attempt out of `--attempts`.
- Adapt (medium, **good**): run each conversation twice (live full history vs session rebuilt from stored state), diff judge verdicts → session invariance; `INSTRUCTION_RETENTION` = decision retention, `RELIABLE_VERSION_EDITING` = correction handling.

**A2. MT-Bench-101** — https://github.com/mtbench101/mt-bench-101 (paper https://arxiv.org/abs/2402.14762)
- Measures: 3-tier taxonomy (Perceptivity/Adaptability/Interactivity), 13 tasks incl. context memory, anaphora resolution, topic shift, proactive interaction.
- Size/format: 1,388 dialogues / 4,208 turns; `data/subjective/mtbench101.jsonl` with `task`, `id`, `history` (`{user,bot}`).
- License: repo `LICENSE` is Apache-2.0 but with an inherited "Copyright 2020 OpenCompass Authors" header. Metric: GPT-4-judged per-turn score + turn-aggregated SSR/PSR (names as in paper; implementations unverified).
- Adapt (low, **good**): truncate `history` at turn k, feed k+1.. to a fresh session seeded only with a stored summary; score delta = session invariance. Anaphora/topic-shift tasks are coreference probes.

**A3. LLMs Get Lost In Multi-Turn Conversation** — https://arxiv.org/abs/2505.06120
- Measures: same task given fully-specified (single turn) vs drip-fed across turns with refusals/changes.
- Size: simulation framework; 200,000+ simulated conversations over six generation tasks. License/artifact release unverified.
- Metric: task score, decomposed into aptitude loss vs unreliability; reported 39% average multi-turn drop.
- Adapt (medium, **good**): the underspecified→progressive-disclosure template is the cleanest design for Pivot's ask-vs-guess axis; "no, actually" turns are corrections.

**A4. LLMs Get Lost in Evolving User Intent** — https://arxiv.org/abs/2607.20734
- Measures: intent incrementally revealed, revised, redirected mid-conversation, reusing each source task's original evaluator.
- Size/license: transformation framework over existing benchmarks; no fixed size; license unverified. Metric: original task metric under evolving intent; substantial drops vs static.
- Adapt (medium, **good**): recipe = take any static task, insert a revision turn, verify the final artifact honours it → decision-retention generator.

## B. Long-term memory and context assembly

**B1. LongMemEval** — https://github.com/xiaowu0162/LongMemEval (data: HF `xiaowu0162/longmemeval-cleaned`)
- Measures: information extraction, multi-session reasoning, knowledge updates, temporal reasoning, abstention.
- Size/format: 500 instances/variant; fields `question_id`, `question_type` (`single-session-user|assistant|preference`, `temporal-reasoning`, `knowledge-update`, `multi-session`, `_abs`), `question`, `answer`, `question_date`, `haystack_sessions`, `answer_session_ids`, per-turn `has_answer`. Variants `_oracle` (evidence sessions only), `_s` (~115k tokens, ~40 sessions), `_m` (~500 sessions).
- License: MIT. Metric: QA accuracy (LLM judge, `evaluate_qa.py`) + turn/session-level memory recall; retrieval metrics separate, always skipping the 30 abstention instances.
- Adapt (**low**, **good**): best fit here. `oracle → s → m` is already "same question, context assembled at three completeness levels"; accuracy delta = session invariance; `knowledge-update` = decision retention.

**B2. LongMemEval-V2** — https://github.com/xiaowu0162/LongMemEval-V2
- Measures: memory in agentic context: long trajectories ("up to 500 trajectories per haystack") + workflow knowledge. Data via `data/download_data.py`, tiers via `validate_data.py`.
- License: Apache-2.0. Metric: leaderboard measures a memory system's improvement over baseline; exact metric names unverified.
- Adapt (medium, **good later**): trajectories resemble Tickets, but you must implement a memory-backend interface.

**B3. LoCoMo** — https://github.com/snap-research/locomo
- Measures: very long-term memory: QA, event summarization, multimodal dialog generation over 19–32 session conversations.
- Size/format: `data/locomo10.json`: 10 conversations, 1,986 QA pairs, categories 1–5 (counted: cat1 282, cat2 321, cat3 96, cat4 841, cat5 446), `evidence` dialog ids, plus `observation`, `session_summary`, `event_summary`.
- License: CC BY-NC 4.0. Metric: QA F1 and summarization metrics per category.
- Adapt (low, **partial**): multi-hop/temporal categories are cross-session probes, but content is persona chit-chat and the license is non-commercial.

**B4. MemoryAgentBench** — https://github.com/HUST-AI-HYZ/MemoryAgentBench (paper https://arxiv.org/abs/2507.05257)
- Measures: Accurate Retrieval, Test-Time Learning, Long-Range Understanding, Conflict Resolution under incremental chunk-by-chunk ingestion.
- Size/format: splits `event_qa`, `ruler_qa1/qa2`, `fact_mh`, `fact_sh`, `detectiveQA`, `ICL_banking|clinic|nlu|trec_coarse|trec_fine`; protocol = memory construction then query.
- License: MIT. Metric (README table): AR → `substring_exact_match`; CR (fact_mh/fact_sh) → `substring_exact_match`; LRU (detectiveQA) → `exact_match`; TTL ICL series → `exact_match`.
- Adapt (**low**, **good**): incremental ingest mirrors Pivot's state rebuild; Conflict Resolution is a hard decision-retention test (newer fact must win).

**B5. Context Rot (Chroma)** — https://research.trychroma.com/context-rot
- Measures: degradation as input tokens grow (NIAH variants, a conversational QA task built on LongMemEval, repeated-words task). Report + scripts, not a versioned dataset; license unverified.
- Finding: performance degrades non-uniformly with length even on minimal tasks, so NIAH scores don't prove uniform long-context ability.
- Adapt (low, **partial**): use as the length-sweep *design* for the invariance experiment, not as a runnable benchmark.
- BABILong (https://github.com/booydar/babilong) and RULER (https://github.com/NVIDIA/RULER) reason over synthetic haystacks: **poor** fit except as context-length controls.

## C. Clarification and ambiguity

**C1. CLAMBER** — https://github.com/zt991211/CLAMBER (paper https://arxiv.org/abs/2405.12063)
- Measures: detect ambiguity and ask a good clarifying question; taxonomy Epistemic Misalignment (`FD`), Aleatoric Output (`MC`), Linguistic Ambiguity (`LA`); subclasses `whom/what/when/where/NK/ICL/co-reference/polysemy`.
- Size/format: `clamber_benchmark.jsonl` (each line a quoted JSON string), 3,202 rows, balanced 1,601 ambiguous / 1,601 not; MC 1,602 / FD 800 / LA 800; fields `question`, `context`, `clarifying_question`, `require_clarification`, `category`, `subclass`.
- License: no license file — unverified. Metric: ambiguity-identification accuracy + judge/similarity on the clarifying question (exact names unverified).
- Adapt (**low**, **good**): score Pivot as an ask-vs-act classifier; the 1,601 unambiguous rows measure *needless* clarification — both halves of context sufficiency.
- CLAM (https://arxiv.org/abs/2212.07769) is the founding framing (evaluated on AmbigQA); AmbigQA size/license unverified (page JS-rendered, `allenai/ambig_qa` 404s).

**C2. ClarifyBench** — https://arxiv.org/abs/2511.08798
- Measures: multi-turn tool-calling disambiguation against a simulator holding the true intent; when to clarify, what to ask, then correct tool calls. Described as the first multi-turn dynamic tool-calling disambiguation benchmark; size/format/license unverified.
- Metric: `When2Call` accuracy (36.5→65.2 on a 3B model, 36.7→62.9 on 7B), coverage +7–39% with 1.5–2.7x fewer clarifying questions.
- Adapt (medium, **good**): `When2Call` is the closest published metric to "ask only when truly ambiguous"; tool parameters map to Ticket parameters (which repo, which issue, which thread).

**C3. Ask-before-Plan** — https://arxiv.org/abs/2406.12639
- Measures: clarification-need prediction from conversation *and* environment interaction, then planning. Size/metrics/license unverified.
- Adapt (high, **partial**): needs a simulated environment; useful idea (clarification need depends on env state), heavy to wire.

## D. Interruption, steering, mid-task updates

**D1. InterventionBench** — https://aclanthology.org/2026.findings-emnlp.698.pdf
- Measures: adaptability when the user revises the goal mid-task; nine types (Verb/Target/Both × Swap/Add/Drop), each with its own success criterion.
- Size: 2,250 instances (1,088 AppWorld + 1,162 WebArena) from 131 + 141 base tasks; intervention at `floor(0.5·T)`.
- License: none stated — unverified. Metric: Adaptability = Wilson point estimate of n(A→B success)/n(B success) per domain, plus Cancel halt-within-2-actions. Qwen3.6-27B/AppWorld: Swap 84.3, Drop 74.6, Add 17.5, All 51.5.
- Adapt (medium, **good**): A / B / A→B separates "corrected goal restated in a fresh session" from "correction mid-flight" — exactly session invariance for corrections. Caveat from their data: agents restate the original goal in ~93% of failing Add runs yet still fail it, so vocalized memory ≠ acted-on memory.

**D2. InterruptBench** — https://github.com/HenryPengZou/InterruptBench
- Measures: web agents under interruption/intent update, built on WebArena (Docker + reset server).
- Size/format: `Eval/interrupt_config/raw/` = `1update`, `2update`, `2modification`, `1retraction`, `2retraction`, `3mixed` JSON; counts and metric unverified. No license file — unverified.
- Adapt (high, **partial**): retraction/mixed updates are strong restate and "stop doing the old thing" tests, but need a live WebArena.

**D3. tau-bench / tau2 / tau3** — https://github.com/sierra-research/tau-bench → https://github.com/sierra-research/tau2-bench
- Measures: tool-agent-user interaction where an LLM user simulator changes requirements mid-task; policy compliance + completion. Airline/retail; tau2/tau3 add banking and a voice modality. Task counts unverified.
- License: MIT ("Copyright (c) 2024 Sierra"). Metric: Pass^k, k=1..4 (airline tool-calling claude-3.5-sonnet: 0.460/0.326/0.263/0.225).
- Adapt (medium, **good**): Pass^k is the right statistical shape for "does the same follow-up work every time"; swap domains for a Pivot workspace to get restate + corrections with a real simulator.

## E. Follow-up resolution (coreference/ellipsis)

**E1. QuAC** — https://quac.ai/ — questions often only meaningful in context, open-ended or unanswerable; student/teacher dialogs over hidden Wikipedia text; CC BY-SA 4.0; span F1 via `scorer.py`; split sizes unverified. Adapt (medium, **partial**): useful negative control ("this follow-up genuinely needs history"), not a memory/decision test.

**E2. CoQA** — https://huggingface.co/datasets/stanfordnlp/coqa — 127k questions from 8k conversations, 7 domains; mixed licenses (CC BY-SA 4.0 for literature/Wikipedia, MSR-LA for children's stories, RACE license for exams, Apache for news); metrics F1/EM. Adapt (low, **partial**): mine the coreference/ellipsis turns as a unit test for rewriting a follow-up against assembled state.

**E3. TopiOCQA** — https://github.com/McGill-NLP/TopiOCQA — conversational QA *with topic switching*, the closest public analogue of "go back to the telemetry topic"; CC BY-NC-SA 4.0; data via `download_data.py`, split sizes unverified; retrieval/reader metrics via `evaluate_retriever.py`/`evaluate_reader.py`. Adapt (medium, **partial**): topic-switch-and-return is a real probe, but retrieval-shaped and non-commercial.

**E4. CANARD** — rewriting follow-ups into standalone questions on QuAC; the GitHub URL I tried (`gururise/CANARD`) 404s, so size, license and metric are unverified. If found: adapt (low, **good**), because CANARD-style rewriting is a mechanical proxy for restate rate.

## F. Full history vs reduced/reconstructed context

**F1. Do LLMs Benefit From Their Own Words?** — https://arxiv.org/abs/2602.24287 (COLM 2026)
- Measures: full-context vs four reduced configurations (prior assistant turns → one-sentence summaries; last exchange only; filtered variants) on in-the-wild multi-turn conversations, 3 open reasoning models + 1 frontier.
- Size/license: unverified. Findings: quality largely preserved at ~8x less context; 36.4% of user turns are self-contained; context pollution when conditioning on the model's own past errors.
- Adapt (low, **good**): the methodological precedent for session invariance — same inputs, N context configurations, same judge. Adopt its ladder as Pivot's experiment arms.

## Ranked top 5

1. **LongMemEval** (low/medium, good) — `oracle` vs `s` vs `m` is already context assembled at three completeness levels; `knowledge-update` = decision retention; MIT; metrics ready.
2. **InterventionBench** (medium, good) — A / B / A→B separates fresh-session correction from mid-flight correction, with nine typed interventions; warning baked in about vocalized-but-unacted memory.
3. **MultiChallenge** (medium, good) — instruction retention and reliable-version-editing with explicit judge `PASS_CRITERIA`; 273 conversations is cheap enough to rerun per change.
4. **CLAMBER** (low, good) — balanced 1,601/1,601 rows make context sufficiency two-sided: needless questions and silent guessing.
5. **MemoryAgentBench** (low, good) — incremental ingestion mirrors state assembly; Conflict Resolution is exact-match decision retention; MIT.

Afternoon-sized extras: MT-Bench-101 anaphora/topic-shift slices; ClarifyBench's `When2Call` metric; tau3-bench Pass^k; the F1 experiment design.

## Could not verify
- Licenses: MultiChallenge, CLAMBER, InterruptBench, InterventionBench, ClarifyBench, Ask-before-Plan, "Do LLMs Benefit From Their Own Words?", Context Rot as citable data, LongMemEval-V2 leaderboard metric names.
- Sizes/formats: tau-bench and tau2/tau3 task counts, TopiOCQA and QuAC split sizes, CANARD (404), AmbigQA (JS page, GitHub 404), ClarifyBench, Ask-before-Plan.
- Metric names: MT-Bench-101 SSR/PSR implementations, CLAMBER's reported metric, InterruptBench's metric.
- Not investigated: BABILong/RULER licenses, ProactiveEval, InquireBench/InquireMobile, IH-Bench, AppWorld-UL.
