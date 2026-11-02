# 1st 설계 스케치 (2라운드 합성안): 메시지 계약 중심 Lead–Lane

상태: **설계 스케치 (미승인).** 컴파일·실행하지 않았다. 구현 승인이 아니다. 근거: [re0 memo](../re0-memo.md), [multi-bot-structure](../multi-bot-structure.md), [Durable 구조안](../durable-structure.md), pi-durable 1.4.0 타입·README, 2라운드 후보 3개와 교차 판정. 파일: `sketch.ts`, `map1-structure.svg`, `map2-messages-states.svg`, `map3-growth.svg`. 이전 안들은 `alt/`에 있다(대화 하나 c3, round-1 reducer 중심 Lead–Lane).

## 대화에서 확정된 것 (이 설계가 따르는 제약)

- Pi 철학: 작은 core, 기능은 플러그인, 필요한 책임만 추가. chord·durable·telemetry는 필수.
- **Lead는 대화·감독·조율, 실제 작업은 Lane이 하고 필요하면 Subagent로 나눈다.** 작업 종류(draft 등)를 따로 두지 않는다.
- 작업은 한 번에 하나(키 구조는 확장 가능하게). "답 대기"와 blocked는 다른 상태. 로그·trace는 정본이 아님.
- 다중 봇(chief-of-staff + 전문 봇, 직접 대화 허용, 그룹챗 구상)은 **3rd 구상이며 지금 만들지 않는다.** 대신 Lead↔Lane 계약이 나중에 봇 간 계약으로 재사용될 수 있어야 한다. Lane은 나중에 외부 하네스일 수 있다.
- 입출력 표면, 알림 문구(템플릿/모델), Lane 도구, 맥락 전달, 침묵 기준은 **미정**이며 교체 가능하게 둔다.

## Problem

Pi 1.4.0(실험적) 위에서 동료처럼 대화하며 작업 하나를 Lane에 맡기고, 진행·질문·방향 변경·취소·재시작을 정직하게 다루는 Gateway의 1st. Durable에는 "답 대기" 상태와 역할이 없고, 외부 효과는 exactly-once가 아니며, extension은 이름만 저장된다.

## Usage (caller's view)

호스트: `createGateway({storage, models, model, telemetry, plugins:[surface, pulse, subagent, consoleOpsLog], lane?})` → `start()/receive()/stop()`, 운영자는 `inspect.job/history/ledger`. Lane 교체는 `lane: LaneFactory` 한 인자. 플러그인: `definePlugin({name, lead?, lane?, surface?, voice?, onEvent?, start?})`, `PluginApi`는 읽기와 `notice`만. 전체 시나리오(맡김 → 잡담 → 비차단 질문 → 차단 질문 → 답 → 방향 변경 → 취소 → kill -9 → 완료)는 `sketch.ts` 0.3.

## Shape

- **중심 객체는 메시지 원장(`gw.ledger`)이다.** job별 append-only 로그 `Msg`(down: handoff·revise·answer·cancel / up: ask·progress·stalled·result·failed)와 down 메시지의 수신 상태 `Receipt`(sending < received < applied, 옆 가지 refused·uncertain). id는 보내는 쪽이 도구 호출 id로 정해 재생이 no-op이다.
- **작업 상태는 저장하지 않는다.** `foldJob(log, receipts)`가 순수 함수로 계산한다. "답 대기" = 열린 비-blocking ask, "blocked" = 열린 blocking ask 또는 최근 up이 `stalled`. `blocking`은 Lane이 선언한다(아는 쪽). `cancel`은 기록되는 순간 흡수 상태다. `observe(view, Evidence)`가 실제 근거로 `cannot_verify`를 판정하며 어느 층(lane/coordination/surface)이 불명인지 밝힌다.
- **쓰기 경로는 `ledger.ts` 하나.** 한 commit = 메시지(또는 receipt) + Relay task 생성 + 알림 entry. 알림은 task가 아니라 모델 없는 entry이고 `announce(before, after)`가 fold 전후 차이로 만든다. 문구는 기본 템플릿(진척률을 지어내지 않음), `voice`로 교체. entry 순서가 곧 전달 순서라서 "끝났어요 → 결과"가 보장된다.
- **task 종류는 하나: `gateway.relay`.** down 메시지마다 같은 commit에서 만들어지며 `Lane.deliver`를 부르고 receipt를 쓴다. retry·parked·재시작은 Durable 기능을 쓴다. 전달 뒤 원장을 다시 읽어 취소됐으면 cancel을 전달한다. 진실은 원장이고 task는 실행기다.
- **경계는 `Lane`/`LanePort`.** `Lane { caps{delivery, execution}, deliver, observe, attach }`, `LanePort { post, ack }`. Durable도 Context도 Lead 쪽에 새지 않는다. DurableLane은 소유자 없는 conversation + 도구 `ask/progress/finish`. 외부 하네스 Lane은 같은 4개 호출 뒤에 올 수 있고, `caps`가 "재전송이 안전한가", "실행까지 복구되는가"를 타입으로 말한다. Durable의 조율 상태 복구와 외부 실행 복구를 섞지 않는다.
- **Subagent는 Lane의 플러그인 tool.** 하위 conversation은 호출 task가 소유(foreground)해 Lane 취소와 함께 정리되고, 하위 에이전트의 extension 집합에서 `subagent`와 lane tool을 빼서 재귀와 Lead 접촉을 구조로 막는다.
- **복구 순서:** Harness를 resume 없이 열기 → 원장 로드 → cancel 재전달(멱등) → resume → `lane.attach` → 복구 알림. 취소 작업은 새로 만들지 않는다.
- **전달:** pump가 Lead transcript를 읽어 `Surface.deliver`(`delivered | unknown`)로 보내고 성공 뒤 커서를 전진한다. at-least-once, 키는 EntryId.
- **Pi 패키지:** durable(상태·conversation·task·복구), chord(`Context`, 플러그인 컨테이너), telemetry(Harness 옵션, `Msg`에 carrier 저장). CodingTools·codemode·tool-search는 쓰지 않는다.
- **인터페이스 깊이:** 공개 면은 `createGateway`, `definePlugin`, `Lane`/`LaneFactory`, `Surface`, 계약 타입. fold 규칙, 원자성, 복구 순서, 커서는 숨는다.

## Synthesis decision

- **Base: r2c3 (메시지 계약 중심).** 교차 판정 점수 27 (r2c1 25, r2c2 25). 이유: 경계가 실제 객체라서 외부 하네스 Lane(D5)과 봇 간 통신(D4)이 어댑터 하나로 끝나고, receipt가 "받았다/적용됐다/불확실하다"를 구분해 memo가 OMO session gateway에서 가져오려던 바와 맞다. 작업 상태가 로그의 fold라서 저장된 상태와 이력이 어긋날 수 없다.
- **판정이 요구한 수정(반영):** (1) 직접 만든 순차 Courier 루프를 Durable background task로 교체해 retry·parked·재시작을 재구현하지 않는다(Pi 철학). (2) `Lane` 경계에서 `Context`를 빼고 `LaneFactory`로 옮겨 "교체는 인자 하나"를 실제로 맞춘다.
- **Graft from r2c1:** 전달 뒤 취소 재확인(cancel-vs-deliver 창 닫기), `Party` 주소 문자열, 복구 책임 문장, reduce 규칙표를 `foldJob` 표 기반 테스트 명세로 사용.
- **Graft from r2c2:** `Evidence {lane, coordination, surface}` 분리, `renderNotice`류 교체점(→ `voice`).
- **Reject:** r2c1의 `LaneKind.prepare(tx)`(Durable가 경계로 샘, `pending`이 Courier 집합과 이중 소유). r2c2의 receipt를 `Job.commands`에 두는 구조(Relay task 상태와 중복), `LanePort` 메서드 수 불일치.
- **대안 대비 비용을 숨기지 않는다:** 이 안은 세 후보 중 가장 덜 minimal하다(Msg·Receipt·Lane·Port·Relay). round-1 reducer 중심안은 1st만 보면 더 단순했다. 이 안은 경계를 "미리 실재하게" 두는 값을 지불한다. 그 값이 헛수고가 될 신호는 map3의 Scrap 기준에 적었다.

## Verification

교차 판정이 `.d.ts`/README와 대조해 확인한 것: Submission 상태 `queued|placed|done`과 정산 `done|unanswered`, `ToolControl.terminate`, `Tx.entry`는 읽기/`appendEntry`는 쓰기, `Conversation.entries`의 `minEntryId` inclusive, `ReportInfo task_parked`, `abortTask` 반환, `subscribeCommits/Close`, `configure`, `createTask` 옵션, `traceIn/withTelemetry`, `createSqliteTelemetry(db)`, `openNodeSqliteStorage(path)`. 판정이 지적한 오류(후보 안): `SubmissionRecord.answer`는 텍스트가 아니라 EntryId, `abort`는 스케줄 시작이 아니라 abort 호출을 예약. 모두 `sketch.ts` 머리말에 반영. **한계:** 컴파일·실행하지 않았고 확인은 표본이다. 교차 판정과 이 합성은 같은 모델 계열 두 곳의 의견이다.

## Tradeoffs accepted

- 개념이 많다(위 비용).
- 알림이 템플릿이라 딱딱하다. 진척률 환각을 막는 대신. 모델 문구는 `voice`로 교체(OPEN).
- `applied`는 "내용이 Lane에 전달됨"의 증언이지 "모델이 따랐다"가 아니다. Lead는 receipt만 주장한다.
- 취소와 전달이 겹치는 짧은 창은 relay의 재확인으로 닫는다. 완전한 원자성은 아니다.
- DurableLane 생성과 `received` receipt 사이 크래시는 빈 idle conversation 하나를 남긴다(무해, 수용).
- 한 Lane 실행이 `finish` 없이 끝나고 열린 blocking ask도 없으면 `failed(transport)`로 엄격 처리한다. 모델이 대충 끝내면 실패로 보인다(OPEN).
- 원장은 job마다 로그가 자란다. 종료된 job은 요약으로 줄이고 Lead section은 상한 있는 fold만 렌더한다.
- 전달은 at-least-once.

## Alternatives considered

1. **round-1: 상태 reducer 중심 + Relay 하나(c1 합성안, `alt/`).** 1st만 보면 더 단순. 외부 하네스·봇 간 통신이 필요해지는 시점에 경계를 따로 뽑아야 해서 reducer와 경계가 둘이 된다. 이 안과 복잡도는 비슷하다는 후보 자체의 평가가 있었으나 검증한 것은 아니다.
2. **대화 하나 + 모델 호출 task (c3, `alt/`).** 가장 작지만 Lead/Lane 구조를 만들 수 없어 대화의 결정과 충돌.
3. **Lead와 Lane을 Durable conversation으로 직접 교차 submit, 원장 없음.** 상태가 transcript 추론이 되어 blocked/waiting의 단일 소유자가 없고 취소가 경쟁한다.
4. **OMO식 inbox/outbox 이중 테이블 이벤트 소싱.** Durable의 commit 로그·requestId와 기능이 겹쳐 저장소가 둘이 된다. 이 안은 그 구분(receipt 상태)만 가져왔다.
5. **Courier를 프로세스 내 루프로 유지(r2c3 원안).** retry/backoff 재구현 비용이 Pi 철학과 어긋난다고 판정이 기각. 단 task는 재설치 대상이라는 위험을 새로 진다.

## Open questions and risks

1. **2nd의 검증 흐름을 1st에 넣을까?** 넣지 않은 채 두었다. 자리는 있다(map3): `foldJob` phase 하나, down 메시지 둘, Lead tool 하나.
2. **Lane의 도구:** 1st Lane은 무엇으로 일하는가(파일 쓰기 필요 여부)? core는 도구 없음, 플러그인으로 더함.
3. **알림 문구:** 템플릿(현재) vs 모델 문구(Notice task가 돌아옴).
4. **Lane 맥락:** 최근 대화 원문 발췌(현재) vs Main fork.
5. **엄격 finish 규칙:** 정직한 실패 vs 마지막 assistant 텍스트를 결과로 인정. 외부 Lane에는 "blocking ask로 끝남"을 구분할 신호가 없다.
6. UNVERIFIED Durable(가장 하중이 큼): 최종 assistant 텍스트 판별식(pump), tool commit 안에서 소유자 없는 conversation + 원장 + relay task를 한 commit에 만드는 것, `Submission placed` 시점, Chord registry host 읽기(`definePlugin`), `Models` import 경로.
7. 침묵 기준·점검 주기 기본값(20분 가정)은 사용자가 정할 미정 항목.
8. 원장 증가와 Lead 매 턴 렌더 비용(토큰). 요약·상한 정책 필요.
9. Durable 스키마 v2 마이그레이션 롤백 불가: 업그레이드 전 백업.

## Next implementation step

(승인 후) `message.ts`의 `foldJob`/`announce`를 표 기반 테스트로 먼저 쓴다(취소 후 늦은 result, blocking vs 비-blocking ask, 중복 id, 답이 재개, receipt 단조성). 그다음 위 6번 UNVERIFIED Durable 가정을 faux provider로 spike하고 SIGKILL 재시작 시험을 한다.
