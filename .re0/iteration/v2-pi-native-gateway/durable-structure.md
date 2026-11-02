# Durable 기반 Gateway 구조안: 후보 카탈로그·역할 매핑·경계

상태: **설계 제안.** 구현·아키텍처 승인이 아니다. 근거와 실행 확인은 [pi-durable 1.4.0 분석](../../research/pi-durable-1.4.0.md)을 따른다.

이 문서는 두 부분이다.

- **1부: 구조 후보 카탈로그.** lead·lane 같은 역할 개념 없이 Durable 기본 기능(대화, task, 소유, inbox, 문서, hook)만으로 만들 수 있는 구조들이다. Durable 자체에는 역할 개념이 없다.
- **2부: 메모 기반 역할 매핑.** [re0 memo](re0-memo.md) 2nd 합의(lead → lane supervisor → 선택적 subagent)를 1부의 패턴 위에 얹은 하나의 선택이다. 출처를 구분한다:
  - Durable 자체: 소유 트리, background 경계, reporter·anchor 패턴 (예제 22·23으로 확인)
  - 메모 합의: lead의 기준·위임·최종 검증 책임, lane 독립성, lane supervisor의 일 전체 책임
  - 이 문서의 제안 (근거 없음): lane이 사용자와 직접 대화하지 않음, 문서 이름(`gateway.lanes`·`lane.brief`·`lane.state`), `ask` tool, 기준 버전 기록 방식, watchdog·outbox task

공식 예제 34–37(`whenIdle`, `StoreStorage`, `registryReader`, turn limit)은 main 브랜치에만 있고 1.4.0에 해당 API가 없어 근거에서 제외했다.

# 1부: 구조 후보 카탈로그

## 설계 축

| 축 | 선택지 |
| --- | --- |
| 일을 담는 단위 | 같은 대화의 turn / tool 호출 / 코드로 짠 task / 별도 대화 |
| 수명 | foreground(부모가 기다리고 같이 취소) / background(경계 밖) / 소유자 없음 |
| 맥락 | 같은 transcript / 빈 대화 + 전달문 / fork(특정 entry까지 복사) / reset + handoff |
| 통신 | inbox(steer, followUp, write) / 문서 / tool 결과 / task 결과(outcomes) |
| 조율 주체 | 모델(tool 호출) / 코드(task phase) / 모델이 짠 스크립트(codemode) / host |

## A. 대화 하나

- **A1. 하나의 대화 안에서 모두 처리.** 맥락·기록이 하나다. 실행 중 새 입력은 대기열에 쌓이므로 일하는 동안 다른 대화에 답하지 못한다(표시용 write는 즉시 기록). `onYield`로 "기준 미달이면 계속" 루프를 만들 수 있다.
- **A2. 모드 전환 (예제 26).** `configure()`로 tool·extension을 바꿔 역할을 같은 대화의 모드로 나눈다. 맥락이 끊기지 않지만 동시 작업은 불가.
- **A3. reset + handoff.** 시간 순서로 맥락을 끊어 쓴다. 이전 기록은 저장소에 남는다. compaction은 이것의 자동 버전.
- **A4. 대화 + 모델 없는 task.** 알림·주기 점검·전송·감시를 durable 상태 기계로 돌린다(1.4.0 sleep으로 재시작 안전). 대화는 계속 응답한다.

## B. 대화 여러 개

- **B1. tool 호출 동안만 사는 하위 대화 (예제 22).** 맥락 격리, 다른 모델·제한된 tool. 부모와 같이 취소되고, 부모 실행이 기다리므로 대화가 막힌다.
- **B2. 경계 밖에서 오래 사는 대화 (예제 23·03).** background anchor가 소유하고 reporter가 결과를 followUp으로 돌려준다. 맡긴 동안 원래 대화가 계속 응답한다.
- **B3. fork.** 특정 entry까지의 맥락을 그대로 가진 독립 대화. 대안 비교에 맞다. 문서는 정의별 `fork` 정책(`initial`·`current`·`asOf`)을 따르고 provider session id는 새로 받는다. 잡담까지 따라오며, 결과를 되돌리는 경로는 직접 만든다.
- **B4. 소유자 없는 형제 대화 + host 라우팅.** 스레드·채널마다 대화 하나. 대화 간 연락은 tool·task가 상대 inbox에 submit한다. 전체 맥락 공유는 host나 공유 문서가 맡는다.
- **B5. 검토자 대화 (예제 27).** 다른 모델, 읽기 전용, 별도 checkout. 제출 → 검토 → 수정 루프는 host 코드나 tool이 돌린다.

## C. 코드·스크립트 조율

- **C1. task 워크플로 (예제 24).** `plan → 하위 task ×N → waiting(allSettled|failFast) → decide → report`. 위임·합류를 코드가 정하고 모델은 단계 일만 한다. 단계별 checkpoint, 실패 시 나머지 취소, 하위부터 정리.
- **C2. codemode.** 모델이 스크립트로 tool을 병렬 호출하고 결과는 journal로 재시작에 이어진다. 중간 결과가 모델 맥락에 쌓이지 않는다. QuickJS sandbox 필요, 지난번과 다른 경로면 오류.
- **C3. hook 정책.** `onYield`로 기준 미달 시 계속, `beforeTool`로 차단·인자 수정. 에이전트를 더 두지 않는 가장 가벼운 검증·가드.

## D. 배치

| 배치 | 특징 |
| --- | --- |
| D1. Harness 하나 | 모든 대화를 commit으로 묶을 수 있음 |
| D2. 사용자·워크스페이스마다 Harness | 장애 격리, 대화 간 연락은 host |
| D3. 세션마다 Durable Object | `onWake` + alarm, 쉬는 동안 자원 없음 |
| (공통) 대화마다 `env` | 실행 격리는 구조와 별개로 선택 (예제 28) |

## E. 개성 있는 bot 구조 (OpenMausBot 참고)

[OpenMausBot 조사](../../research/agent-systems/openmausbot/report.md)와 로컬 checkout `7e28ea4`의 `shared/wire.ts`를 근거로 했다. OpenMausBot의 bot은 정체성(name·title·description·avatar), `soul`(상시 지침, SOUL.md 미러와 `soulHash`), 실행 설정(model·computer/cwd·approvalMode·alwaysAllow), 스레드 여러 개(`tasks`), 작업공간 `MEMORY.md`로 이뤄진다. 방(`GroupRecord`: memberIds·defaultResponder·bulletin)과 Chief of Staff의 `coordinate_bots` 위임이 있다. bots.json·messages.db·runtime.db를 한 트랜잭션으로 묶는 경로는 확인되지 않았다.

### 개성의 저장과 주입

```text
session 문서 family  app.bot[botId]   { name, soul, model, tools, cwd, memory[] }   ← 원본
대화 문서            app.binding      { botId, roomId? }                            ← 대화의 주인
extension "persona"
  section("soul"):  binding = read(app.binding, conversationId)
                    bot     = read(app.bot, binding.botId)
                    return bot.soul + 기억 요약
```

- section의 `PromptInput`은 `conversationId`와 committed 문서 `read`를 받는다(1.4.0 `.d.ts` 확인). session 범위 doc family가 있다.
- 개성은 transcript가 아니라 section에서 오므로 compaction·reset에도 남는다. soul 수정은 그 bot의 모든 대화에 다음 요청부터 반영되고, 보낸 문구는 시스템 entry로 transcript에 남아 "어떤 개성으로 답했나"를 추적할 수 있다.
- 모델·tool·작업 폴더는 대화별 `pi.agent`에 있으므로, bot 설정 변경 시 그 bot의 대화 전부를 한 commit에서 `configure`한다. 승인 정책은 `beforeTool` hook이 bot 문서를 읽어 판단하고, 작업 폴더는 `env`가 bot 문서로 정한다.

### 변형

- **E1. bot마다 대화 하나.** 동료 한 명 = 대화 하나.
- **E2. bot마다 스레드 여러 개.** 개성·기억은 공유하고 맥락은 스레드마다 분리. 스레드를 잇는 것은 bot 문서의 memory뿐이다.
- **E3. 방.** 대화 하나에는 agent가 하나뿐이므로 방을 대화 하나로 만들면 개성이 섞인다. room log 대화(표시용 write, author 포함)를 정본으로 두고, bot마다 `A@room` 대화가 방 메시지를 `entry{kind:"room.message", author}` 입력으로 받는다. 라우터가 답할 bot을 정하고 그 답을 room log에 `write(author)`로 남긴다. bulletin은 room 문서로 두고 방 대화에서만 렌더한다. 한 대화에서 `configure()`로 bot을 바꿔 답하게 하는 방식은 남의 답을 자기 assistant 기록으로 보게 되어 권하지 않는다.
- **E4. bot 간 위임.** Chief의 `coordinate` tool → background reporter → 대상 bot의 스레드 → followUp. 예제 23과 같은 장치지만 대상이 개성·기억을 가진 기존 bot이다. 같은 대상·brief면 기존 위임 반환(`requestId = hash(target, brief, mode)`), 조상 역위임 금지(reporter 체인 문서), 완료 대상 재위임 거부(위임 기록 문서)를 옮길 수 있다. 결과 수락 게이트가 없다는 점은 OpenMausBot과 같다(C3·B5로 보완).

### 개성 유지

| 상황 | 결과 | 이유 |
| --- | --- | --- |
| compaction, reset | 유지 | section에서 옴 |
| 재시작 | 유지 | bot 문서·binding이 storage에 있음 (extension 재설치 필요) |
| 모델 변경 | 유지 (말투 차이는 남음) | soul은 모델과 무관 |
| soul 수정 | 모든 스레드에 다음 요청부터 반영 | 과거 문구는 시스템 entry로 남음 |
| fork | binding의 fork 정책에 따름 | `current`면 같은 bot으로 이어짐 |
| 방 | 유지 (E3일 때) | bot마다 자기 관점 대화 |
| 스레드 간 기억 | memory 정책이 정함 | 자동 공유 없음 |

### 주의

- 모든 bot·방·위임이 storage 하나에 있어 "bot 설정 + 대화 + 위임"을 한 commit으로 묶을 수 있다.
- 방의 발언 순서·동시 응답 방지는 라우터 책임이다(OpenMausBot `RoomMemberLock`에 해당).
- 방 메시지를 모든 bot에 입력하면 모델 호출이 N배다. 답할 bot만 깨우고 나머지는 write로 기록한다.
- bot 하나의 여러 스레드는 기본적으로 동시에 실행된다. "한 번에 일 하나"는 라우터 정책이다.

### 정할 것

1. 기본 단위: E1 또는 E2
2. 방(E3) 필요 여부와 응답자 규칙
3. 위임(E4) 대상: 기존 스레드 또는 새 스레드
4. memory 기록 시점·내용·주체

## 1부 비교

| 구조 | 일하는 동안 대화 계속 | 맥락 전달 | 재시작 | 취소 범위 | 복잡도 |
| --- | --- | --- | --- | --- | --- |
| A1 대화 하나 | ✕ | 공유 | ○ | 전체 | 최저 |
| A2 모드 전환 | ✕ | 공유 | ○ | 전체 | 낮음 |
| A4 + 코드 task | ○ (모델 없는 일만) | — | ○ sleep | task 단위 | 낮음 |
| B1 foreground 하위 대화 | ✕ | 전달문 | ○ (replay-safe일 때) | 부모와 같이 | 낮음 |
| B2 background 대화 | ○ | 전달문 | ○ | 대화 단위 | 중간 |
| B3 fork | ○ (background일 때) | 전체 | ○ | 대화 단위 | 중간 |
| B4 형제 대화 | ○ | host | ○ | 대화 단위 | 중간 |
| C1 task 워크플로 | ○ (background일 때) | 코드가 정함 | ○ 단계별 | 하위부터 | 높음 |
| C2 codemode | ✕ (그 호출 동안) | 스크립트 | ○ journal | 호출 단위 | 중간 |
| C3 hook | — | — | — | — | 최저 |
| E2 bot 스레드 | ○ (스레드 간) | memory 문서 | ○ | 대화 단위 | 중간 |
| E3 방 | ○ | room log + 입력 | ○ | 대화 단위 | 높음 |

정리:

- 1st(대화하면서 작업 하나)의 최소 조건은 **일을 background 경계 밖에 두는 것** 하나다. B2, background B3, background C1이 후보이며 차이는 맥락 전달 방식(전달문 / fork / 코드)이다. 메모의 미정 항목 "맥락 전달 범위"가 사실상 구조 선택이다.
- 검증은 별도 대화(B5), hook(C3), 워크플로 단계(C1 decide) 중 무엇으로도 만들 수 있다. "lead가 검증한다"는 그중 하나의 선택이다.
- 조합 예: A1 + background B3 + C3 + A4는 역할 개념 없이 1st 시나리오를 덮는다.

# 2부: 메모 기반 역할 매핑 (lead → lane → subagent)

아래는 1부의 B2(lane)와 B1(subagent)을 한 단씩 쌓아 메모의 2nd 합의를 표현한 하나의 안이다. 역할 세부 중 메모에 없는 것은 위 출처 구분의 "이 문서의 제안"이다.

## 1. 층

```text
메신저 / CLI                                  ← 외부 (Durable 밖)
  │ message id, 원문
┌─▼──────────── Gateway 프로세스 (storage 1개 단독 소유) ──────────────┐
│ Transport 어댑터   입력 → root.submit(requestId = message id)        │
│                    출력 ← outbox task (재전송 안전, exactly-once 아님) │
│ Host 루프          Harness.open → resume, closed 시 reopen,          │
│                    onReport → 운영 로그, telemetry 어댑터             │
│ Extensions         lead-tools · lane-tools · watchdog · outbox       │
│ ───────────────────────── pi-durable Harness ──────────────────────── │
│ conversations · entries · docs · tasks · scheduler · 단일 commit 줄  │
│ ───────────────────────── SQLite (WAL) ───────────────────────────── │
└──────────────────────────────────────────────────────────────────────┘
```

## 2. 소유 트리

```text
lead conversation (root)                         소유자 없음
├─ pi.generation ─ pi.tool(lane spawn/send)      foreground: lead Esc로 중단
├─ [bg] lane-anchor A  ─────────────┐            background 경계 ◆
│                                   └─ lane A conversation
│                                       ├─ pi.generation ─ pi.tool
│                                       └─ pi.tool(subagent) ── subagent conv   foreground
├─ [bg] reporter (lane 메시지 1건)    lane에 전달 → 답 대기 → lead에 followUp
├─ [bg] watchdog A                   sleepUntil → 상태 확인 → 보고
└─ [bg] outbox (사용자 메시지 1건)
```

| 동작 | 영향 범위 |
| --- | --- |
| `lead.abort()` | lead의 현재 작업만. ◆ 아래 lane·reporter·watchdog은 계속 |
| `lead.abort({background:true})` | 전부 (host 비상 정지) |
| `laneConv.abort()` | lane의 현재 작업과 그 subagent. lane 대화는 남아 재사용 가능 |
| subagent tool 실패·중단 | 해당 subagent만 |
| lead idle 판정 | background 작업을 기다리지 않음 |

anchor는 생성 즉시 terminal이 되는 빈 task로, 소유 기록을 통해 lead의 취소·idle 대기가 lane에 닿지 않게 하는 경계 역할만 한다 (예제 23).

## 3. 역할 정의 (제안)

| | Lead | Lane supervisor | Subagent |
| --- | --- | --- | --- |
| Durable 객체 | root conversation | anchor 소유 conversation | lane tool task 소유 conversation |
| 수명 | 영구 | 위임받은 일 하나 | tool 호출 한 번 |
| 책임 | 사용자 대화, 목표·기준 관리, 위임, 최종 검증 | 맡은 일 전체 수행, 단독/분해 판단, 결과·근거 보고 | 부분 작업 하나 |
| 업무 문서 | `gateway.lanes` (대화 id, 기준 버전, 상태) | `lane.brief` (목표·제약·기준 vN), `lane.state` (적용 버전, 질문, blocked 이유) | 없음 |
| 수신 | 사용자 입력, reporter followUp | reporter 입력 (steer/followUp) | tool 인자 |
| 송신 | `lane` tool (spawn/send/stop/status), outbox | 최종 답 → reporter → lead, `ask` tool | tool 결과 |
| 사용자 직접 대화 | 함 | 안 함 | 안 함 |

Lane이 subagent를 부르지 않으면 lead–lane만 있는 구조(B)와 같다. 별도 모드가 필요 없다.

## 4. 위임 흐름

```mermaid
sequenceDiagram
    participant U as 사용자
    participant L as Lead
    participant R as Reporter(bg)
    participant A as Lane A
    participant S as Subagent
    U->>L: 초안 요청 (requestId=msg-41)
    L->>L: 기준 v1 → spawn (한 commit: anchor + lane 대화 + brief + reporter)
    L-->>U: 맡겼음 + 기준 안내
    U->>L: 일상 대화 (lane과 무관하게 즉시 응답)
    R->>A: brief 전달 (requestId=lane:reporterId)
    A->>S: 부분 작업 (foreground)
    S-->>A: 부분 결과
    A->>L: ask: 질문 q1 (lane.state에 기록)
    L-->>U: 질문 전달
    Note over A: 답 없이 가능한 부분은 계속, 막히면 blocked + 이유
    U->>L: 답변
    L->>A: steer (q1 답 + 기준 v2), lane이 적용 버전 v2 기록
    A-->>R: 최종 답 (결과 + 근거)
    R->>L: followUp (requestId=report:reporterId)
    L->>L: 기준 v2로 검증
    alt 충족
        L->>U: outbox로 전달
    else 미충족
        L->>A: 부족한 점 + 보완 방향 (새 reporter)
    end
```

재시작: 대기 task는 마지막 checkpoint에서 재개된다. reporter의 전달·보고는 고정 `requestId`라 중복되지 않는다. 잠든 watchdog은 시각이 되면 깬다. 취소된 lane은 terminal로 저장돼 부활하지 않는다. replay-safe가 아닌 tool이 중간에 끊기면 `interrupted` 결과가 되고 재시도는 모델이 판단한다.

## 5. 플러그인

Durable의 플러그인 단위는 extension이다: `tools`, `sections`, `hooks`, `wraps`, `tasks`.

| hook 대상 | hook |
| --- | --- |
| `GenerationTask` | `beforeRequest`, `afterResponse`, `onYield`, `afterTools` |
| `ToolTask` | `beforeTool`, `afterTool` |
| `CompactionTask` | `beforeCompact` |

입력 접수와 재시작·복구에는 hook이 없다. 이 정책은 Gateway core가 맡는다.

```text
registry (프로세스 소유, 저장 안 됨)
├─ CodingTools   read/write/edit/bash            lane, subagent에서 선택
├─ lead-tools    lane spawn/send/stop/status     lead에서만
├─ lane-tools    ask, report, subagent           lane에서만; task: Anchor, Reporter
├─ watchdog      task: Watchdog                  전역
├─ outbox        task: Outbox                    전역
├─ guard         beforeTool hook                 선택한 대화에만
└─ 사용자 플러그인                                 대화별 on/off
```

역할별 조합은 대화를 만드는 commit 안에서 `configure(tx, id, { extensions: { add, remove } })`로 정한다. Subagent에서는 `lane-tools`를 빼서 재귀 위임을 막는다.

| 수명주기 | 동작 |
| --- | --- |
| 설치 | 새로 시작하는 작업부터 적용 |
| 같은 이름 교체 | 실행 중인 호출은 옛 코드로 마치고, 다음 phase·요청·호출부터 새 코드 |
| 제거 | 그 이름을 선택한 대화에서 해당 기능만 빠짐 |
| 재시작 | 다시 install 필요 (이름만 저장되고 코드는 저장 안 됨) |
| 설치 누락 | 해당 task가 blocked(`missing_task`), 설치되면 재개 |

Durable 밖의 플러그인 경계(제안): Gateway 플러그인 = `{ extension?, transport?, docs? }`. `extension`만 Durable registry로 넘기고, 플러그인 문서는 `HarnessOptions.conversationCreated`로 모든 새 대화·fork에 같은 commit으로 만든다.

주의: task 정의는 전역이고 대화별로 고를 수 없다. 이름이 같은 tool은 나중에 설치한 쪽이 이기므로 설치 순서를 core에서 고정한다. 플러그인 간 격리는 없다.

## 6. 경계

| 경계 | 안 / 밖 | Durable 보장 | Gateway 책임 |
| --- | --- | --- | --- |
| ① 프로세스·storage | Harness 안의 대화·task / 외부 worker | storage 1개의 일관성 (프로세스 간 잠금 없음) | 프로세스 배치, 외부 worker 복구 |
| ② commit | 같은 commit의 entry·doc·task·대화 / 모델·네트워크·파일 | 원자성, commit 전에는 보이지 않음 | 무엇을 한 commit으로 묶을지 |
| ③ 외부 효과 | submission·문서 / 전송·파일·bash·worker | `requestId` 입력 중복 방지, `replay:"safe"`만 재실행 | outbox idempotency, 수신 측 대조 |
| ④ 소유·취소 | foreground / background ◆ 아래 | 아래로 전파, bottom-up 정리 | lane별 경계 위치 |
| ⑤ 시간·복구 | checkpoint 사이 / 메모리 실행 위치 | phase 재실행, durable sleep, crash-loop parking | phase를 재실행해도 안전하게, parked 노출 |
| ⑥ 맥락 | 각 대화의 transcript / 다른 대화·문서 | 대화 단위 격리 | brief 내용, 맥락 전달 범위 |
| ⑦ 역할 | lead 판정 / lane 수행 / subagent 부분 작업 | 강제하지 않음 | 권한, 판정, extension 선택 |
| ⑧ 플러그인·코드 | 저장되는 이름·선택 / 저장되지 않는 코드 | 이름 저장, 교체(hot reload) | 재설치, 설치 순서, transport 플러그인 |
| 관측 | 상태 정본 / telemetry·onReport·watch | 내용 없는 trace, 최신 view 스트림 | 판정은 정본으로만; watch를 전달 큐로 쓰지 않음 |

경계별 메모:

- **⑥ 맥락:** task가 소유한 새 대화는 owner의 agent 설정(모델, extension, tool, cwd)만 복사하고 transcript는 빈 상태로 시작한다. 맥락은 brief로 명시해 넘기거나 lead를 특정 entry에서 fork한다. 문서는 section이나 tool로 노출해야 모델에게 보인다.
- **⑦ 역할:** 같은 Harness 안의 tool은 다른 대화의 문서·transcript를 기술적으로 읽을 수 있다. 역할 경계는 extension 선택으로 강제한다. lane의 "완료"는 검증 요청이고 판정은 lead만 한다.
- **⑦ 통로:**

| 경계 | 넘는 것 | 통로 | 넘지 않는 것 |
| --- | --- | --- | --- |
| 사용자 ↔ lead | 대화, 질문, 결과 | transport → submit / outbox | — |
| lead → lane | brief, 기준 vN, 답변, 보완 요청 | reporter → steer/followUp | 사용자 대화 원문 |
| lane → lead | 결과 + 근거, 질문, blocked | reporter → followUp, `ask` | 사용자 직접 대화 |
| lane → subagent | 부분 작업 | tool 인자 | 기준 판단 |
| subagent → lane | 부분 결과 | tool 결과 | lead 직접 연락 |

## 7. 열린 결정

1. Lane이 사용자에게 직접 말할 수 있는가. 이 제안은 "아니오"다: 검증 책임은 lead 한 곳에 모이지만, lead turn이 하나 더 든다.
2. Lane 질문이 도착하면 lead 모델을 깨울 것인가. followUp은 모델을 깨우고, display-only write는 기록만 하고 host가 전달한다.
3. Lane을 같은 Harness의 conversation으로 둘 것인가, 외부 프로세스로 둘 것인가. 같은 Harness에 두는 것이 Durable을 최대로 쓰는 배치이고, 외부 프로세스로 두면 실행 복구를 Gateway가 맡는다.
4. 맥락 전달 방식: brief 요약 또는 fork (memo의 미정 항목 "맥락 전달 범위").
5. Gateway 플러그인 계약 `{ extension?, transport?, docs? }`의 채택 여부 ([plan](plan.md) 3단계 "플러그인 경계").
