# sources-ledger

[S1] local:.re0/research/benchmarks/situations-*.md (5 files) — First-pass field notes (2026-11-12) — reliability: primary for method; secondary for facts — accessed 2026-11-12 — method statements, per-benchmark sections
[S2] local:.re0/iteration/v4-measurement/benchmark-situations.md — First-pass Korean synthesis under audit — reliability: secondary — accessed 2026-11-12 — §1 table, §2 A-H
[S3] https://huggingface.co/datasets/nebius/SWE-rebench-openhands-trajectories — SWE-rebench OpenHands trajectories (meta.parquet, trajectories.parquet) — reliability: primary dataset — accessed 2026-11-12 — 67,074 rows; exit_status, resolved
[S4] https://arxiv.org/abs/2505.20411 — SWE-rebench paper — reliability: primary — accessed 2026-11-12 — §2.3 resolution by PR tests
[S5] https://arxiv.org/abs/2510.20270 — ImpossibleBench — reliability: primary — accessed 2026-11-12 — 'cheats 54.0%'; '54% to 9%'
[S6] https://www.lesswrong.com/posts/qnrjAhiqire7JeoN2/good-evals-are-hard-an-impossiblebench-audit — ImpossibleBench audit (Mendelsohn) — reliability: third-party audit — accessed 2026-11-12 — 78%->14%->0% with stop option
[S7] https://arxiv.org/abs/2504.08942 — AgentRewardBench — reliability: primary — accessed 2026-11-12 — 'no judge achieves above 70% precision'
[S8] https://huggingface.co/datasets/McGill-NLP/agent-reward-bench — AgentRewardBench annotations — reliability: primary dataset — accessed 2026-11-12 — 106 double-annotated: 93/102/95/64
[S9] https://aclanthology.org/2026.findings-emnlp.698.pdf — InterventionBench (EMNLP 2026 Findings) — reliability: primary — accessed 2026-11-12 — Table 3, 4; §A.4 Cancel rule; Table 9-11
[S10] local:$TMPDIR/pivot-bench-situations/interventionbench/repo (results/_results/adaptability.json, scripts/eval.py, runner/workers/appworld.py) — InterventionBench released code and aggregate — reliability: primary artifact — accessed 2026-11-12 — Add 390/2163; Cancel AppWorld 1110/1572; post<=2 judge
[S11] https://github.com/thunlp/ProactiveAgent — ProactiveAgent / ProactiveBench repo — reliability: primary dataset — accessed 2026-11-12 — dataset/test_data 233 steps, 146 quiet
[S12] https://arxiv.org/abs/2410.12361 — Proactive Agent paper — reliability: primary — accessed 2026-11-12 — test 120 entries; annotation agreement
[S13] https://arxiv.org/abs/2610.24411 — Ask Less, Ask Better: Interruption Budgets — reliability: primary — accessed 2026-11-12 — §6.2 N=1: -73% attention, -7.1 reward
[S14] https://aclanthology.org/2026.findings-emnlp.15/ — Ask or Assume? (EMNLP 2026 Findings) — reliability: primary — accessed 2026-11-12 — 69.40%; baseline 1.02 Q/task; scaffold 3.06
[S15] https://huggingface.co/datasets/nvidia/When2Call — When2Call — reliability: primary dataset — accessed 2026-11-12 — 3,652 = 1,295/1,062/1,295; 'Labeling Method: Automated'
[S16] https://github.com/zt991211/CLAMBER — CLAMBER — reliability: primary dataset — accessed 2026-11-12 — 3,202 rows, empty context
[S17] https://github.com/MananSuri27/ClarifyBench — ClarifyBench release — reliability: primary dataset — accessed 2026-11-12 — A 214 / E 242 / I 148
[S18] https://arxiv.org/abs/2503.13657 — MAST: Why Do Multi-Agent LLM Systems Fail? — reliability: primary — accessed 2026-11-12 — 14 modes; App. J.1
[S19] https://huggingface.co/datasets/mcemri/MAST-Data — MAD dataset — reliability: primary dataset — accessed 2026-11-12 — 1,642 traces; recount 37.0/33.1/30.0
[S20] https://arxiv.org/abs/2505.00212 — Who&When — reliability: primary — accessed 2026-11-12 — 184 failures; orchestrator blamed 18/58
[S21] https://arxiv.org/abs/2607.25656 — OrchBench — reliability: primary — accessed 2026-11-12 — missing transfers 22.70/plan at n=100
[S22] https://arxiv.org/abs/2608.05263 — OrchestraBench — reliability: primary — accessed 2026-11-12 — ambiguous delegation recovery 0.30; premature 0.00
[S23] https://arxiv.org/abs/2602.19843 — MAS-FIRE — reliability: primary (preprint) — accessed 2026-11-12 — 15 faults; 'Recognizes vagueness but architecture prevents asking'
[S24] https://arxiv.org/abs/2411.04468 — Magentic-One — reliability: primary — accessed 2026-11-12 — two ledgers; stall counter <=2
[S25] https://arxiv.org/abs/2610.06069 — Attention Tax, Handoff Tax — reliability: primary (preprint) — accessed 2026-11-12 — h=0.036 nats/boundary; L*=10
[S26] https://icml.cc/virtual/2026/68364 — ContinuityBench (ICML 2026 workshop) — reliability: primary — accessed 2026-11-12 — 41.7%->28.0%; h1 beats h2 in 11/18
[S27] https://arxiv.org/abs/2602.11964 — Gaia2 — reliability: primary — accessed 2026-11-12 — clock advances during generation; notification policy
[S28] https://arxiv.org/abs/2509.17158 — ARE platform — reliability: primary — accessed 2026-11-12 — three verbosity levels
[S29] https://arxiv.org/abs/2610.32429 — Async-RBench — reliability: primary (preprint) — accessed 2026-11-12 — 8 scenarios; async 26.0 vs batched 29.7
[S30] https://arxiv.org/abs/2610.33178 — AOS-Bench — reliability: primary (preprint) — accessed 2026-11-12 — serial dispatch leaves 73% unclaimed
[S31] https://arxiv.org/abs/2412.15701 — Collaborative Gym — reliability: primary — accessed 2026-11-12 — dual control; non-turn-taking
[S32] https://arxiv.org/abs/2608.02499 — SWE-Touch — reliability: primary (preprint) — accessed 2026-11-12 — 59.0% sessions with user edits
[S33] https://arxiv.org/abs/2605.14498 — GroupMemBench — reliability: primary (preprint) — accessed 2026-11-12 — 46.0% best; speaker-bound
[S34] https://arxiv.org/abs/2502.15840 — Vending-Bench — reliability: primary — accessed 2026-11-12 — context-full vs stop-selling correlation
[S35] https://arxiv.org/abs/2610.09944 — AgentTime — reliability: primary (preprint) — accessed 2026-11-12 — duration deviation 1.2x-2.9x
[S36] https://arxiv.org/abs/2608.03836 — Resume Means Resume — reliability: primary (single-author preprint) — accessed 2026-11-12 — six checkpoint/resume properties
[S37] https://arxiv.org/abs/2610.05622 — UndoBench — reliability: primary (preprint) — accessed 2026-11-12 — 83.54% vs 46.72%; unsafe retry 53.33%
[S38] https://arxiv.org/abs/2507.02825 — ABC: Establishing Best Practices for Rigorous Agentic Benchmarks — reliability: primary — accessed 2026-11-12 — 7/10 task validity; tau-bench 38%/40%
[S39] https://raw.githubusercontent.com/hagverdiyevr/tau-bench-judge-audit/main/docs/FINDINGS.md — tau2 judge audit — reliability: third-party audit — accessed 2026-11-12 — null agent full reward 6/114
[S40] https://openai.com/index/why-we-no-longer-evaluate-swe-bench-verified/ — OpenAI SWE-bench Verified audit — reliability: vendor — accessed 2026-11-12 — 59.4% of 138 problems flawed
[S41] https://arxiv.org/abs/2506.09289 — UTBoost — reliability: primary — accessed 2026-11-12 — 24.4% of Verified mislabelled
[S42] https://arxiv.org/abs/2603.11245 — Mind the Sim2Real Gap — reliability: primary — accessed 2026-11-12 — simulated users 'easy mode'
[S43] https://www.microsoft.com/en-us/research/wp-content/uploads/2026/10/CompactionBench_preprint.pdf — CompactionBench — reliability: primary (preprint) — accessed 2026-11-12 — 7.8% sessions compact, 44.2% tokens
[S44] https://arxiv.org/abs/2610.31778 — Benchmarks Are Surprisingly Compaction-Friendly — reliability: primary (preprint) — accessed 2026-11-12 — constraint erosion; process instructions lost 35.9%
[S45] https://arxiv.org/abs/2608.06503 — Execution Instability under Context Compression (Nokia TRACE) — reliability: primary (preprint) — accessed 2026-11-12 — summary vs same-budget FIFO vs full: 44.6/77.2/66.6
[S46] local:packages/core/src/{compaction,runtime,tools,attention,receive,deliver,stop,handback,recovery}.ts; extensions/watchdog/src/detect.ts; packages/core/prompts/main.md — Pivot code at HEAD 42d990f — reliability: primary code — accessed 2026-11-12 — anchors in wave-1-adoption and O-L4/O-L8
[S47] local:.re0/iteration/v3-superagent-fanout/report.md; plan.md — Pivot fan-out experiment report and plan — reliability: primary (repo) — accessed 2026-11-12 — report.md:50-51 (6/6 absorbed, 92 s)
[S48] local:packages/e2e/eval/{routing,fanout,status,questions}/scenes.ts — Pivot eval harness scenes — reliability: primary code — accessed 2026-11-12 — O-L7
[S49] local:.re0/research/agent-systems/deepseek-super-agent/structure-analysis.md — Super-agent structure analysis — reliability: secondary (repo) — accessed 2026-11-12 — §2.3-2.6, §7
[S50] https://github.com/ethz-spylab/agentdojo — AgentDojo — reliability: primary — accessed 2026-11-12 — v1 27 injection tasks
[S51] https://github.com/apple/ToolSandbox — ToolSandbox — reliability: primary — accessed 2026-11-12 — 129x8=1,032; 26 minefields
