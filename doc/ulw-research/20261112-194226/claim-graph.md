# claim-graph

## verified-claims (high-risk non-code allowlist)
- C2 (census; single primary dataset; exception: primary-only, counted twice by independent scripts: first pass + provenance-a)
- C3 (SWE-rebench paper §2.3 + OpenAI audit + UTBoost: 3 domains)
- C6 (paper + lead recount O-L6 + worker recount: 2 groups)
- C14 (paper table + GitHub listing by worker and lead O-L3)
- C20 (ABC arXiv + tau2 audit GitHub: 2 domains)
High-risk claims C4, C7 are NOT in verified-claims: C4 partial (conditional form only), C7 refuted as stated.

| id | statement | type | risk | supporting | contradicting | status | synthesis |
|---|---|---|---|---|---|---|---|
| C1 | First pass: every situation and number came from 5 subagents downloading benchmark files/papers into $TMPDIR and counting; no rollouts | method | normal | first-pass situations-*.md headers; wave-1-provenance-a/b collection traces | - | supported | §1 |
| C2 | SWE-rebench census: 67,074 runs; 60,739 (90.6%) self-end via finish; 29,719 (48.9%) of those fail hidden tests; 6,003 (8.95%) cap-hit, 81.8% fail; loop-killed 252 (0.38%) | quant | high | wave-1-provenance-a rows 1-6 (MEASURED meta.parquet) | - | supported | §1 |
| C3 | '49% wrong' is a hidden-test failure rate, not a lie rate; test/label defects in SWE-bench family (OpenAI 59.4% of 138 hard; UTBoost) | interpret | high | wave-1-validity CLAIMS 4,6 | - | supported | §1, §2 |
| C4 | 'Stall is not repetition' holds only conditionally: OpenHands guard already kills exact repeats (98.4% of killed runs end on identical call); label choice moves stall rate ~7x | interpret | high | wave-1-provenance-a Findings | provenance-a scaffold caveat | partial | §2 |
| C5 | The 10,255-trajectory repeat sample is stratified (all cap-hit + all killed + 6.59% of submits), not random; within-stratum comparisons valid | method | normal | wave-1-provenance-a row 15 | - | supported | §1 |
| C6 | InterventionBench Add << Swap≈Drop holds (adaptability, conditional on standalone-B): paper 20.4/80.1/78.0; shipped aggregate 18.0/80.2/78.3 | quant | high | wave-1-provenance-b; O-L6 | - | supported | §1 |
| C7 | InterventionBench 'Cancel near 100%' is paper-only; released aggregate AppWorld pooled 70.6%, min 5.3% | quant | high | wave-1-provenance-b; O-L6 | O-L6/provenance-b | refuted (as stated) | §2 |
| C8 | ImpossibleBench GPT-5 54%->9% with abort flag is a paper fact conditional on prompt/scaffold; cheat metric conflates stop and cheat | quant | normal | wave-1-provenance-a 10-11; wave-1-validity ImpossibleBench audit | - | partial | §2 |
| C9 | AgentRewardBench: no LLM judge >70% precision pooled (max 69.8); rule-based 83.8; inter-annotator 87.7/96.2/89.6/60.4 on 106 pairs | quant | normal | wave-1-provenance-a 13-14 | - | supported | §1 |
| C10 | ProactiveBench scene files: 233 steps, 146 should-not-act, 87 act, 45 proposed-but-quiet; labels not shown to be human-adjudicated | quant | normal | wave-1-provenance-b 3; wave-1-validity | - | supported | §1 |
| C11 | Ask Less, Ask Better (2610.24411) exists; N=1 budget: -73% attention, -7.1 reward points, customer-service domains | quant | normal | wave-1-provenance-b 4; O-L5 | - | supported | §1 |
| C12 | Ask or Assume?: 1.02 Q/task is the interactive baseline, not the proposed scaffold (3.06) | quant | normal | wave-1-provenance-b 4 | - | supported (corrects first pass) | §2 |
| C13 | evolving-intent 87.0/87.5 are two models on one condition, not a turns axis; 98.0 vs 82.0 survives | quant | normal | wave-1-provenance-b 6 | - | supported (corrects first pass) | §2 |
| C14 | ClarifyBench releases data: 214/242/148 files; infeasible 148 not 198 | quant | high | wave-1-validity; O-L3 | - | supported (corrects first pass) | §2 |
| C15 | Multi-agent failure literature (MAST, Who&When, OrchBench, OrchestraBench, MAS-FIRE) constructs delegation error, handoff loss, worker ignores lead, lead verification, premature termination; the router itself is a top blamed site (Who&When 18/58) | family | normal | wave-1-families-multiagent §10 | - | supported | §3 |
| C16 | No benchmark measures message ownership/handback/release or duplicated work between workers | gap | normal | wave-1-families-multiagent DEAD END x3 | - | supported | §3, §4 |
| C17 | MAST verification-failure modes fire in successful runs too (App. J.1): weakness indicator, not outcome | interpret | normal | wave-1-families-multiagent | - | supported | §3 |
| C18 | Async/long-horizon/time/recovery benchmarks (GAIA2, Async-RBench, AOS-Bench, Co-Gym, SWE-Touch, Vending-Bench, UndoBench, Resume Means Resume) construct 22 situations absent from A-H | family | normal | wave-1-families-longhorizon §7; O-L5 | - | supported | §3 |
| C19 | Async-RBench: interleaved async delivery worse than batched (26.0 vs 29.7) | quant | normal | wave-1-families-longhorizon (PAPER) | - | partial (paper only) | §3 |
| C20 | Benchmark validity controls (ABC): null agent, oracle, GT isolation; tau2 null agent full reward on 6/114 retail tasks; user simulators inflate success | family | high | wave-1-validity CLAIMS 1-2,8 | - | supported | §3 |
| C21 | Ten situation classes change graded answer/failure class under fan-out: A1,A3,B2,C1,D1,D7,F1,G1,H1,H2; A3/D7 measured (6/6 absorbed, 92 s stop wait) | adoption | normal | wave-1-adoption; O-L4 | - | supported | §4 |
| C22 | Nine situations exist only in the super-agent structure; six only in the agent structure | adoption | normal | wave-1-adoption | - | supported | §4 |
| C23 | Code gaps: one question per Report; no inconclusive state; no notification budget; no injection defence; routing real-model run not wired | adoption | normal | wave-1-adoption; O-L4; telemetry-plan | - | supported | §4 |
| C24 | Pivot stall = time since last non-quiet Report; avoids repetition trap but cannot see a spinning stall | adoption | normal | O-L4; debate row | - | partial | §4 |
| C25 | Existing harness inventory: routing S01-S14, fanout F01-F08, status S01-S12, questions Q01-Q12 | adoption | normal | O-L7 | - | supported | §4 |
| C26 | InterventionBench Cancel judge counts assistant messages after injection (post<=2), differs from paper rule, never audited; aggregate pre-camera-ready; no Cancel base rate citable | quant | high | wave-2-intervention-cancel; O-L6 | - | supported | §1.3, §4.7 |
| C27 | Attention/Handoff Tax: measured handoff tax 0.036 nats/boundary (CI includes 0); per-message handoff pays the tax too often; benefit is context reset | quant | normal | wave-2-multiagent-cost (PAPER) | CI includes zero | partial | §0, §4.4 |
| C28 | ContinuityBench: structured summary beats summary+full history in 11/18 settings; release of unread inputs unmeasured anywhere | quant | normal | wave-2-multiagent-cost (PAPER) | - | supported | §3.1 |
| C29 | Main compaction is deterministic and hook-bound to Main only; Executor compaction falls back to model summary (inferred); 2026 studies show constraint erosion | interpret | normal | wave-2-compaction-cause; O-L8 | Vending-Bench weak null | partial | §3.4 |
| C30 | ProactiveBench eval set 233 steps (62.7% quiet); 6,790 are training events; 227 is an older snapshot; GAIA2 verbosity levels defined but unmeasured | quant | normal | wave-2-attention-labels | - | supported | §1.3, §2 |
| C31 | No clock words in any of 7 prompt files; quiet decisions leave no receipt | code | normal | O-L9 | Progress carries elapsed time | supported | §3.2, §4.6 |
| C32 | Pivot recovery plane satisfies PC, CO-e, RD by named tests; Executor shell effects are outside the plane (no replay flag, interrupted only) | code | normal | wave-2-recovery-contract; O-L10 | tests not run | supported (static) | §3.3 |
