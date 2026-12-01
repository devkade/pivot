# debate-log
| claim | attack | defense | verdict |
|---|---|---|---|
| CI `taking_over` repo at zoo-group/collaborative-intelligence | lead: gh api 404 for zoo-group | worker's SOURCES line 322 and codeload command use zou-group; lead verified zou-group exists (O-L6) | name corrected to zou-group; claim survives |
| BFCL maintained in 2026 (O-L1 pushed_at 2026-10-17) | audits worker: no main commits after 2026-03-23, leaderboard last updated 2026-04-12 | lead O-L8: main last commit 2026-03-23; pushed_at reflects other branches | REFUTED: BFCL is effectively frozen since 2026-03; drop as core-metric base |
| Terminal-Bench 2.0 is our pin | audits + lineage workers: TB moved to 3.0/4.0/4.1 in 2026; tb2 repo idle since 2026-04-30 | lead O-L7, O-L8 | pin moves to terminal-bench v4.1.0 (CPU subset) |
| false-completion-bench licence unclear (O-L3: GitHub NOASSERTION) | false-completion worker read LICENSE files: MIT code + CC BY 4.0 tasks | GitHub reports NOASSERTION for multi-licence repos | accept worker reading; forkable |
| 2606.09863 data available | worker: zero URLs/release language in the paper | — | no artifact; numbers usable as PAPER only |
| TB tag dates: freshness worker v3.0.0 2026-08-26, v4.0.0 2026-08-30, v4.1.0 2026-11-06 | lineage worker + lead O-L7: commit dates 2026-07-23 / 2026-08-26 / 2026-11-03 | release publication dates can lag tag commits | use tag commit dates (O-L7); note release posts may be later |
| SWE-bench-Live 'monthly refresh' | freshness worker: Python set max created_at 2025-09-02 | lead O-L10 recount matches; MultiLang has 2026 instances | Python set stale; MultiLang 2026 slice is the fresh source |
