# 1st 설계 스케치: 합성 결과와 근거

상태: **설계 스케치 (미승인).** `sketch.ts`는 타입·시그니처·의사코드이며 컴파일하거나 실행하지 않았다. 구현 승인이 아니다. 체크포인트에서 사용자 확인을 받는다. 입력 근거는 [re0 memo](../re0-memo.md) 1st, [Durable 구조안](../durable-structure.md), pi-durable 1.4.0 타입·README다.

## Problem

Pi 1.4.0(실험적 API) 위에서 동료처럼 대화하며 작업 하나를 맡기는 Gateway의 1st를 만든다. 제약: Durable에는 "사용자 답 대기" 상태와 역할이 없고, 외부 효과는 exactly-once가 아니며, extension은 이름만 저장된다. 입출력 표면과 보고 간격은 미정이다. chord·durable·telemetry와 플러그인 구조는 필수다.

## Usage (caller's view)

호스트는 `createGateway({storage, models, model, telemetry, surface, plugins, policy})` 후 `start()/stop()/inspect()`만 쓴다. 플러그인 작성자는 `pluginFacet({name, workKinds?, extension?, renderNotice?, surface?})` 하나로 기능을 더한다. 시나리오 전체(맡김 → 잡담 → 질문 → blocked → 답 → 방향 변경 → kill -9 → 재시작 → 취소/완료)는 `sketch.ts` 0.3에 호출 순서로 적었다.

## Shape

- **대화 하나, 작업 task 하나.** 작업은 Durable background task(`gw.work`)이고 별도 conversation이 아니다. 모델 호출은 `WorkKind.step` 포트를 통해 한다. 1st의 draft는 대화 맥락으로 쓰는 글이라 도구나 에이전트 루프가 필요 없다는 가정에 서 있다.
- **업무 상태는 문서 하나(`gw.work`)** 이고, 쓰는 길은 순수 `reduce`를 감싼 `commitEvent` 하나다. 상태 전이·이력 entry·알림·task 생성이 한 commit에 들어간다. `cancelled`는 흡수 상태다.
- **"답 대기"와 blocked 분리.** 생애주기 `WorkStatus`에는 답 대기가 없다. 답 대기는 `questions`의 열린 항목이고, `blocked`는 blocking 질문이 열려 task가 끝난 상태다. 사용자에게 보이는 `Verdict`(running / blocked / cannot_verify 등)는 `verdictOf`로 읽을 때 계산하며 저장하지 않는다.
- **전달은 transcript + 커서.** 알림·결과는 모델이 보지 않는 entry로 같은 commit에 쓰고, `gw.delivery` 커서를 따라 `Surface.send`로 보낸다. "완료를 먼저 짧게 알리고 결과 전달"은 entry 순서가 보장한다. at-least-once이며 키는 EntryId다.
- **복구와 점검은 `reconcile(reason)` 한 함수.** 부팅, 주기 점검, 재연결이 같은 코드다. 취소된 작업은 절대 spawn하지 않는다.
- **관측은 정본이 아니다.** telemetry와 `onReport`는 읽어서 판단하는 데 쓰지 않는다. 연결은 Corr ID(+ Durable의 trace carrier)로 한다.
- **Pi 패키지 사용:** durable(상태·task·conversation·복구), chord(`Context`, facet/registry 기반 플러그인 적재), telemetry(Harness 옵션과 `gw.*` span). CodingTools·codemode·tool-search·핫 리로드는 1st에서 의도적으로 쓰지 않는다 (bash/write가 없어 "외부 행동으로 확대하지 않음"이 구조적으로 성립).
- **인터페이스 깊이:** 공개 면은 `createGateway`(3 메서드), `pluginFacet`, `Surface`, `WorkKind`. reducer, 원자성, 복구 순서, 커서, verdict 도출은 숨겨진다.

## Synthesis decision

세 후보 모두 "순수 reducer + 단일 상태 문서 + 커서 전달 + 좁은 Surface 이음새"로 수렴했다. 구조가 갈린 곳은 Work를 별도 conversation으로 두는가 하나다.

- **Base: c3 (대화 하나).** 근거: ① memo의 최소성 원칙("미래 구상을 이유로 1st에 미리 만들지 않는다")에 가장 가깝다. ② Work conversation 계열(c1·c2)이 필요로 하는 Relay/Notice/anchor/watchdog task가 없어 task 종류가 하나다. ③ 2nd에서 에이전트 루프가 필요하면 `WorkKind`를 conversation 기반으로 구현해 core 변경 없이 끼울 수 있다고 주장한다 (이 주장은 미검증).
- **교차 판정(GPT 계열)은 c1을 base로 추천했다.** 이유는 c1의 Work conversation이 2nd lane으로 가장 자연스럽게 자란다는 것이다. 점수는 세 후보가 비슷했고(약 23점) 차이는 최소성과 성장 가능성 중 무엇을 우선하느냐였다. 저는 memo의 최소성 원칙을 우선해 c3를 골랐다. **이 선택은 사용자 결정 대상이다.**
- **Graft:** c2의 `FlowRef`(submissionId·trace를 전이에 저장해 trace store 없이 7d 연결) → `Corr`에 반영. c2의 `submit` 정산값 `"done" | "unanswered"` 정확성 → 주석에 반영. c1의 "의도적으로 쓰지 않는 것" 목록과 "SIGKILL spike 먼저" 순서 → Next step에 반영. c1의 `blocked` 파생 아이디어는 채택하지 않았다: "running이면 live task 하나, blocked·cancelled면 task 없음"이라는 불변식에 저장된 상태가 필요하다.
- **Reject:** c2의 `gateway.work`를 watchdog 겸 소유자로 쓰는 구조(task 종류·쓰기 경로가 둘, `apply`/`applyInTx`)와 `Policy.render`/`renderNotice` 이중 경로. c1의 Relay/Notice(outbox 중복).

## Verification

교차 판정이 세 후보를 1.4.0 `.d.ts`/README와 대조해 찾은 오류 중 c3에 해당하는 것을 `sketch.ts`에 반영했다: `Tx.entry`는 읽기이므로 쓰기는 `tx.appendEntry`, `Models`는 루트에서 export되지 않음(경로 미확인), commit 밖에서는 `Conversation.entries`와 Page 커서(`minEntryId`는 inclusive), `interface` 대신 `type`(JsonObject), chord `traceIn/withTelemetry`는 `chord/context`에서 import, commit 콜백 안에서 runtime 읽기 금지.

**한계:** 수정 후에도 컴파일하지 않았다. 판정 에이전트가 정확하다고 확인한 API(`defineDoc`+`checkpointWhen`, `Harness.open/resume/inspect/abortTask/retryTask`, `submit` `whenBusy`, `sleepUntil`, `restartLimit`, `onReport` 분류, `defineRegistry`, `FacetApi.signal` 등)는 일부 표본이며 전수 검증이 아니다.

## Tradeoffs accepted

- 작업이 Pi의 에이전트 루프·도구를 쓰지 못한다 (1st에서는 대화 맥락으로 쓰는 글이면 충분하다는 가정). 대신 conversation 하나, task 종류 하나.
- 진척 알림은 템플릿 문구다. 모델이 꾸며 쓴 진척률을 막는 대신 표현이 딱딱하다. 질문하면 채팅 모델이 사실 기반으로 풀어 말한다.
- 주기 점검은 프로세스 내 타이머다. 프로세스가 죽으면 다음 부팅의 reconcile이 알린다. 별도 감시 프로세스는 범위 밖이다.
- `blocked`는 task를 끝내고 답이 새 task segment를 spawn한다. 대신 "running = live task 정확히 하나".
- 상태 쓰기가 채팅 모델의 tool 호출(`work.cancel` 등)에 의존한다. 모델이 호출하지 않으면 상태가 안 바뀌며, section이 열린 상태를 매 턴 보여 준다.
- reducer와 ledger 간접층은 "문서 하나 갱신"치고 무겁지만 취소 흡수와 재생 안전을 만든다.
- 전달은 at-least-once다.

## Alternatives considered

1. **Main + anchor 소유 Work conversation + Reporter/Watchdog/Outbox + `work.state` (durable-structure 제안).** 탈락: task 종류 다섯과 상태 분산(문서 vs task graph). 단 2nd에서 작업이 에이전트 루프를 요구하면 맞는 모양일 수 있고, c3의 `WorkKind`가 그 자리다.
2. **c1 (Work conversation + Relay/Notice task 둘).** 성장에는 가장 유리하나 task 종류 둘과 outbox 중복이 1st에는 과하다고 판단.
3. **c2 (task 소유 Work conversation + watchdog 겸임).** 쓰기 경로 이중화와 Durable 미검증 가정이 가장 많다.
4. **채팅 하나가 긴 tool 호출로 작업 수행.** 요구 2(대화 병행)를 정면으로 위반해 탈락.
5. **이벤트 소싱 로그를 정본으로.** 읽기마다 인덱스가 필요해 탈락.

## Open questions and risks

1. **Work를 별도 conversation으로 둘 것인가?** 이 설계의 핵심 결정이며 위 base 선택이 갈리는 지점이다. 사용자의 실제 "초안 작성"이 도구나 파일을 요구한다면 c3의 전제가 깨진다.
2. 수정 후에도 UNVERIFIED: model 없는 entry를 채팅 run 중에 `appendEntry`해도 턴 순서가 안 깨지는가, "최종 assistant 응답" entry를 가려내는 방법, `inspect()`로 얻는 liveness 필드, 부팅 시 commit 안의 `createTask`가 `resume()` 전에 스케줄되는가, Chord registry를 host 레벨에서 읽는 방법(안 되면 로더 클로저의 배열로 대체하되 chord는 `Context`에만 쓰게 되는 것이 "chord 필수"를 충족하는가).
3. 완료 알림은 템플릿 문구(결정적)인가 모델이 쓰는 문구(동료 같음)인가.
4. 알림 후 실제 표면이 key로 dedupe하지 못하면 완료 메시지가 한 번 중복될 수 있다. 허용 가능한가.
5. 침묵 기준(`silenceMs`)과 점검 주기 기본값은 사용자가 정해야 한다 (미정 항목).
6. Durable 업그레이드 시 스키마 v2 마이그레이션은 롤백이 안 된다. 업그레이드 전 storage 백업.

## Next implementation step

(구현 승인 후) `work.ts`의 `reduce`/`verdictOf`를 표 기반 테스트(취소 후 늦은 이벤트, 반복 이벤트, 취소 vs 완료, 답이 재개)로 먼저 쓴다. 그 다음 Durable 가정 3개(background task의 tool commit 내 생성, 부팅 시 abort-before-run, entry 순서)를 faux provider로 spike하고 SIGKILL 재시작 시험을 한다.
