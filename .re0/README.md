# re0 작업 사이클

기록은 작업 사이클별 `iteration/<version>-<workname>/` 폴더에 둔다. 이 버전은 패키지 릴리스 버전과 별개다. 같은 사이클의 회고와 계획은 같은 폴더에서 관리하고, 새 사이클을 시작할 때 다음 버전 폴더를 만든다. 빈 미래 버전 폴더는 미리 만들지 않는다.

현재 기록 버전: **v4**(측정 사이클). 구현의 기준 기록은 v2다. v2는 1st 사용 경험과 lead–lane 핵심 협업 흐름을 담았고, v3는 슈퍼에이전트 분석을 Pivot에 적용해 볼 때의 질문·모델·인지부하를, v4는 Pivot의 품질을 무엇으로 어떻게 잴지를 다룬다. v1은 과거 설계·실험 근거이며 현재 구현이나 확정 구조를 뜻하지 않는다.

| 버전 | 범위                                         | 기록                                                                                                                                                                                    |
| ---- | -------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| v4 | 품질 측정: 핵심 지표(거짓 완료율)와 그 밖의 지표, 실사용 시나리오, 공개 벤치마크를 Pivot 실행으로 바꾸는 구조 | [지표: 핵심과 그 밖의 것](iteration/v4-measurement/metrics-shortlist.md), [벤치마크 변환 구조](iteration/v4-measurement/benchmark-conversion.md), [첫 실측: 과제 30개](iteration/v4-measurement/first-run-30.md), [실사용 시나리오](iteration/v4-measurement/real-usage-scenarios.md), [벤치마크가 상정하는 상황](iteration/v4-measurement/benchmark-situations.md), [벤치마크에서 가져올 시나리오](iteration/v4-measurement/benchmark-scenarios-adoption.md), [텔레메트리 계획](iteration/v4-measurement/telemetry-plan.md), [벤치마크 측정 방법](iteration/v4-measurement/benchmark-measurement.md), [지표 교차 확인](iteration/v4-measurement/metrics-benchmark-crosscheck.md), [첫 지표 분석](iteration/v4-measurement/metrics.md), [벤치마크 조사](research/benchmarks/), [벤치마크 데이터 구조](research/benchmarks/data-structures.md), 구현 이슈 `.scratch/false-completion-bench/` |
| v3 | 슈퍼에이전트 분석을 Pivot에 적용하는 실험: fan-out의 약속과 비용, 인지부하 | [fan-out 계획](iteration/v3-superagent-fanout/plan.md), [모델 첫 실행 기록](iteration/v3-superagent-fanout/report.md), [인지부하·시나리오](iteration/v3-superagent-fanout/attention-budget.md) |
| v2 | Pi 패키지 중심 방향·1st 사용 경험(수정안 적용: Lead–Lane, 동시 작업, 완료 신호·검증)·2nd 남은 범위·1st 설계(B, Durable 최대 활용) | [메모](iteration/v2-pi-native-gateway/re0-memo.md), [인터뷰 계획](iteration/v2-pi-native-gateway/plan.md), [스토리 케이스·출처](iteration/v2-pi-native-gateway/story-cases.md), [Durable 구조안](iteration/v2-pi-native-gateway/durable-structure.md), [다중 봇 구상](iteration/v2-pi-native-gateway/multi-bot-structure.md), [Dori 사용 증거](iteration/v2-pi-native-gateway/dori-usage-evidence.md), [1st 합의 수정안](iteration/v2-pi-native-gateway/memo-amendment-1st.md), [1st 설계 스케치](iteration/v2-pi-native-gateway/1st-design/rationale.md), [1st 시나리오 재정렬](iteration/v2-pi-native-gateway/1st-design/scenario-realigned.md) |
| v1 | 최초 설계·실험과 Gateway Harness 경계 재확정 | [회고](iteration/v1-gateway-harness/re0-memo.md), [Gateway 연결 설계 초안](iteration/v1-gateway-harness/gateway-design.md) |

## 다른 구현 조사 (research/)

같은 pi-durable 계열(또는 같은 모양)의 구현을 읽고 비교한 메모. 각 메모는 읽은 범위와 실행하지 않은 것을 앞머리에 적는다. 이 조사에서 나온 이슈는 `.scratch/`에 있다(cli, codemode, personality, skills, cron, workspace).

| 대상 | 메모 |
| ---- | ---- |
| 비교표 (Pivot, Pots, Batty, Dori, Ultimate) | [comparison.md](research/comparison.md) |
| Pots (`Crokily/pi-durable-bot`) | [pots-pi-durable-bot.md](research/pots-pi-durable-bot.md) |
| Batty (`jeffton/batty`) | [batty.md](research/batty.md) |
| Dori (`~/.dori`, `dori-superagent`) | [dori.md](research/dori.md) |
| Ultimate (`HazAT/ultimate`) | [ultimate.md](research/ultimate.md) |

## 외부 글 메모 (research/)

구현이 아니라 외부 글을 읽고 Pivot과 대조한 메모. 읽은 범위와 실행하지 않은 것은 각 메모 앞머리에 적는다.

| 글 | 메모 |
| ---- | ---- |
| Anthropic, "Building always-on agents" (William Hu, 2026-11-13) | [always-on-agents-anthropic.md](research/always-on-agents-anthropic.md) |
