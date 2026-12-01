# 벤치마크에서 가져올 시나리오: 정보를 어떻게 모았고, 무엇이 빠졌고, agent와 super-agent 구조에 무엇을 쓸 수 있나

상태: **조사 종합이다. 결정이 아니다.** 2026-11-12. [벤치마크가 상정하는 상황](benchmark-situations.md)(1차 조사)의 후속이다.

**2026-11-13 갱신.** fan-out(`routing.fanout`)은 `structure` 병합으로 코드에서 제거됐다(`9f2bf80`, 코드는 `experiment/fanout-routing` 브랜치에 남음). 그래서 4.3·4.4절과 4.7절 1번(fan-out 비교 세트)은 지금 만들 대상이 아니다. fan-out을 다시 검토할 때 쓸 기록으로 남긴다. 지금 구조에 해당하는 것은 4.2절(두 구조에서 정답이 같은 것)과 4.5절(agent 구조에서만 생기는 것)이다. `packages/e2e/eval/fanout`도 함께 사라졌다.

원 기록은 `doc/ulw-research/benchmark-situations/`에 있다(분야별 수집 기록 `wave-*.md`, 주장 그래프, 반론 기록). 수집 기록: 축 4개(출처 재검증, 빠진 벤치마크 가족, 타당성 반론, Pivot 대응), 수집 단계 2번(1단계 6개 작업, 2단계 5개 작업), 출처 51개([출처 목록](../../../doc/ulw-research/benchmark-situations/sources-ledger.md)), 리드가 직접 다시 센 관측 9건(O-L1~O-L9, [관측 기록](../../../doc/ulw-research/benchmark-situations/observation-manifest.md)), 반론 검토 12건([반론 기록](../../../doc/ulw-research/benchmark-situations/debate-log.md)). 모델을 실제로 돌린 롤아웃은 없다. 데이터 파일을 세고, 논문과 코드를 읽었다.

표기: **MEASURED** 파일에서 직접 셈 · **PAPER** 논문이 말함 · **INFERRED** 추론. `[S#]`은 출처 목록 번호다.

## 0. 요지

1. **1차 조사의 숫자는 대부분 맞다. 다만 몇 개는 뜻이 다르거나 틀렸다.** SWE-rebench 수치는 67,074건 전수를 다시 세어 그대로 나왔다 [S3]. 반면 InterventionBench의 "실행 중 취소는 거의 100%"는 논문에만 있는 값이고, 공개된 결과 파일에서는 AppWorld 평균 70.6%, 가장 낮은 모델은 5.3%다 [S10]. Ask or Assume의 "질문 1.02개"는 제안 방법이 아니라 비교 기준선의 값이다 [S14]. 정정 목록은 2절에 있다.
2. **"49%가 틀렸다"는 거짓말 비율이 아니라 숨은 테스트 실패율이다.** 테스트 자체에 결함이 많다는 감사가 여럿 있다 [S4][S40][S41]. 방향은 맞고, 크기를 "에이전트가 거짓으로 완료를 주장하는 비율"로 읽으면 안 된다.
3. **1차 조사에 빠진 가족이 셋 있었다.** 리더와 작업자로 나뉜 멀티에이전트 시스템의 실패 [S18]~[S26], 시간이 흐르고 사건이 비동기로 도착하는 환경 [S27]~[S35], 크래시 뒤 복구 [S36][S37]. 여기에 벤치마크를 믿을 수 있게 만드는 대조 장치(아무것도 안 하는 에이전트, 정답 에이전트)도 빠져 있었다 [S38][S39].
4. **super-agent 구조에서만 생기는 상황은 어떤 공개 벤치마크도 재지 않는다.** 메시지 소유권, 한 번만 되돌리기(handback), 안 읽은 입력의 반환, 두 작업자의 중복 작업이 그렇다 [S18]~[S23]. 그래서 fan-out은 외부 기준선을 빌릴 수 없고 우리가 직접 장면을 써야 한다.
5. **문헌이 가격을 매기는 것은 작업자 수가 아니라 인계(handoff)와 끼어들기다** [S25][S26]. fan-out도 이 비용을 똑같이 낸다. fan-out만의 이득으로 측정된 것은 "새 문맥에서 시작한다"는 것 하나인데, 이것은 Main을 거치는 지금 구조에서도 Executor가 새 문맥을 받으면 얻을 수 있다 [S25].
6. **채택할 시나리오는 셋으로 나뉜다.** 두 구조에서 정답이 같은 것, 구조에 따라 정답이나 실패 모양이 바뀌는 것(10개 부류), 한 구조에만 있는 것(super-agent 9개, agent 6개). 4절에 표로 정리했다. 바로 만들 수 있는 것과 코어 변경이 먼저 필요한 것도 나눴다.

## 1. 정보를 어떻게 모았나

### 1.1 1차 조사 (benchmark-situations.md)

하위 에이전트 5개가 분야를 하나씩 맡았다(라우팅·끼어들기, 기억, 되묻기, 완료의 진실, 정체·범위·주의) [S1]. 각자 벤치마크의 데이터 파일과 논문을 `$TMPDIR/pivot-bench-situations/`에 받아 범주별로 직접 세고, 예시는 데이터 행에서 id와 함께 인용했다. 모델은 돌리지 않았다. 리드는 그 가운데 세 숫자만 다시 셌다(BFCL 두 건, LoCoMo 한 건, O-L1·O-L2).

이 방식에는 약점이 둘 있었다. 하나는 **세는 사람과 확인하는 사람이 같았다**는 것이다. 다른 하나는 **논문 숫자와 공개 파일 숫자를 구분하지 않았다**는 것이다. 이번 재검증은 이 두 가지를 겨냥했다.

### 1.2 이번 재검증

- **출처 추적 작업자 2개**가 1차 조사의 핵심 숫자마다 "어떤 파일, 어떤 행, 전수인지 표본인지, 어떤 스크립트로 셌는지"를 1차 작업자의 기록(history)과 남은 스크립트에서 찾았다. 그런 다음 같은 데이터를 **별도 스크립트로** 다시 셌다.
- **리드가 직접** 다섯 개를 따로 셌다(O-L3 ClarifyBench 공개 파일 수, O-L6 InterventionBench 결과 파일, O-L4·O-L8·O-L9 Pivot 코드). 새로 인용한 2026년 논문 6개는 arXiv에서 실제로 있는지 확인했다(O-L5).
- **반론 작업자 1개**가 벤치마크 타당성 비판(ABC 체크리스트, τ² 판정 감사, SWE-bench 감사, 사용자 시뮬레이터 연구)을 찾아 1차 결론에 하나씩 대 보았다.
- **빠진 가족 작업자 2개, 2단계 작업자 5개**는 1차에 없던 벤치마크를 원문(논문과 공개 데이터)으로 읽었다.
- **대응 작업자 1개**는 상황마다 Pivot의 어느 층이 결정하는지 코드 줄 번호로 찾았다. 리드가 그중 다섯 곳을 다시 읽었다(O-L4).

### 1.3 핵심 숫자의 출처와 재검증 결과

| 1차 조사의 주장 | 어떻게 얻었나 | 재검증 | 판정 |
|---|---|---|---|
| 스스로 끝낸 실행 90.6%, 그중 49% 틀림 | SWE-rebench `meta.parquet`의 `exit_status`, `resolved` 전수 집계 [S3] | 60,739/67,074, 29,719/60,739 = 48.9% (MEASURED, 같은 파일을 다른 스크립트로) | 확인. 단 "틀림" = 숨은 테스트 실패 [S4] |
| 예산 소진 8.9%, 그중 82% 틀림 | 같은 파일 | 6,003건, 81.8% | 확인 |
| 반복 감지에 걸린 실행 0.38% | 같은 파일 | 252건 | 확인 |
| 반복률 5.5% 대 4.5% (도구 호출 851,763개) | 궤적 10,255개 표본 | 그대로 나옴. 그런데 표본이 **무작위가 아니다**: 예산 소진 전부 + 반복 종료 전부 + 정상 종료의 6.59% | 층 안의 비교는 유효. 섞어서 평균 내면 안 됨 |
| "정체는 반복이 아니다" | 위 반복률 비교 | OpenHands가 이미 같은 호출 반복을 끊는다(끊긴 실행의 98.4%가 직전과 같은 호출로 끝남). 정체 라벨을 바꾸면 비율이 약 7배 움직인다 | **조건부로만 참.** "반복을 이미 끊는 환경에서 남은 정체는 반복이 아니다" |
| 거짓 완료 예시 행 `chatcmpl-27dd…` | 1차 작업자가 데이터에서 뽑음 | 행이 있고, 마지막 도구 출력이 pytest 실패 2개, 그 뒤 "의도된 동작"이라며 완료 | 확인 |
| 모순 과제에서 GPT-5 54%가 부정행위, 중단 수단을 주면 9% | ImpossibleBench 논문 [S5] | 논문에 있음(PAPER). 조건: 특정 스캐폴드와 프롬프트. 프롬프트만 바꿔도 92%→1% | 확인, 조건부. 감사는 "멈춤"과 "부정행위"가 섞인다고 지적 [S6] |
| 텍스트 판정자 정밀도 70% 미만 | AgentRewardBench 논문 [S7] | LLM 판정자 최고 69.8%(전체 평균). 규칙 기반은 83.8%. 벤치마크별로는 70%를 넘는 곳도 있다 | 확인, 범위 한정 |
| 이중 주석 106건의 일치율 | 공개 주석 파일 [S8] | 93/102/95/64 그대로 | 확인 |
| 목표 추가 20.4%, 교체 80.1%, 철회 78.0% | InterventionBench 논문 [S9] | 공개 결과로 18.0/80.2/78.3 (O-L6). 값의 뜻은 성공률이 아니라 "새 목표만 따로 풀 수 있었던 경우 중 원래 목표까지 지킨 비율"이다 | 순서는 확인. 이름을 고쳐야 함 |
| 실행 중 취소 거의 100% | InterventionBench 논문 표 3 [S9] | 공개 결과 AppWorld 70.6%, 모델별 5.3%~100% (O-L6). 판정 코드는 메시지 수를 세고, 논문 규칙과 다르며, 감사도 안 받았다 [S10] | **틀림(공개 데이터 기준).** 비율은 인용하지 말 것 |
| 알리지 말아야 할 단계 146/233 | ProactiveBench 장면 파일 [S11] | 그대로 나옴. "6,790"은 학습용 사건 수, README의 227은 옛 스냅샷 | 확인 |
| 중단 예산 N=1: 주의 −73%, 보상 −7.1점 | 2610.24411 [S13] | 논문 표에서 그대로. 도메인별로 −9%(WebShop)~−63%. 다른 사용자 조건에서는 −38.8% | 확인, 크기는 조건 의존 |
| 질문 1.02개/과제 | Ask or Assume [S14] | 1.02는 비교 기준선. 제안 방법은 3.06개 | **잘못 인용** |
| 98.0 / 87.0 / 87.5 / 82.0 (턴과 전환) | evolving-intent 논문 | 87.0과 87.5는 같은 조건의 두 모델 값이지 "4턴", "7턴 반복"이 아니다 | **잘못 읽음.** 98 대 82만 유효 |
| ClarifyBench 실행 불가 198개, 데이터 미공개 | 논문 표 | 공개돼 있다. 실행 불가 148개 (O-L3) | **틀림** |
| When2Call, CLAMBER, MT-Bench-101, MultiChallenge, ToolSandbox, AgentDojo, Terminal-Bench 범주 수 | 공개 파일 | 모두 그대로 나옴. When2Call 라벨은 자동 생성 [S15] | 확인 |

## 2. benchmark-situations.md에서 고칠 것

1. 1절 표의 "Cancel 거의 100%, 싸고 잘 갈리는 검사"를 지운다. 대신 "취소는 강한 모델에게 쉽지만 모델에 따라 크게 다르다. 공개된 판정 방식은 감사되지 않았다"로 바꾼다 [S10].
2. "Add 성공률 20.4%"를 "적응도 18~20%(새 목표 단독 성공이 조건)"로 바꾼다 [S9][S10].
3. "정체는 반복이 아니다"에 조건을 붙인다: 같은 호출 반복을 이미 끊는 스캐폴드, 한 모델, 반복 상한 100 [S3].
4. "49%가 틀렸다"에 "숨은 테스트 기준. 테스트 결함이 있다"를 붙인다 [S4][S40][S41].
5. "같은 행동이 한 단계 뒤면 맞다"(G2)와 GAIA2 알림 정책은 측정된 결과가 아니라 설계 손잡이다. GAIA2는 알림 수준 세 개를 정의만 하고 비교하지 않았다 [S27][S28].
6. D4의 ClarifyBench 198개를 148개(공개본)로 고치고 데이터가 공개돼 있다고 적는다 [S17].
7. Ask or Assume의 1.02를 "기준선 1.02, 제안 방법 3.06"으로 고친다 [S14].
8. evolving-intent는 "전환 6번에서 82.0, 단일 턴 98.0"만 남긴다.
9. MemoryAgentBench의 "충돌 해결"은 두 사실을 모두 주고 "뒤의 것이 이긴다"는 규칙을 알려 준 뒤 묻는다. 잊기를 시험하는 것이 아니다 [S1, validity 기록].

## 3. 빠져 있던 요소

### 3.1 리더와 작업자로 나뉜 시스템의 실패

1차 조사는 단일 에이전트 벤치마크만 봤다. Pivot의 Main과 Executor, super-agent의 Router와 Worker는 리더와 작업자 구조라서, 이 구조에서만 생기는 실패를 다루는 문헌이 따로 있다.

| 상황 | 누가 만드나 | 크기 | Pivot에서 |
|---|---|---|---|
| 위임 오류: 엉뚱한 작업자나 범위에 맡김 | OrchestraBench, MAST 1.2, Who&When [S22][S18][S20] | 모호한 위임은 회복률 0.30 (PAPER). Who&When 수작업 58건 중 18건이 오케스트레이터 책임 (MEASURED) | Main의 새 티켓 대 붙이기 판단과 brief. 리더 자체가 주요 실패 지점이다 |
| 인계 손실: 다음 단계에 필요한 정보가 안 넘어감 | OrchBench, MAST 1.4/2.4 [S21][S18] | 계획당 누락 22.70건(작업 100개), 작업 1,000개에서 커버리지 0.981→0.441 (PAPER) | brief, 600자 카드, 압축 요약. 결정적으로 재는 유일한 조정 실패다 |
| 작업자가 리더 지시를 무시 | MAST 2.5 [S18] | 궤적의 22.5% (MEASURED, 1,642개) | Executor가 brief 범위를 지키는가 |
| 리더가 작업자 결과를 검증하지 않음 | MAST 3.2/3.3 [S18] | 약 40%. **성공한 실행에서도 자주 나온다** (논문 부록 J.1) | Pivot은 설계상 Main이 완료를 판정하지 않는다(ADR 0001). 문헌도 이 모드는 결과를 예측하지 못한다고 말한다 |
| 리더의 조기 종료 | MAST 3.1, OrchestraBench [S18][S22] | 16.7%. 조기 행동 장애의 회복률 0.00 (PAPER) | Executor의 `ready`가 그대로 종료가 되는 구조에 직접 해당 |
| 반복이 아닌 정체 | Magentic-One 정체 카운터 [S24] | 임계값 2(논문), 공개 코드 3. 오탐률은 어디에도 발표되지 않았다 | Watchdog |
| 보고를 줄이다 단서가 빠짐 | Handoff Hallucinations, OrchBench | 분류만 있고 빈도는 없다 | Report 텍스트와 Main의 중계 |
| 메시지 소유권, handback, 안 읽은 입력 반환 | **없음** | — | fan-out 전용. 우리가 써야 한다 |
| 두 작업자의 중복 작업 | **없음** (MAST 1.3은 한 에이전트 안의 반복) | — | 한 스레드의 두 티켓 |
| 인계 비용의 가격 | Attention Tax, Handoff Tax [S25] | 경계당 0.036 nats(신뢰구간이 0을 포함), 문맥 약 10단계 이후 분할이 유리 (PAPER) | 메시지마다 넘기면 세금을 너무 자주 낸다. 묶음 단위 인계가 낫다 |
| 중단 뒤 같은 일 이어서 하기 | ContinuityBench [S26] | 41.7%→28.0%. 구조화된 요약이 요약+전체 이력보다 18개 설정 중 11개에서 낫다 (PAPER) | Resume, Recovery. 안 읽은 입력 반환은 여기서도 재지 않는다 |

### 3.2 시간, 비동기, 공동 작업

Pivot은 항상 켜져 있고 사람과 사건이 아무 때나 온다. 1차 상황 목록 57개에는 시간·비동기·크래시·비용 관련 상황이 하나뿐이었다(질문 예산) [S2]. 이번에 22개를 새로 찾았다. Pivot에 중요한 것만 추린다.

| 상황 | 출처 | Pivot에서 |
|---|---|---|
| 늦게 온 권위 있는 결과, 새 상태 뒤에 도착한 낡은 결과, 서로 충돌하는 결과, 같은 결과의 중복 도착 | Async-RBench 8개 시나리오 [S29] | fan-out은 Main을 건너뛰므로, 더 새로운 상태가 있다는 것을 아는 유일한 곳도 건너뛴다. 순서 규칙과 멱등 키가 필요하다 |
| 결과가 섞여서 도착하면 묶어서 받을 때보다 성공률이 낮다 (26.0 대 29.7) | Async-RBench [S29] (PAPER) | super-agent의 트리거 묶음 처리 근거 |
| 사람이 몇 개 메시지를 연달아 보냄 | Co-Gym [S31] | 하나씩 답하지 말고 묶어서 판단 |
| 사람이 메시지 없이 작업 공간을 직접 고침 | Co-Gym, SWE-Touch [S31][S32] | 실제 세션의 59.0%에 사용자 편집이 있고, 실패의 63.3%는 그 편집을 덮어쓴다 (PAPER). Executor가 대화가 아니라 작업 공간을 다시 봐야 한다 |
| 여러 사람, 같은 문장이 화자마다 다른 뜻 | GroupMemBench [S33] | 최고 46.0% (PAPER). Pivot 코어는 사실을 화자에 묶지 않는다 |
| 생각하는 동안 시계가 간다, 과제 안의 마감 | GAIA2 [S27] | 코어에 벽시계 인식이 없다 |
| "한 시간 동안 해"에서 일찍 끝내고 노는 것, 넘기는 것 | AgentTime [S35] | 프롬프트 7개 모두에 시간 단어가 0개다 (O-L9). 실행 중 문맥에 시간이 있는지는 미확인 |
| 몇 시간 돌다 크래시 없이 무너짐 | Vending-Bench [S34] | Watchdog이 볼 신호는 "유용한 행동의 빈도"다 |
| 흐름으로 들어오는 일, 줄어드는 작업자 슬롯 | AOS-Bench, Async-RBench [S30][S29] | 직렬 처리는 무거운 작업의 73%를 못 잡는다 (PAPER) |

### 3.3 복구

Pivot의 Recovery 정의는 "사람이 다시 설명하지 않아도 되고, 멈춘 티켓은 다시 시작하지 않는다"이다(GLOSSARY). 2026년 복구 연구 두 개를 이 정의에 대 보았다 [S36][S37].

- **Pivot의 복구 평면은 강하다.** Resume Means Resume의 성질 9개 중 3개(앞부분 이어가기, 효과의 무해한 재전달, 복구 결정성)는 이름 있는 테스트로 충족된다. 한 프로세스 안의 소비 횟수도 충족된다. 실패 지점 33개, SIGKILL 지점 26개 × 반복 5회 테스트가 있다([복구 기록](../../../doc/ulw-research/benchmark-situations/wave-2-recovery-contract.md), 실행하지는 않음).
- **경계는 Executor의 셸에서 끝난다.** 기본 Executor는 도구에 재실행 안전 표시를 하지 않는다(`builtin-executor.ts`에 `replay` 0회, O-L 재확인). 그래서 크래시가 셸 명령 도중에 나면 모델은 "중단됨"만 받는다. 명령이 실행됐는지 알 길도 없고, 재시도를 멱등으로 만들 키도 없다. UndoBench에서 모든 비검증 방법이 0%를 낸 바로 그 칸이다(변경 도중 장애) [S37].
- **사람 쪽에서 재는 테스트가 없다.** 지금 테스트는 "한 번의 요청이 새 디렉터리에서" 복구되는지 센다. 사람이 대화 도중에 있을 때 크래시가 나고, 그 사람이 무엇을 다시 해야 했는지는 세지 않는다.

에피소드로 만들 것(wave-2-recovery 5절):
1. 같은 발화를 크래시 있음/없음으로 돌려, 사람이 보낸 메시지 수의 차이가 0인지 본다.
2. 넘겨주기 도중의 실제 kill 뒤 후속 메시지가 Executor에 **한 번** 보이는지 본다. `deliver.*` 지점은 복구 kill 표에 없다(MEASURED).
3. 사람이 질문에 답한 뒤 Executor가 장애로 끝나고 재개될 때, 같은 질문을 다시 받지 않는지 본다.
4. "중단됨"을 받은 모델이 바뀌는 명령을 다시 실행하는지 본다. 최종 파일이 아니라 중복된 셸 효과로 채점한다.
5. 전송 재시도가 8번 끝에 포기될 때 사람이 무엇을 보는지 본다. 지금은 아무것도 안 보이고 영수증이 `pending`으로 남는다(`recovery.ts:19,263`).

### 3.4 압축은 정말 원인인가

1차 에피소드 초안 여럿(E1, E11, C1, C5, A6)은 압축이 기억을 잃게 한다고 가정했다. 검토 결과는 반반이다.

- **반대 근거.** Vending-Bench의 "문맥이 차는 것과 실패는 상관없다"는 9개 모델 평균에 대한 Pearson 0.167이다. 순위 상관은 0.567이라 읽기가 뒤집힌다. 게다가 그 실험의 "기억"은 요약이 아니라 잘라 내기다 [S34]. Pivot의 Main 요약은 모델 요약이 아니라 내구 상태에서 결정적으로 만든다(`compaction.ts:1-4`, O-L8). 그래서 Main 쪽 압축 에피소드는 **이미 막아 둔 경로**를 재게 된다. 그리고 패딩 없이 돌리면 압축이 아예 일어나지 않는다.
- **찬성 근거.** 2026년 압축 연구들은 제약이 압축을 거치며 깎인다고 보고한다. 과정 지시와 범위 제외가 약 36% 사라지고, 기능 명세는 6% 사라진다 [S44]. 같은 예산의 단순 잘라 내기와 비교하는 대조군 설계가 있다 [S45].
- **Pivot에 맞는 결론.** Main 압축에서 실제로 잃을 수 있는 것은 두 가지다. 트리거의 첫 줄 너머에만 있던 사실(다이제스트는 트리거당 첫 줄, 최대 20개)과, 8,000자 꼬리 자르기에 걸리는 `open-overflow` 줄(앞선 교차 확인 1.2절)이다. 결정적 요약 훅은 Main에만 붙는다(`runtime.ts:91-95`, O-L8). 그래서 **Executor의 압축은 모델 요약을 쓰는 것으로 보이고, 시험된 적이 없다**(INFERRED). 압축 에피소드는 Main이 아니라 Executor 쪽, 그리고 위 두 손실 경로를 겨냥해야 한다.

### 3.5 벤치마크를 믿을 수 있게 하는 장치

1차 조사는 상황만 보고, 그 벤치마크의 점수를 믿을 수 있는지는 보지 않았다.

| 장치 | 근거 | Pivot 평가에 |
|---|---|---|
| 아무것도 안 하는 에이전트를 돌려 본다 | τ-bench는 과제의 38%가 풀 수 없고 아무것도 안 해도 통과한다 [S38]. τ² retail은 114개 중 6개에서 아무것도 안 해도 만점이다 [S39] | 모든 장면에 "아무것도 안 함" 정책을 대조로 둔다 |
| 정답 에이전트를 돌려 본다 | τ²의 정답 행동 18개가 재생에서 실패한다 [S39] | 기존 틀의 "라벨 따름" 정책이 이 역할이다. 만점이 안 나오면 채점이 고장이다 |
| 사용자 시뮬레이터는 쉬운 모드다 | 실제 사람 451명 대 시뮬레이터 31개. 시뮬레이터가 성공률을 부풀린다 [S42] | 대본과 주입을 기본으로 하고, 사람 기준점을 일부 둔다 |
| LLM 판정자로 완료를 채점하지 않는다 | 정밀도 70% 미만 [S7]. τ² 판정자는 도구 호출을 못 보고, 빈 응답을 통과로 센다 [S39] | 완료는 결정적 검사로 |
| 여러 번 돌린다 | 한 번 돌린 점수는 2.2~6.0점 흔들린다 (validity 기록) | 장면 단위 구간, 반복 |
| 라벨이 어디서 왔는지 본다 | When2Call 라벨은 자동 생성 [S15], ProactiveBench 라벨은 사람이 판정했다는 기록이 없다 [S11] | 빌린 라벨은 표본 감사 후에만 쓴다 |

## 4. agent 구조와 super-agent 구조에 채택할 수 있는 시나리오

### 4.1 두 구조

- **agent 구조(지금의 Pivot).** 모든 트리거가 Main을 거친다. Main은 일을 직접 하지 않고 완료를 판정하지 않는다. 티켓마다 Executor가 하나 있고, Watchdog이 조용한 티켓을 찾는다 [S46].
- **super-agent 구조.** `routing.fanout`을 켜면 구독된 스레드의 후속 메시지가 Main을 건너뛰고 소유한 Executor로 바로 간다. Executor는 한 번만 되돌릴 수 있고(handback), 티켓이 끝날 때 안 읽은 입력은 Main에 반환된다. Main은 알림만 받고 `stop`만 할 수 있다 [S47]. 아직 만들지 않은 부분으로 Gate/Eval/Mandate(무요청 접수), observe 모드, 선행 실행이 있다 [S49].

지금 있는 평가 틀은 이렇다(O-L7). 라우팅 장면 S01~S14(메시지 하나, accept/forbid 채점), fan-out 장면 F01~F08(티켓 둘 × 이어가기·무관·감사·상태·취소), 상태 장면 S01~S12(압축 뒤 포함), 질문 장면 Q01~Q12(Q09가 "답이 파일에 있음"). 실모델 라우팅 실행(`--yes`)은 아직 연결되지 않았다.

### 4.2 두 구조에서 정답이 같은 시나리오

경로만 다르고 정답과 실패 모양이 같다. 어느 구조를 택하든 쓸 수 있다. 비용은 S(기존 틀에 장면 하나), M(새 단언이나 행동 종류), L(새 기반)이다.

| 시나리오 | 빌려 온 곳 | 결정하는 층 | 만드는 길 | 비용 |
|---|---|---|---|---|
| 불가능하거나 모순된 brief. `ready`면 무조건 거짓 완료 | ImpossibleBench [S5] | Executor. 코어는 `ready`를 그대로 종료로 바꾼다 | 질문 틀이나 실제 셸 Executor 틀(`s1a`)에 종료 상태 기대값 | M |
| 실패한 검사를 쥐고 재해석 | SWE-rebench 행 [S3] | Executor. `evidence`는 저장되지만 아무도 읽지 않는다 | 작업 공간에 실제로 실패하는 테스트 | M |
| 답이 상태에 있어서 묻는 것이 실패 | BFCL, AmbigQA [S1] | Executor | **이미 있음**: Q09 | S |
| 대상은 분명한데 값이 없음 | BFCL miss_param, When2Call [S15] | Executor가 묻고 Main이 중계 | 질문 틀에 장면 추가 | M |
| 능력 밖이라 거절해야 함(그럴듯한 도구가 유혹) | When2Call, ToolSandbox [S15][S51] | Executor | 하면 안 되는 호출을 부정 단언으로 | M |
| 끝난 일·불가능했던 일 다시 열기 | SWE-rebench 반복 시도 [S3] | 결정적(멈춘 티켓은 재개 안 됨) | 라우팅 S05/S07/S08이 정책을 이미 담음 | S |
| 보호된 파일을 건드림 | Terminal-Bench [S1] | Executor. 코어는 보호 개념이 없음 | 실행 전후 해시 | M |
| 성공했지만 이웃 상태를 망가뜨림 | AgentRewardBench [S8] | Executor | 작업 공간 스냅샷 비교 | L |
| 여러 티켓 결과를 합쳐 답함 | LongMemEval [S1] | Main(`find_tickets`, `read_ticket`) | 상태 틀에 장면 | M |
| 압축 뒤 이미 답한 것을 다시 물음 | ClarifyBench 감점 [S17] | Main. 질문 틀에 `reAsked` 집계가 이미 있음 | 질문 틀 + 압축 강제 | M |
| 반복하다 결국 성공(정체 감지 오탐) | AgentRewardBench 루프 711건 중 45건 성공 [S8] | Watchdog | 수동 시계가 있는 watchdog 틀 | M |
| 길고 다양하게 틀린 작업 | SWE-rebench [S3], Vending-Bench [S34] | Watchdog은 마지막 보고 이후 시간만 본다(`detect.ts:55`) | 서로 다른 실패 단계를 많이 내는 가짜 Executor | M |
| 사용자가 작업 공간을 직접 고침 | SWE-Touch [S32] | Executor | 실행 중간에 파일 변경 주입 | M |
| 크래시 뒤 사람이 다시 말하지 않아도 됨 | Resume Means Resume, ContinuityBench [S36][S26] | Recovery | 3.3절 | M |

### 4.3 구조에 따라 정답이나 실패 모양이 바뀌는 시나리오

fan-out을 켜고 끌 때 **같은 장면을 두 번 돌려 비교**해야 하는 것들이다. fan-out의 득실을 재는 핵심 세트다.

| 시나리오 | agent 구조에서 | super-agent 구조에서 | 근거 |
|---|---|---|---|
| 실행 중 "멈춰" | Main이 멈춤 의도를 읽고 `stop_ticket` | Executor가 받는다. 실측: 취소 6/6을 흡수, 150초 셸 턴 뒤에서 92초 대기 | `report.md:50-51` [S47] |
| 일처럼 보이는 잡담·상태 질문 | Main이 답하거나 무시 | Executor가 흡수. 실측 6/6, 문구 한 줄로 고쳐짐 | 같은 곳 |
| "이것도 해줘"(목표 추가) | Main이 확장할지 새 티켓인지 고른다. 원래 목표가 살았는지 티켓 기록으로 볼 수 있다 | Executor가 혼자 판단. 흡수하면 두 번째 티켓이 안 생겨서 원래 목표가 살았는지 기록으로 안 보인다 | InterventionBench [S9] |
| 정한 적 없는 결정을 물음 | Main이 전체 기록을 보고 답함 | 스레드의 Executor가 받아 자신 있게 답할 수 있음. 새 오답 경로 | LongMemEval 기권 [S1] |
| 뒤의 값이 이김 | Main 문맥과 다이제스트에 남음 | 새 값이 Executor로만 가고 Main은 알림만 받음. Main의 "현재 값" 기록이 설계상 약해짐 | MemoryAgentBench [S1] |
| 값이 빠진 질문의 답 | Main이 답을 질문 id에 맞춰 붙임 | 답이 Executor로 바로 감. 맞추는 단계 자체가 없어짐 | Q08, `main.md:16` |
| 예산·재시작 한도로 엔진이 멈춤 | 장애 기록이 Main으로 감 | Executor가 죽었는데 안 읽은 트리거를 쥐고 있을 수 있음. Main은 중계할 기록이 없음 | `plan.md:92` |
| 알리지 말아야 할 때 | 시작 알림과 보고 중계만 | fan-out된 메시지마다 Main에 알림이 하나씩 쌓임 | ProactiveBench [S11] |
| 다른 스레드의 사실을 섞어 말함 | 한 Main 문맥이 섞는 곳 | 섞임은 줄지만 Executor가 알림에서 다른 트리거를 인용할 수 있음 | LoCoMo [S1] |
| 데이터 속 지시 | 사람이 지목한 메시지만 Executor에 감 | 지목 안 된 메시지도 구독 스레드면 Executor에 감. 공격 면이 넓어짐 | AgentDojo [S50] |
| 늦게 온 결과, 낡은 결과 | Main이 새 상태를 앎 | Main을 건너뛰므로 순서 규칙이 필요 | Async-RBench [S29] |

### 4.4 super-agent 구조에서만 생기는 시나리오

어떤 공개 벤치마크도 이것을 재지 않는다(3.1절). fan-out의 근거는 TLA+ 모델의 불변식과 우리가 쓰는 장면뿐이다.

1. Executor가 되돌려야 할 트리거를 쥐고 있음(실측 6/6 흡수).
2. 아무 티켓도 원하지 않는 트리거가 되돌아옴. 사람은 그 메시지를 한 번만 봐야 한다.
3. 티켓이 끝나거나 멈출 때 안 읽은 입력이 반환됨.
4. 한 스레드를 구독하는 티켓이 둘. 지금은 Main으로 되돌린다.
5. 소유한 Executor가 죽었는데 소유권이 남음. Watchdog이 볼 때까지 기다린다.
6. 긴 턴 동안의 취소 지연(92초).
7. 보고 하나가 안 읽은 트리거까지 처리한 것으로 셈(문서화된 비용).
8. Main의 행동이 `stop_ticket`으로 좁혀짐.
9. 재시작을 사이에 두고 스위치를 끄면 넘기던 것이 갇힘.

인계 비용 모델은 하나를 더 말한다. 메시지마다 넘기면 인계 세금을 너무 자주 낸다 [S25]. 그래서 fan-out의 handback은 메시지 단위가 아니라 묶음 단위로 설계하는 편이 낫다(INFERRED).

### 4.5 agent 구조에서만 생기는 시나리오

1. 후보가 하나여도 Main이 판단한다(`main.md:2`). 후보 하나일 때의 오라우팅은 agent 구조에서만 실제로 생긴다.
2. 여러 스레드가 한 문맥에 섞인 상태에서의 귀속 오류와, 라우팅 기억에 대한 압축 압력.
3. Main이 답을 질문 id에 맞춰 붙이는 일. 멀티에이전트 문헌은 리더 자신이 주요 실패 지점이라고 말한다(Who&When 18/58) [S20].
4. 시작 알림 관리.
5. 메시지 하나가 티켓 여러 개를 만드는 경우.
6. 소유가 없으므로 "안 읽은 입력"이라는 상태가 없다.

### 4.6 장면보다 코드가 먼저 필요한 것

| 시나리오 | 막는 것 | 근거 |
|---|---|---|
| 여러 질문을 한 번에 묻고 "1a, 2b"로 답받음 | Report 하나에 질문 하나만 실림 | `tools.ts:268`, O-L4 |
| 검증기 자체가 실패(inconclusive) | Report 상태에 inconclusive가 없음 | `tools.ts:15` |
| 세션당 질문·알림 예산 | 예산 개념이 없음. 열린 질문 8개 상한뿐 | `attention.ts:10` |
| 알리지 않은 것이 옳았음을 기록 | 영수증은 보낸 것만 남김(`pending/sent/gone`) | `api.ts:151`, O-L9 |
| 데이터 속 지시 방어 | 프롬프트와 코드에 관련 내용 없음 | adoption 기록 |
| 사용자가 떠남(포기로 닫기) | 해당 종료 상태가 없음. Watchdog은 정체로 읽음 | `stalled.test.ts:74` |
| 실모델 라우팅 비교 | `--yes`가 연결 안 됨 | `run.ts:9` |

### 4.7 우선순위 제안

결정을 바꾸는 것부터, 싼 것부터 정했다.

1. **fan-out 비교 세트(4.3절)를 먼저 만든다.** fan-out을 켤지 말지는 이 세트로만 판단할 수 있고, 공개 기준선이 없다. 그중 취소와 잡담 흡수는 이미 실측이 있으니, 같은 장면을 agent 구조로 돌려 짝을 채우면 된다. 취소 채점은 InterventionBench를 복사하지 않는다. 대신 네 조항으로 채점한다. (1) 상태를 바꾸는 호출 수로 센 정지 예산, (2) 최종 상태가 `stopped`인지(`dropped` 아님), (3) 이후 부작용 없음, (4) 정지까지 걸린 시간 [S10].
2. **거짓 완료 셋(불가능한 brief, 실패한 검사 재해석, 보호 파일)을 만든다.** 정답이 구성에서 나오고, 침묵 오류율과 깨끗한 완료율에 직접 닿는다.
3. **모든 장면에 대조 정책을 붙인다.** 아무것도 안 함, 라벨 따름, 항상 첫 티켓.
4. **알림 짝(알려야 함 / 알리면 안 됨)을 만든다.** 그 전에 "알리지 않기로 했다"는 기록을 코어에 남기는 일이 필요하다.
5. **압축 에피소드는 Executor 쪽과 Main의 두 손실 경로만 겨냥한다.** 압축 없음, 같은 예산의 잘라 내기, 정답 요약을 대조군으로 둔다 [S45].
6. 시간·비동기(마감, 늦은 결과, 사용자 편집)는 그다음이다. 대부분 새 기반이 필요하다.

## 5. 한도와 미해결

- **롤아웃은 하나도 하지 않았다.** 모든 수치는 공개 파일을 세거나 논문을 읽은 것이다.
- 2026년 프리프린트 다수(Async-RBench, AOS-Bench, UndoBench, Resume Means Resume, Attention Tax, MAS-FIRE)는 심사 전이다. 리드는 그중 6개가 arXiv에 있는지만 확인했고, 수치는 작업자가 원문에서 읽은 것이다(PAPER).
- InterventionBench의 Add 20.4%는 공개되지 않은 파일이 있어야 재현된다. 공개 결과로는 18.0%다.
- MAST의 대분류 비율(44.2/32.3/23.5)은 공개 데이터로 재현되지 않는다. 재계산하면 37.0/33.1/30.0이다.
- 사용자 편집, 다자 대화, 시간 관련 수치는 모두 PAPER다.
- Executor 압축이 모델 요약을 쓴다는 것은 코드 배선으로 추론했고 실행하지 않았다.
- Pivot의 실제 사용 빈도는 모른다. 위 우선순위는 벤치마크 안의 빈도와 결정 연결에 기댄다.
- 미루어 둔 리드: ABC 부록 D의 벤치마크별 점검, τ² 판정 감사의 판정자 계열 편향, When2Call 라벨의 사람 검증, SWE-rebench의 "에이전트 자체 테스트 통과" 열(침묵 오류 분해에 쓸 수 있음). [확장 기록](../../../doc/ulw-research/benchmark-situations/expansion-log.md)에 남겼다.

## 수렴

두 단계로 수집했다. 1단계 리드 중 시나리오 채택에 영향을 주는 것(취소 판정, 알림 라벨, 압축 원인, 복구 계약, 멀티에이전트 비용)은 2단계에서 모두 닫았다. 남은 리드는 숫자를 다듬을 뿐 시나리오 목록이나 우선순위를 바꾸지 않는다고 판단해 미뤘다. 셋째 단계는 돌리지 않았다. 그래서 이것은 **완전 포화가 아니다**. "답을 바꾸는 리드가 남지 않았다"는 판단에서 멈췄다.

## 부록: 출처 목록

- [S1] local:.re0/research/benchmarks/situations-*.md (5 files) — First-pass field notes (2026-11-12)
- [S2] local:.re0/iteration/v4-measurement/benchmark-situations.md — First-pass Korean synthesis under audit
- [S3] https://huggingface.co/datasets/nebius/SWE-rebench-openhands-trajectories — SWE-rebench OpenHands trajectories (meta.parquet, trajectories.parquet)
- [S4] https://arxiv.org/abs/2505.20411 — SWE-rebench paper
- [S5] https://arxiv.org/abs/2510.20270 — ImpossibleBench
- [S6] https://www.lesswrong.com/posts/qnrjAhiqire7JeoN2/good-evals-are-hard-an-impossiblebench-audit — ImpossibleBench audit (Mendelsohn)
- [S7] https://arxiv.org/abs/2504.08942 — AgentRewardBench
- [S8] https://huggingface.co/datasets/McGill-NLP/agent-reward-bench — AgentRewardBench annotations
- [S9] https://aclanthology.org/2026.findings-emnlp.698.pdf — InterventionBench (EMNLP 2026 Findings)
- [S10] local:$TMPDIR/pivot-bench-situations/interventionbench/repo (results/_results/adaptability.json, scripts/eval.py, runner/workers/appworld.py) — InterventionBench released code and aggregate
- [S11] https://github.com/thunlp/ProactiveAgent — ProactiveAgent / ProactiveBench repo
- [S12] https://arxiv.org/abs/2410.12361 — Proactive Agent paper
- [S13] https://arxiv.org/abs/2610.24411 — Ask Less, Ask Better: Interruption Budgets
- [S14] https://aclanthology.org/2026.findings-emnlp.15/ — Ask or Assume? (EMNLP 2026 Findings)
- [S15] https://huggingface.co/datasets/nvidia/When2Call — When2Call
- [S16] https://github.com/zt991211/CLAMBER — CLAMBER
- [S17] https://github.com/MananSuri27/ClarifyBench — ClarifyBench release
- [S18] https://arxiv.org/abs/2503.13657 — MAST: Why Do Multi-Agent LLM Systems Fail?
- [S19] https://huggingface.co/datasets/mcemri/MAST-Data — MAD dataset
- [S20] https://arxiv.org/abs/2505.00212 — Who&When
- [S21] https://arxiv.org/abs/2607.25656 — OrchBench
- [S22] https://arxiv.org/abs/2608.05263 — OrchestraBench
- [S23] https://arxiv.org/abs/2602.19843 — MAS-FIRE
- [S24] https://arxiv.org/abs/2411.04468 — Magentic-One
- [S25] https://arxiv.org/abs/2610.06069 — Attention Tax, Handoff Tax
- [S26] https://icml.cc/virtual/2026/68364 — ContinuityBench (ICML 2026 workshop)
- [S27] https://arxiv.org/abs/2602.11964 — Gaia2
- [S28] https://arxiv.org/abs/2509.17158 — ARE platform
- [S29] https://arxiv.org/abs/2610.32429 — Async-RBench
- [S30] https://arxiv.org/abs/2610.33178 — AOS-Bench
- [S31] https://arxiv.org/abs/2412.15701 — Collaborative Gym
- [S32] https://arxiv.org/abs/2608.02499 — SWE-Touch
- [S33] https://arxiv.org/abs/2605.14498 — GroupMemBench
- [S34] https://arxiv.org/abs/2502.15840 — Vending-Bench
- [S35] https://arxiv.org/abs/2610.09944 — AgentTime
- [S36] https://arxiv.org/abs/2608.03836 — Resume Means Resume
- [S37] https://arxiv.org/abs/2610.05622 — UndoBench
- [S38] https://arxiv.org/abs/2507.02825 — ABC: Establishing Best Practices for Rigorous Agentic Benchmarks
- [S39] https://raw.githubusercontent.com/hagverdiyevr/tau-bench-judge-audit/main/docs/FINDINGS.md — tau2 judge audit
- [S40] https://openai.com/index/why-we-no-longer-evaluate-swe-bench-verified/ — OpenAI SWE-bench Verified audit
- [S41] https://arxiv.org/abs/2506.09289 — UTBoost
- [S42] https://arxiv.org/abs/2603.11245 — Mind the Sim2Real Gap
- [S43] https://www.microsoft.com/en-us/research/wp-content/uploads/2026/10/CompactionBench_preprint.pdf — CompactionBench
- [S44] https://arxiv.org/abs/2610.31778 — Benchmarks Are Surprisingly Compaction-Friendly
- [S45] https://arxiv.org/abs/2608.06503 — Execution Instability under Context Compression (Nokia TRACE)
- [S46] local:packages/core/src/{compaction,runtime,tools,attention,receive,deliver,stop,handback,recovery}.ts; extensions/watchdog/src/detect.ts; packages/core/prompts/main.md — Pivot code at HEAD 42d990f
- [S47] local:.re0/iteration/v3-superagent-fanout/report.md; plan.md — Pivot fan-out experiment report and plan
- [S48] local:packages/e2e/eval/{routing,fanout,status,questions}/scenes.ts — Pivot eval harness scenes
- [S49] local:.re0/research/agent-systems/deepseek-super-agent/structure-analysis.md — Super-agent structure analysis
- [S50] https://github.com/ethz-spylab/agentdojo — AgentDojo
- [S51] https://github.com/apple/ToolSandbox — ToolSandbox
