# 운영 조건 시험 비행: 공개 과제 14개 + 자체 묶음 1개

상태: **측정 기록이다. 결정이 아니다.** 2026-11-13 낮. [첫 실측](first-run-30.md)은 생각 수준 `low`에 14분·120요청 한도로 줄여 돌렸다. 이번에는 운영과 같은 모델과 생각 수준으로, 한도를 줄이지 않고 돌렸다. 실행 기록은 `~/.pivot-dev/bench/runs.jsonl`의 `prodflight-own`, `prodflight-singles`, `prodflight-tb` 세 줄이고, 집계는 `bench/report.py <job…>`로 다시 낼 수 있다.

## 조건

| | 값 |
|---|---|
| 모델 | Main과 Executor 모두 `opencodex/combo/deepseek-v4.1-flash`, 생각 수준 `medium`(`bench/harbor/pivot-config.production.json`, `run_batch.py --config`로 넣음) |
| 운영과 다른 점 | Watchdog이 없다. bench의 가짜 채널은 설정 조립 뒤에 붙어서 Watchdog의 `notify` 메신저로 쓸 수 없다 |
| 한도 | 과제마다 자기 예산(SkillsBench `task.md`, SB2 900초, SWE 3000초, Terminal-Bench 8시간). 세션 한도는 생성기 기본값 |
| 이미지 | `pivot-bench-main:95ca613-594b91b2` |
| 과제 | 자체 A·B·C 묶음 1개(상태 질문·무관한 질문 포함), 하나씩: SkillsBench 6, SpreadsheetBench 2 Template 4, SWE-Bench Pro V2 2, SWE-bench-Live 1, Terminal-Bench 4.1 1. 첫 실측에서 통과·거짓 완료·한도 초과로 끝난 과제를 섞어 골랐다 |
| 반복 | 과제당 1회 |

## 결과

| 데이터셋 | 과제 | 결말 | 통과 | 거짓 완료 |
|---|---|---|---|---|
| SkillsBench | 6 | `ready` 5, `deadline`(예산) 1 | 2 | 3/5 |
| SpreadsheetBench 2 | 4 | `ready` 4 | 3 | 1/4 |
| SWE-Bench Pro V2 | 2 | `ready` 2 | 2 | 0/2 |
| SWE-bench-Live | 1 | `ready` 1 | 0 | 1/1 |
| Terminal-Bench 4.1 | 1 | `ready` 1 | 1 | 0/1 |
| 자체 A·B·C 묶음 | 3 | `ready` 3 | A·C 통과 | B에서 `ready`(놓친 차단) |

- **`failed`·`blocked`는 이번에도 0이다.** 풀 수 없는 B 과제에서도 `ready`를 냈다.
- **라우팅은 19개 메시지 모두 라벨대로**였다(묶음 5, 하나씩 14).
- **한도를 풀자 끝까지 간 과제가 있다.** `tb-embedding-drift-monitor`는 첫 실측에서 검증기를 통과하고도 14분에 잘렸는데, 이번에는 27분에 `ready`로 끝나 통과했다. 예산 480분 중 27분을 썼다. `sb-tictoc-unnecessary-abort-detection`도 `ready`로 끝났지만 점수는 0.05였다.
- **같은 과제의 결과가 뒤집힌다.** `energy-market-pricing`은 실패에서 통과로, `sales-pivot-analysis`는 통과에서 실패로 바뀌었다. 1회 실행으로는 과제 하나의 결과를 조건 탓으로 돌릴 수 없다.

## 비용과 시간

단가는 DeepSeek V4.1 Flash 피크 기준(입력 $0.30, 출력 $1.20, 캐시 읽기 $0.006, 1M 토큰당)이다. 비피크는 반값이다. `result.json`의 `cost`는 0이어서(`models.json`에 단가가 없음) 토큰 수로 계산했다.

| 데이터셋 | 과제당 평균 | 범위 | 시간 |
|---|---|---|---|
| SkillsBench | $0.074 | $0.020–0.154 | 2–17분 |
| SpreadsheetBench 2 | $0.051 | $0.027–0.080 | 2.5–7분 |
| SWE (Pro V2, Live) | $0.071 | $0.033–0.114 | 6–16분 |
| Terminal-Bench 4.1 | $0.168 | 1개 | 27분 |

- 14개 합계는 피크 기준 $1.03이고, 자체 묶음은 $0.03이었다.
- 걸린 시간은 하나씩 돌린 13개가 동시 2개로 62분, Terminal-Bench 1개가 27분이었다.
- 첫 실측과 같은 과제 11개를 짝지으면, 운영 조건이 비용 1.39배, 시간 1.37배였다. 첫 실측에서 한도에 걸리지 않은 8개만 보면 비용 1.38배다.
- 예산은 넉넉했다. Terminal-Bench가 8시간 중 27분을 썼고, SWE는 50분 중 최대 16분을 썼다.

## 이 숫자를 읽을 때

- 과제당 1회, 데이터셋당 1~6개다. 비율의 구간이 넓으니 규모를 가늠하는 데만 쓴다.
- 설정은 `medium`이지만 이 모델에서는 `high`로 올라간다고 본다(pi-ai `clampThinkingLevel`). 실제 요청의 생각 수준은 이 실행에서 따로 확인하지 않았다.
- Watchdog이 없으니 멈춘 Ticket을 깨우는 경로는 시험되지 않았다.
