# claim-graph

## verified-claims (high-risk, two observation groups)
- K1 TB mainline is v4.1.0 (2026-11-03), not 2.0: lineage+audits workers + lead O-L7/O-L8
- K2 BFCL frozen since 2026-03-23: audits worker + lead O-L8 (refutes lead O-L1 reading)
- K3 SWE-bench-Live Python set has no instances after 2025-09-02; MultiLang has 2026 instances: freshness worker + lead O-L10
- K4 SpreadsheetBench 2 exists, 321 tasks, deterministic 297: SB2 worker (measured) + lead O-L4 + arXiv
- K5 CI taking_over repo zou-group/collaborative-intelligence, MIT, 2026-11-10: supervisor worker + lead O-L6

| id | claim | risk | support | status |
|---|---|---|---|---|
| K1 | TB v4.1.0 2026-11-03, 66 tasks, 63 CPU | high | S10, O-L7 | supported |
| K2 | BFCL main frozen 2026-03-23; Epoch Flawed 24/50 | high | S18, S20, O-L8 | supported |
| K3 | SWE-bench-Live Python max created_at 2025-09-02 | high | S38, S40, O-L10 | supported |
| K4 | SB2 321 tasks, 297 deterministic, CC BY-SA 4.0 data | high | S2, S3, S82 | supported |
| K5 | CI taking_over deterministic checker 98.1% of runs | normal | S104, S106 | supported (worker measured) |
| K6 | SWE-Bench Pro V2 642 public, oracle 642/642, nop 0/642 | normal | S56, S57 | supported (worker) |
| K7 | SkillsBench 87 tasks, 900 s budgets, conftest cleanup | normal | S65, O-L9 | supported |
| K8 | Centralized MAS worse than single agent on tau2 in 12/13 cells | normal | S116 | supported (paper) |
| K9 | Withholding self-report raises misreport recall +43.4pp | normal | S33 | supported (paper + artifact) |
| K10 | TB4.0 Epoch audit 30/66 defective; 4.1 regrade flipped 162/11,550 | normal | S12, S10 | supported |
| K11 | Agent's own final check catches ~10% of failures | normal | S37 | partial (single team, deleted doc read at commit) |
| K12 | Models reproducing SWE-bench gold patches | normal | S153 | refuted as a usable claim |
