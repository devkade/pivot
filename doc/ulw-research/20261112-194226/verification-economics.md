# verification-economics

| claim | risk | error cost | verification cost | proof path | decision | outcome | residual |
|---|---|---|---|---|---|---|---|
| C2 SWE-rebench census | high | mis-prioritised episodes | low (parquet local) | independent recount (provenance-a) | verify | confirmed | definitional (hidden tests) |
| C7 Cancel ~100% | high | wrong episode design | low (aggregate local) | lead recount O-L6 + code trace wave2#4 | verify | refuted as stated | trajectories unreleased |
| C14 ClarifyBench 198 | high | wrong number in doc | very low (API) | lead recount O-L3 | verify | corrected to 148 | contents not validated |
| new arXiv ids (6) | normal | citing nonexistent papers | very low | lead abs fetch O-L5 | verify | all exist | numbers PAPER only |
| Executor compaction uses model summary | normal | misdirected compaction episodes | medium (needs run) | code wiring O-L8 | defer run | inferred | not executed |
| MAST 44.2/32.3/23.5 | normal | wrong taxonomy shares | low | worker recount | verify | not reproduced (37.0/33.1/30.0) | annotation rounds unchecked |
