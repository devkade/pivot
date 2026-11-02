# 1st 설계 스케치: Lead–Lane 구조 (합성안)

상태: **설계 스케치 (미승인).** 컴파일·실행하지 않았다. 구현 승인이 아니다. 근거는 [re0 memo](../re0-memo.md), [Durable 구조안](../durable-structure.md), pi-durable 1.4.0 타입·README, 세 후보(c1·c2·c3)와 교차 판정이다. 작업 파일은 `sketch.ts`, 그림은 `map1-lead-lane.svg`, `map2-states.svg`. 이전 합성안(대화 하나, c3 기반)은 `alt/`에 보관했다.

## 사용자 결정으로 바뀐 것

첫 합성안은 작업을 모델 호출 task로 두는 최소안(c3)이었다. 사용자는 **"lead가 대화·supervisor·orchestration을 하고, 실질적인 작업은 lane 혹은 subagent가 한다"**고 답했다. 따라서 작업은 Lead(Main)가 하지 않고 자기 conversation을 가진 **Lane**이 하며, 필요하면 Lane이 subagent로 나눈다. 이것은 memo의 2nd 역할 구조(Lead → lane supervisor → 선택적 subagent)를 1st 구조에 앞당겨 쓰는 것이다. 검증기준·결과 검증·반복 실패 정책 같은 2nd의 협업 프로토콜까지 1st에 끌어들이는지는 사용자에게 확인하지 않았다. 이 문서는 포함하지 않았다.

## Problem

Pi 1.4.0(실험적) 위에서, 대화하면서 작업 하나를 맡기고 진행·질문·취소·재시작을 동료처럼 처리하는 Gateway의 1st. Durable에는 "답 대기" 상태와 역할이 없고 외부 효과는 exactly-once가 아니며 extension은 이름만 저장된다. 입출력 표면과 보고 간격은 미정이다.

## Usage (caller's view)

호스트: `createGateway({storage, models, model, telemetry, policy, plugins:[surface, pulse, consoleOpsLog, …]})` → `start()/receive()/stop()`, 운영자는 `inspect.{works,history,transcript}`. 플러그인 작성자: `definePlugin({name, extensions?, surface?, onEvent?, start?})` 한 번. 시나리오(맡김 → 잡담 → 질문 → 답 → 방향 변경 → 취소 → 재시작 → 완료)는 `sketch.ts` 0.3.

## Shape

- **Lead = Main conversation.** 대화·맥락·감독·조율만 한다. tool은 `hand_off / revise_work / answer_question / cancel_work`. Lane의 작업을 대신하지 않는다.
- **Lane = 작업별 conversation(소유자 없음).** 실제 작업을 한다. core tool은 `ask / report_progress`뿐이고, 일하는 도구(`subagent`, 이후 파일 도구)는 플러그인이 `for:["lane"]`로 더한다. Subagent는 Lane이 소유하는 foreground 자식이며 재귀 위임을 막는다.
- **상태 정본은 문서 하나(`gateway.works`)**, 쓰는 길은 `applyWork`(순수 reducer + 한 commit) 하나다. 저장되는 생애주기는 active / done / failed / cancelled. `blocked`는 열린 blocking 질문(또는 task parked)에서, `awaiting_answer`는 열린 비-blocking 질문에서, `cannot_verify`는 실제 근거(`observe`)에서 **읽을 때 계산**한다. `cancelled`는 흡수 상태다.
- **task 종류는 Relay 하나.** Lead의 메시지를 Lane에 전달하고 run 결과를 기록에 반영한다. Lane conversation 생성, Relay 생성, 상태 전이, 알림 entry가 한 commit이다.
- **알림은 task가 아니라 entry.** 모델 없는 `gateway.notice` / `gateway.result` entry를 같은 commit에 쓰고, 문구는 순수 `renderNotice`(기본은 템플릿)가 만든다. entry 순서가 곧 전달 순서라서 "완료를 먼저 짧게, 그다음 결과"가 순서 속성이 된다.
- **전달은 커서 pump.** Main transcript를 읽어 `Surface.deliver`로 보내고 성공 뒤 커서(`gateway.outbox`)를 전진한다. at-least-once이며 키는 EntryId, 모호하면 `"unknown"`.
- **복구는 `reconcile(boot|reconnect)` 한 함수.** 취소 작업의 Relay·Lane은 다시 abort하고 새로 만들지 않는다. 침묵 점검(`pulse`)은 주기가 미정이라 플러그인이며 읽기 + `check`만 가능하다.
- **Pi 패키지:** durable(상태·task·conversation·복구), chord(`Context`, facet/registry 플러그인 컨테이너), telemetry(Harness 옵션, span). CodingTools·codemode·tool-search·핫 리로드는 쓰지 않는다.
- **인터페이스 깊이:** 공개 면은 `createGateway`, `definePlugin`, `Surface`, 타입. reducer·원자성·복구 순서·커서·verdict 도출은 숨겨진다.

## Synthesis decision

- **Base: c1.** Lane을 별도 conversation으로 두는 유일하게 완결된 설계이고, 사용자 결정(Lead / Lane / Subagent)과 맞는다. 교차 판정도 c1을 추천했다.
- **Graft from c3:** 모델 없는 알림 entry + 결정적 템플릿(→ Notice task 제거), `reconcile(reason)` 단일 함수, `Surface.deliver`의 `"delivered" | "unknown"`, 다음 단계가 reducer 표 기반 테스트.
- **Graft from c2:** Durable submit 정산값 `"done" | "unanswered"`(c1의 `"answered"` 오류 수정), 전이마다 `Cause {messageId, submissionId, taskId}` 저장으로 trace 저장소 없이 흐름 연결.
- **Reject:** c2의 task 소유 Work conversation + watchdog 겸임(쓰기 경로 둘, 미검증 가정 다수). c1의 Notice task(outbox 중복). c3의 모델 호출 task(사용자 결정과 충돌).
- **c3는 더 이상 base가 아니다.** 사용자 결정 이전에는 최소성 때문에 c3를 골랐다. 결정으로 전제("작업에 에이전트 루프가 필요 없다")가 사라졌다.
- **새 arena 라운드는 돌리지 않았다.** 결정은 기존 후보 중 어느 형태가 이기는지만 바꿨고 c1·c2가 이미 이 형태였다. 엄격하게는 결정 이후의 합성안을 독립 러너에게 다시 검토시키지 않았다는 한계가 있다.

## Verification

교차 판정이 `.d.ts`/README와 대조한 오류 중 c1에 해당하는 것을 반영했다: 정산값 `"done"|"unanswered"`, `interface`→`type`(JsonObject 문서), commit 밖 transcript 읽기는 `Conversation.entries` + Page 커서(`minEntryId` inclusive), commit 콜백 안에서 runtime 읽기 금지, `createSqliteTelemetry`는 DB 핸들, Extension/Tool은 객체. **한계:** 수정 후에도 컴파일하지 않았고 교차 판정의 API 확인도 표본이다.

## Tradeoffs accepted

- 알림이 템플릿 문구라 딱딱하다. 대신 진척률을 꾸며 쓰지 않는다. (모델 문구는 Notice task를 되살려야 한다.)
- 취소 정확성이 "흡수 reducer + Relay의 상태 재확인 + reconcile의 재abort"에 달려 있다. Durable 소유권 전파는 쓰지 않는다(Lane이 소유자 없음). 취소와 submit이 겹치는 짧은 창이 있고 Relay가 submit 뒤 다시 확인해 닫는다.
- Relay가 메시지마다 task를 만든다. 대신 재시작 중복 방지가 requestId 하나로 끝난다.
- 전달은 at-least-once다.
- 침묵 점검이 프로세스 내 타이머(pulse)라 프로세스가 죽으면 부팅 reconcile이 알린다.
- Lane의 질문 id가 tool 호출 id에서 정해져 재생에 안전하지만, 답을 어느 질문에 붙일지는 `resolveQuestion` 한 함수에 미뤘다(구현 시 검토 항목).

## Alternatives considered

1. **대화 하나 + 작업 task (c3).** 가장 작지만 Lane/Subagent 구조를 만들 수 없어 사용자 결정과 충돌. 단, 작업이 단순하면 이 길이 더 간단하다는 점은 변하지 않는다.
2. **Main + anchor 소유 Work + Reporter/Watchdog/Outbox + `work.state` (durable-structure).** task 종류 다섯과 상태 분산. 탈락.
3. **c2 (task 소유 Lane + watchdog 겸임).** 쓰기 경로 둘. 일부(`Cause` 연결)만 채택.
4. **외부 하네스(Pi·Claude Code·Codex)를 Lane으로.** memo의 검토 방향이지만 지금은 어댑터와 복구 계약이 전혀 없다. Lane을 Durable conversation으로 두면 나중에 같은 `Relay` 경계에서 교체할 여지가 있다. 미결.

## Open questions and risks

1. **1st 범위:** Lead–Lane–Subagent 구조가 1st에 들어오면, memo에서 2nd로 둔 "검증기준 → 결과 검증 → 보완 요청" 흐름도 1st에 포함하는가? 포함하지 않은 채 두었다.
2. **Lane의 도구:** 1st의 Lane은 어떤 도구로 일하는가? 파일 쓰기가 필요한가? (core는 도구 없음, 플러그인으로 더함. 외부 행동 확대 금지 원칙과 충돌하지 않는 범위를 정해야 한다.)
3. 알림 문구: 템플릿(현재) vs 모델 문구(동료다움, 비용·Notice task 복귀).
4. Lane에 넘기는 맥락: 최근 대화 원문 발췌(결정적, 현재 안) vs Main을 특정 entry에서 fork.
5. UNVERIFIED Durable: Chord registry를 host 레벨에서 읽는 방법(`local(...)` 계약), 최종 assistant 응답 entry 판별, tool commit 안에서 소유자 없는 conversation과 background task를 만드는 것, 모델 없는 entry를 채팅 run 중 append해도 턴 순서가 안 깨지는지, `inspect()`의 liveness 필드.
6. 침묵 기준과 점검 주기 기본값은 사용자가 정해야 한다 (미정 항목).
7. Durable 업그레이드의 스키마 v2 마이그레이션은 롤백이 안 된다. 백업 필수.

## Next implementation step

(승인 후) `work.ts`의 `applyWork` / `phaseOf` / `observe`를 표 기반 테스트(취소 후 늦은 이벤트, 반복 이벤트, 취소 vs 완료, 답이 재개)로 먼저 쓴 다음, 위 UNVERIFIED Durable 가정을 faux provider로 spike하고 SIGKILL 재시작 시험을 한다.
