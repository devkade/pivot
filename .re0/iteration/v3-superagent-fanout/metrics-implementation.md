# 지표 계측 구현 설계

상태: **설계안이다. 결정이 아니다. 코드는 아직 없다.** 2026-11-06. [metrics-design.md](metrics-design.md)(무엇을 잴까)와 [instrumentation.md](instrumentation.md)(어떻게 잴까) 위에서, 이 저장소에 무엇을 어떻게 넣을지 정한다. 근거는 코드와 배포 DB 스냅샷이다. 병렬 설계 탐색(architect)은 돌리지 않았다. 한 사람이 읽은 설계안이다.

증거 태그: **[실측]** 스냅샷 쿼리 · **[코드]** 저장소 코드 · **[추론]** · **[미확인]**.

## 0. 이전 문서에서 줄어든 것

`instrumentation.md`는 새 계측 E1~E5를 제안했다. 다시 읽고 확인하니 셋이 필요 없다.

| 이전 제안 | 판정 | 이유 |
|---|---|---|
| E1 진척 샘플러 (Watchdog이 작업 공간 HEAD를 읽음) | **불가능, 방향 수정** | Watchdog은 `WatchdogReader`로 `health/openTickets/thread/receipt`만 읽는다. 작업 공간 경로가 없다. [코드: plugin-sdk/src/watchdog-reader.ts] 작업 디렉터리는 Executor 소유다(ADR 0011). 진척은 **도구 호출 스트림에서 오프라인으로** 분류한다(3.3절) |
| E2 알림 글자 수와 귀속 | **불필요** | `pivot.receipt` 문서가 `text`를 영구 보존한다. [코드: docs.ts ReceiptState] 글자 수는 쿼리로 나온다. 귀속은 스레드 구독(`pivot.ticket-threads`)으로 잇는다 |
| E3 기간 종료 집계 | **불필요** | 모든 엔트리 종류에 메시지 타임스탬프가 있다(`pi.assistant`, `pi.tool-result`, `pi.user`, `pivot.report`, `pivot.trigger`). [실측] 보고 이력은 엔트리에서 복원한다 |

남는 새 방출은 둘이다. 컨텍스트 조립 기록(구조 결정 뒤)과 결정 기록(설계 전). **P0는 새 방출 없이 질의 계층만 만든다.**

## 1. 데이터 형태 (먼저 고정)

계산 전에 어떤 사실을 뽑는지부터 못박는다. 추출(읽기, 불순)과 계산(순수)을 나누는 이유는 계산만 고정 입력으로 테스트하기 위해서다.

```ts
// 한 티켓의 사실. 추출기가 만들고 계산기가 읽는다.
type TicketFacts = {
  ticketId: string;
  startThread: string;
  periods: PeriodFact[];            // pivot.ticket 작업 하나가 기간 하나
  tokens: { model: string; input: number; output: number; cacheRead: number }[]; // 이 티켓 대화의 pi.usage
  toolCalls: ToolCallFact[];        // 이 티켓 Executor 대화의 도구 호출
  reports: ReportFact[];            // Executor 대화의 report 도구 호출 + Main의 pivot.report 엔트리
};
type PeriodFact = {
  index: number;
  reason: "start" | "resume" | "retry";
  resumeTriggerId: string | null;
  startedAt: number | null;         // 입력에는 시각이 없다. 첫 엔트리 시각 또는 트리거 시각으로 근사한다
  endedAt: number | null;           // result.endedAt
  state: "ready" | "dropped" | "failed" | "stopped" | null;
  evidence: string | null;
  assignments: number;
};
type ToolCallFact = { at: number; name: string; argsHash: string; ok: boolean | null };
type ReportFact = { at: number; state: string; seq: number; evidenceHash: string | null; question: boolean };
type TriggerFact = {
  triggerId: string; threadKey: string; at: number; addressed: boolean;
  disposition: "filtered" | "main-session" | "ticket" | "none";
  deliveredTo: { ticketId: string; result: "delivered" | "resumed"; answers: string[] }[];
  label?: "continue" | "correct" | "restate" | "unrelated";   // 사이드카에서만 온다
};
type NotificationFact = { messageId: string; threadKey: string; chars: number; status: string; createdAt: number; attempts: number };

// 계산기 출력. 값이 없을 때 이유를 값과 같은 모양으로 낸다.
type MetricResult = {
  id: string;
  status: "ok" | "insufficient" | "unavailable";
  n: number;                        // 분모 표본 수
  value: number | null;
  ci?: [number, number];            // 비율이면 Wilson 95%
  nMin: number;
  reason?: string;                  // unavailable이면 무엇이 없는지
};
```

원칙 둘.
- **`status`가 값의 일부다.** 표본 부족과 데이터 없음을 `0`으로 출력하지 않는다. 0은 측정값이다.
- **본문은 사실 타입에 넣지 않는다.** 해시와 길이만 넣는다. `TriggerFact`에 텍스트가 없는 이유다. 라벨링 도구만 `pivot.sqlite`에서 텍스트를 직접 읽는다.

## 2. 구조와 의존 규칙

`readStatus`가 이미 같은 문제를 푼 방식을 그대로 따른다. [코드: host/src/status.ts, core/src/status.ts]

```
packages/core/src/metrics/            (Durable 문서를 읽는 곳은 core뿐이다. B9)
  facts.ts       readFacts(storage, models) → { tickets, triggers, notifications }   // 불순, 읽기 전용
  compute.ts     computeMetrics(facts, labels, config) → MetricResult[]              // 순수
  progress.ts    classifyToolCalls(calls) → progress events                           // 순수
  index.ts       readMetrics(storage, models, options)
packages/host/src/
  metrics.ts     withSnapshot(pivot.sqlite) → readMetrics. status.ts의 withSnapshot을 공유한다
  metrics-cli.ts `npm run metrics -w @pivot/host`. 텔레메트리 스냅샷과 라벨 파일을 읽어 합친다
```

- **B9.** 호스트 코드는 문서 정의, 트랜잭션, Harness 커밋에 닿으면 안 된다. [코드: scripts/check-deps.ts] 그래서 Durable 읽기는 core에 둔다.
- **텔레메트리 읽기는 호스트에 둔다.** 텔레메트리는 Pivot 상태가 아니다. 호스트가 `telemetry.sqlite`를 읽기 전용으로 열고 스팬 집계를 계산기에 `facts` 옆의 별도 입력으로 넘긴다.
- **쓰기는 없다.** 스냅샷만 읽는다. 라이브 파일을 열지 않는다(`status.ts`의 이유와 같다: Durable의 열기 경로는 쓰기 트랜잭션을 돌린다).
- **새 패키지를 만들지 않는다.** `check-deps` 규칙을 새로 쓸 이유가 없다.

## 3. P0 지표 계산

모든 값은 `MetricResult`다. 분모가 `nMin` 미만이면 `insufficient`.

### 3.1 티켓 단위 값 (토큰, 시간)

| 지표 | 식 | 입력 | 비고 |
|---|---|---|---|
| 트리거 → 완료 (M6) | `period.endedAt − triggerAt` | `TriggerFact.at`, `PeriodFact.endedAt` | 재개 기간은 `resumeTriggerId`의 트리거 시각을 기준으로 |
| 완료당 토큰 (M10) | `Σ 티켓 대화 토큰 / 완료 티켓` | `TicketFacts.tokens` | **p50, p90**과 최댓값. 평균만 내지 않는다(50배 편차). [실측] |
| Main 몫 (M10) | `Main 대화 토큰 / 전체 토큰` | 대화 1(Main)의 `pi.usage` | 현재 64.6%. [실측] 티켓 합계와 별도로 항상 같이 보고한다 |
| 캐시 적중률 (M10) | `cacheRead / (input + cacheRead)` | 같은 문서 | 모델별 |
| 알림 (M5) | `횟수, 글자 수 / 완료 티켓` | `NotificationFact` | 귀속은 스레드 구독으로. 한 스레드에 티켓이 둘이면 **귀속 불가**로 따로 세고 임의로 나누지 않는다 |
| 컨텍스트 충분성 (M9) | `(질문 + read/find 호출) / 턴` | `ToolCallFact` | 도구 이름 목록은 설정이다 |
| 라우팅 분포 (M12) | `filtered / main-session / ticket` 비율 | `TriggerFact.disposition` | 정확도가 아니라 **분포**임을 `reason`에 적는다 |

### 3.2 값이 아직 `unavailable`인 것

M1, M3, M4(라벨 필요), M2(검증 경로 없음), M7, M8, M13, M15(계측 없음)는 P0에서 `unavailable`과 이유를 낸다. **빠진 지표도 목록에 남아야** 무엇을 못 재는지 보인다.

### 3.3 조용한 정체 (M11)의 오프라인 근사

Watchdog이 작업 공간을 못 읽으므로 **도구 호출 스트림**으로 진척을 분류한다. 내장 Executor는 코어 Harness 안의 대화로 돈다. 그 엔트리에 도구 호출과 타임스탬프가 남는다. [코드: builtin-executor.ts, 실측: 엔트리 434개]

```
progress 사건 = 다음 중 하나
  (a) write 또는 edit 호출이 성공
  (b) bash 호출이 git 변경 명령(commit, add, apply, checkout -b 등)을 포함
  (c) report 호출이고 evidenceHash가 직전 report와 다름
  (d) 질문이 열림
활동만 있는 반복 = 연속된 K개 호출이 같은 (name, argsHash)
정체 구간 = progress 사건 사이가 T보다 김, 또는 반복이 K 이상
```

- 시작값 `T = 30분`, `K = 5`. 근거 데이터가 없는 **가설**이고, 기준선을 잰 뒤 조정한다.
- **한계.** (b)는 명령 문자열 매칭이라 휴리스틱이다. `bash`로 파일을 바꾸는 모든 경우(예: `sed -i`, 리다이렉션)를 못 잡는다. 이 휴리스틱을 정확도로 포장하지 않는다. 분류기 자체의 오분류율을 표본으로 확인해야 한다. [미확인]
- **플러그인 Executor는 못 잰다.** 대화를 코어 Harness에 두지 않는 Executor는 도구 호출 스트림이 없다. 이 경우 `unavailable`이고, 선택지는 SDK에 선택적 `progress(digest)` 신호를 더하는 계약 변경이다. 이것은 별도 결정이다.
- **실시간 감지와 다르다.** 이 근사는 **사후 측정**이다. 실시간으로 멈춘 티켓을 알리는 기능(G1/G7)은 Watchdog의 일이고 이 설계 범위 밖이다.

## 4. 텔레메트리 변경 (최소)

| 변경 | 위치 | 이유 |
|---|---|---|
| `retentionMs` 7일 → 90일 | `host/src/telemetry.ts` | 월 단위 비교. 스팬과 지표가 같은 컷오프를 쓴다 [코드: chord telemetry-sqlite:229-231] |
| `pivot.recovery.outbox` 방출 줄이기 | 방출 지점(`recovery.ts:136`) | 개수의 66%가 소음. 바이트로는 4분의 1이라 급하지 않다 |
| `droppedSpans`, `droppedMeasurements`를 건강 판에 노출 | 호스트의 헬스 | 기록 실패는 영구 중단이다. 조용히 사라지는 것을 막는다 |
| 닫히지 않은 `pivot.ticket` 스팬 처리 | `core/src/telemetry.ts` `closeAll()` | 크래시한 티켓의 스팬이 `outcome` 없이 사라진다. [실측] 다만 P0는 이 스팬을 안 읽는다. P1 |

P0의 지표는 위 변경 없이도 Durable만으로 나온다. 텔레메트리는 **대기 시간의 스팬 교차검증**과 **요청별 지연**에만 쓴다. 텔레메트리를 읽는 부분은 P0에서 선택이다.

## 5. 라벨 사이드카

- 위치: `~/.pivot/bot/metrics/labels.jsonl`. 한 줄이 `{triggerId, label, labeler, at}`. 추가 전용이다.
- 같은 `triggerId`에 여러 줄이면 **마지막 줄이 이긴다.** 이력은 줄에 남는다.
- 라벨러가 둘이면 일치율이 따로 나온다(코헨 카파는 표본이 100건 이상일 때만).
- 라벨링 도구는 `pivot.sqlite`의 `trigger.text`를 읽어 한 줄씩 보여 준다. **이 도구만 본문을 읽는다.**
- 코어와 런타임은 라벨을 모른다.

## 6. 검증 계획

| 검증 | 방법 | 막는 오류 |
|---|---|---|
| 토큰 합 교차검증 | 대화별 `pi.usage` 합 == 텔레메트리 `pi.ai.tokens` 합 | 조인이 티켓을 놓치거나 중복해서 센다. 이미 한 번 일치를 확인했다(6,682,044). [실측] 테스트로 고정한다 |
| 계산기 순수성 | 고정 입력 → 고정 출력. 사실 구조에서 직접 만든 픽스처 | 계산이 DB 상태에 의존 |
| `status` 필드 | 표본이 `nMin` 미만이면 `insufficient`를 내고 `value`가 `null` | 작은 표본의 비율이 값처럼 읽힘 |
| 읽기 전용 | 추출 전후 라이브 `pivot.sqlite`의 해시 동일 | 추출기가 라이브 DB를 건드림 |
| 정체 분류기 | 스크립트 Executor로 침묵 / 제자리걸음 / 실진척 세 장면을 만들어 분류 결과 확인 | 휴리스틱이 조용히 틀림. 분류기 오분류율은 표본 확인(6.1절) |
| 결과 재현 | 같은 스냅샷에서 두 번 실행하면 같은 출력 | 비결정 요소(현재 시각 의존) |
| 의존 규칙 | `npm run check:deps` 통과 | B9 위반 |

### 6.1 분류기 확인

이 설계에서 가장 약한 곳이 (b)의 bash 명령 분류다. 실제 스냅샷의 `bash` 호출 24건 이상을 사람이 읽고 "작업 공간을 바꿨는가"를 라벨링해서 분류기와 비교한다. 오분류율을 문서에 적는다. 이 확인 없이는 M11의 값을 정확도라고 부르지 않는다.

## 7. 구현 순서 (각 단계가 검증된 뒤에 다음)

1. **사실 추출 + 토큰 교차검증.** `readFacts`와 토큰 합 테스트. 이게 안 맞으면 이후가 무의미하다.
2. **계산기 + `MetricResult`.** M6, M10, 알림 횟수, 라우팅 분포. 픽스처 테스트.
3. **CLI.** `npm run metrics`. 스냅샷 복사와 읽기 전용 검증.
4. **정체 분류기 + 6.1 확인.** M11 근사와 분류기 오분류율.
5. **라벨 사이드카와 라벨링 도구.** M1, M3, M4가 `unavailable`에서 값으로 바뀐다.
6. **텔레메트리 조치.** 보존 연장, 소음 감소, 드롭 카운터 노출.
7. **(나중) 컨텍스트 조립 기록과 결정 기록.** 컨텍스트 구조를 정한 뒤에.

1~3이 끝나면 새 계측 없이 6개 지표의 기준선이 나온다.

## 8. 결정이 필요한 것

- **플러그인 Executor의 진척.** 계약 변경(`progress(digest)`)을 할지, 내장 Executor만 재고 나머지는 `unavailable`로 둘지.
- **`nMin` 값.** 지표마다 정하는 숫자이고 지금은 근거가 없다. 기준선 뒤에 정하는 것을 제안한다.
- **`T`와 `K`.** 마찬가지다.
- **라벨러.** 누가 몇 건을 붙일지.

## 9. 한도

- 한 배포, 이틀치 데이터(티켓 5개)에서 만든 설계다. 필드가 있는 것은 확인했지만 **값의 분포**는 모른다.
- `PeriodFact.startedAt`은 입력에 시각이 없어서 근사다. [코드: ticket-types.ts] 이 근사의 오차는 재지 않았다.
- 한 스레드에 티켓이 둘 이상인 경우의 알림 귀속은 풀지 않았다. 현재 데이터에서 그런 스레드가 몇 개인지 확인하지 않았다.
- 플러그인 Executor, 외부 Executor 경로는 보지 않았다.
- dsh 쪽에는 적용하지 않았다.
- 이 문서는 코드를 쓰지 않았다. 타입은 설계를 보이기 위한 스케치이고 컴파일해 보지 않았다.
