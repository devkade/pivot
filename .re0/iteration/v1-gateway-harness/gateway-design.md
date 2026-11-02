# Gateway와 pi-durable 연결 설계

날짜: 2026-10-12. 상태: 구현 전 설계 초안.

이 문서는 [회고](re0-memo.md)의 Gateway 소유권 합의와 당시 운영 인터뷰를 연결 구조로 구체화한 v1 초안이다. 제품 기능 구현 완료를 의미하지 않는다. 기존 구현 계획은 사용자 요청으로 삭제했다. 현재 방향은 [v2 메모](../v2-pi-native-gateway/re0-memo.md)를 먼저 읽는다. 아래의 확정 요구·현재 코드 표현은 당시 기록이며, 새 설계에 자동 승계하지 않는다.

## 확정된 요구와 설계 제안

사용자가 확정한 요구:

- macOS LaunchDaemon이 현재 사용자 권한으로 계정당 Gateway 하나를 실행한다. 로그인 전 의존성 접근을 검증한다.
- CLI는 서비스 운영과 조회만 제공한다. AI와의 대화와 작업 지시는 messenger만 통한다. 수신 일시정지 기능은 만들지 않는다.
- 즉시 종료를 지원한다. 복구를 종료 직전 flush나 작업 완료 대기에 의존시키지 않는다.
- 재시작 후 누락 입력과 lane 보고를 수집하고 상황을 보고한다. 확인 가능한 작업은 자동 재개하고, 결과 불명이나 사용자 결정이 필요한 작업만 질문한다.
- 운영 설정 변경은 검증 후 명시적 재시작으로 적용한다.
- 기본 로그는 요청 흐름과 서비스 상태의 짧은 요약이다. 상세 기록은 별도로 조회하고 request/conversation/turn/lane/effect 식별자로 연결한다.
- JSONL로 시작하되 SQLite도 선택할 수 있게 한다. 동시 이중 기록은 하지 않는다. 기존 데이터 변환은 별도 작업이다.
- lane은 config의 `agentCommand`로 실행한다. 특정 runtime으로 고정하지 않는다.
- Gateway가 완료 주장을 받아 검증과 종료를 조율한다. 기존 5분 watcher가 독립적으로 lane을 종료하는 방식은 채택하지 않는다.

이후의 모듈, 문서 이름, 내부 프로토콜과 세부 순서는 이 요구를 만족시키기 위한 제안이다.

## 1. Gateway는 Harness 안에서 실행한다

```text
LaunchDaemon
└─ Ragna CLI process: gateway run
   ├─ pi-durable Harness: 한 저장소의 유일한 소유자
   │  ├─ Gateway extension: 역할 지시문 + 도구 + durable tasks
   │  ├─ Gateway conversations: 입력별 모델 실행 맥락
   │  └─ Ragna documents/entries: 요청 관계와 조율 근거
   ├─ Gateway monitor 실행부
   │  ├─ 외부 messenger CLI: 입력, 누락분 조회, 전송과 조회
   │  └─ lane 보고 수집과 Herdr 관측
   └─ 로컬 운영 조회 endpoint와 서비스 로그
```

Gateway는 별도의 응답 생성기나 별도의 상주 모델 프로세스가 아니다. Harness 안에서 같은 Gateway extension과 역할을 사용하는 conversations의 모델 turn이 판단하고, 등록된 도구가 행동한다. Monitor 실행부는 이 Gateway 프로세스 안의 비모델 코드다. 입력 수집·재연결·관측을 수행하지만 별도의 판단 agent가 되지 않는다.

Messenger 인증·플랫폼 연결은 외부 CLI가 소유한다. Ragna에 agent-messenger SDK나 Discord 전용 로그인 구현을 추가하지 않는다. 실제 CLI의 스트림·조회·전송 결과 형식은 연동 조사로 확인하며, 아직 존재가 확인되지 않은 명령이나 옵션을 가정하지 않는다.

Gateway의 모델 설정은 lane의 `agentCommand`/`defaultModel`과 분리한다. 현재 세션의 skill이나 system prompt가 Harness에 자동 전달된다고 가정하지 않는다. Gateway extension에 역할, 완료 기준, 보고·결정 처리 규칙과 실제 사용 가능한 도구를 명시한다. `soul.md`, `user.md`, `memory.md`는 소유권과 로딩 정책 합의 전에는 로딩하지 않는다.

## 2. API 기준과 주의점

첫 연결 구현의 조사 기준은 공개된 `@earendil-works/pi-durable@1.1.0`이다. 최신 main README에는 이 버전과 다른 도구 결과 필드 등이 있으므로 섞어 쓰지 않는다. 의존성 버전 변경 시 계약을 다시 확인한다.

| 목적             | 확인한 1.1.0 API                                                                | Ragna 적용                                |
| ---------------- | ------------------------------------------------------------------------------- | ----------------------------------------- |
| 실행 환경        | `Harness.open(storage, { models, registry, ... }, context)`                     | Gateway 프로세스에서 한 번 생성           |
| 도구 등록        | `createRegistry`, `defineExtension`, `defineTool`                               | 기존 함수의 typed 결과를 도구 결과로 연결 |
| 대화             | `root`, `createConversation`, `conversation(id)`                                | 안정된 외부 대화 키와 매핑                |
| 입력             | `conversation.submit({ type: "input", requestId, content, whenBusy }, context)` | 동일 conversation 안에서 중복 제출 억제   |
| 원자적 상태 변경 | `commit`, `tx.doc`, `tx.appendEntry`, `tx.createTask`                           | 입력 접수와 후속 처리 의도를 함께 저장    |
| 재개             | `inspect`, `resume`, `submission(id)`                                           | 먼저 상태 대조, 이후 실행 재개            |
| 표시             | `viewState`, `watch`, `entries`, `taskGraph`                                    | 실시간 표시와 과거 조회 분리              |
| 저장소           | `openNodeJsonlStorage(dir, context, { fsync: true })`; SQLite Storage           | composition 지점에서 선택                 |

`submit`, `Submission.wait` 등 진행을 요청하는 API도 scheduler를 시작한다. `resume()` 호출만 늦추는 것으로 복구 순서를 보장할 수 없다. 읽기 전용 `inspect`/조회와 일반 commit을 이용해 준비하고, 초기 수집 단계에서는 submit/wait/abort 같은 scheduler 시작 API를 호출하지 않는다.

`tx.createSubmission()`은 admission 규칙을 수행하지 않는 raw API다. 입력 큐를 직접 구현하려고 사용하지 않는다. 외부 입력의 durable 접수와 `conversation.submit()` 사이를 복구 가능한 task로 연결한다.

## 3. 대화와 상태 소유권

Gateway 역할은 하나지만 모든 대화를 하나의 모델 context에 섞지 않는다. 기존 메모의 Discord 정책을 유지한다: thread별 conversation, thread 밖 서버 메시지는 메시지별 conversation, DM은 사용자별 conversation. 키에는 platform/account를 포함한다. 다른 플랫폼의 대화 키는 해당 연동 계약으로 명시한다.

Harness의 root conversation은 운영 관측 기록의 기준점으로 사용하고, 공통 인덱스는 session-scoped document에 둔다. 별도 supervisor 모델을 추가하지 않는다. 출처가 있는 lane 이벤트는 원래 작업을 조율한 conversation으로 전달한다. 출처 없는 전체 서비스 장애의 알림 대상은 운영 설정에서 지정해야 한다.

| 정보                                   | 쓰기 정본               | 다른 쪽에 남기는 것                         |
| -------------------------------------- | ----------------------- | ------------------------------------------- |
| 외부 대화 키 → conversation ID         | Harness document        | monitor는 참조만 사용                       |
| 원본 입력, request, submission 관계    | Harness document/entry  | 원본 platform message ID                    |
| 결정 대기, 작업과 요청 연결, 결과 전달 | Harness document/entry  | lane key, 검증 receipt 참조                 |
| lane 실행·보고·검증·정리 기록          | 기존 Registry           | Harness에 관측 사실과 revision/operation ID |
| 실제 pane/session 상태                 | Herdr에서 관측          | 시각과 출처를 붙여 기록                     |
| 실제 메시지 수락                       | 외부 messenger에서 관측 | platform message ID와 결과                  |

Registry와 Harness를 하나의 트랜잭션으로 갱신할 수 있다고 가정하지 않는다. 각 작업의 안정된 ID로 재조회하고 연결한다. Harness에 기록된 lane 상태는 관측 snapshot이지 lane 상태를 독립적으로 수정하는 두 번째 정본이 아니다.

제안하는 Harness document 종류는 대화 매핑, 요청별 처리 상태, monitor별 cursor, 외부 효과별 상태다. 큰 전역 배열 대신 필요한 식별자로 keyed document를 사용한다. 상태 전이는 같은 commit에 구조화된 entry를 남겨 과거 근거를 조회할 수 있게 한다.

## 4. Messenger 입력에서 모델 turn까지

1. Monitor가 외부 CLI의 이벤트를 검증·정규화한다. source는 platform/account/channel/thread/message/author와 관측 시각을 포함한다.
2. 허용 사용자·채널·응답 모드를 모델 호출 전에 검사한다. 입력마다 안정된 event ID를 사용한다. 원본 순서를 제공하지 않는 표면에서 전역 순서를 발명하지 않는다.
3. Harness commit 안에서 중복 여부와 대화 매핑을 먼저 읽고, 필요한 conversation 생성·매핑·입력 receipt·admission task를 함께 저장한다. read-after-write 제한에 맞게 조회를 먼저 끝낸다.
4. 접수 commit 성공 후에만 monitor cursor를 전진시키거나 upstream에 접수 확인한다. 외부 cursor까지 원자적으로 쓸 수 없다면 중복 수신을 허용하고 저장된 event ID로 제거한다.
5. Admission task가 대상 conversation에 안정된 `requestId`로 `submit()`한다. 제출 직후 task 기록 전에 중단되더라도 같은 ID로 재제출해 기존 submission을 얻는다.
6. 일반 후속 입력은 `whenBusy: "followUp"`으로 맡긴다. 명시적 방향 변경은 `steer`를 사용하되 이는 즉시 프로세스 중단과 같지 않다. lane 전달·수락은 별도 효과다.
7. Submission settlement 관측은 durable task로 연결한다. 최종 assistant entry 참조와 전송할 payload를 저장한 뒤 delivery task를 만든다. 일시적인 watch callback만으로 최종 응답 전송을 시작하지 않는다.

입력 receipt는 `pi.inbox`를 대체하는 두 번째 실행 큐가 아니다. 외부 수신부터 Harness admission까지의 유실 방지 기록이다. 모델 입력 순서·busy 상태·turn 실행은 pi-durable이 소유한다.

중복 키는 `(platform, account, source event ID)`이고, 이 키에 해당하는 receipt와 admission task는 같은 직렬화된 Harness commit에서 한 번만 만든다. 수정 이벤트를 지원하는 표면은 message ID 외에 source revision/event ID를 포함한다. Submission의 `requestId` 중복 억제 범위는 저장소 전체가 아니라 conversation 안이다. 따라서 재시도마다 새 conversation을 만들면 안 된다. 동시 수신도 동일 매핑과 admission task를 재사용하는지 별도 테스트한다.

복구 시에는 source별 과거 수집 cursor와 실시간 cursor를 분리한다. 실시간 이벤트의 가장 큰 ID로 과거 수집 cursor를 건너뛰지 않는다. 과거 수집을 시작할 때 source가 제공하는 상한을 정하고, 그 구간이 빠짐없이 접수된 뒤 covered cursor를 갱신한다. 두 경로의 중복은 event ID로 제거한다. source가 순서나 상한을 제공하지 않으면 수집 경계를 unknown으로 남긴다. 상충 가능성이 있는 작업은 확인 전 자동 재개하지 않는다. 저장 전에 종료된 이벤트를 source에서 재조회·재전송할 수 없다면 복구 불가능한 gap으로 보고한다.

첫 단계는 chunking 없이 메시지별 요청이다. 기존 receipt에 없는 새로운 이벤트만 모델 입력으로 제출한다. 재시작 후 기존 작업에 상충하는 지시가 발견되면 해당 작업은 확인 전까지 외부 효과를 실행하지 못하게 한다.

## 5. Gateway 도구와 lane 연결

도구 이름은 초안이다. Gateway는 같은 모델 실행 경로에서 아래 기능을 사용한다.

| 기능                | 기존 자산                                      | 필요한 변경                                                      |
| ------------------- | ---------------------------------------------- | ---------------------------------------------------------------- |
| lane 시작           | `launch.ts`, `panes.ts`, `config.agentCommand` | 생성 전 의도 저장, 작업 ID로 재조회, startup 근거 반환           |
| lane 상태 조회      | Registry, Herdr 조회                           | 기록과 실제 상태를 구분한 typed 결과                             |
| lane 후속 지시      | pane 전송 함수                                 | 안정된 instruction ID, 제출과 수락 구분, runtime capability 확인 |
| 완료 검사           | `signals.ts`, `done-flow.ts`                   | 검증을 알림·cleanup에서 분리                                     |
| 보완 요청           | `objectDone`의 의도                            | 실패 근거를 기록하고 같은 lane에 지시                            |
| 정리                | `done-flow.ts`의 effect receipt                | Gateway가 실행 요청; 성공한 정리는 반복하지 않음                 |
| 중간 보고·질문 전송 | 외부 messenger hook 경계                       | 플랫폼 수락 근거를 제공하는 전송 계약                            |

최종 직접 응답은 settlement delivery task가 전송한다. 모델용 전송 도구는 진행·질문 등 별도 용도를 명시해 같은 최종 응답을 두 번 보내지 않게 한다.

`launch.ts`는 현재 tab을 만든 뒤 Registry에 기록한다. 생성 전에 key/operation ID/brief/완료 조건/agent 명령 설정을 저장하도록 바꾼다. tab 생성 직후 중단 시 해당 ID로 실제 pane을 찾아 연결한다. 조회로 결과를 확정할 수 없다면 새 tab을 자동 생성하지 않는다.

동일 논리 효과의 식별자는 단순히 새 toolCall ID에서 매번 만들지 않는다. 모델이 `interrupted` 뒤 새 호출을 만들더라도 동일 lane key나 delivery 역할을 통한 중복 판별이 필요하다.

도구의 `replay: "safe"`는 안전성 보장이 아니라 재실행 허용 선언이다. 조회는 재실행 가능하게 할 수 있지만, lane 생성·입력 전달·메시지 전송은 저장된 operation을 조회·대조하는 구현을 검증한 뒤에만 safe로 선언한다. 그렇지 않은 호출은 interrupted를 처리하고 확인 task로 넘긴다.

Gateway는 lane 완료를 기다리는 긴 도구 호출에 묶이지 않는다. 시작 도구는 식별자와 관측 결과를 반환하고, 이후 보고가 다음 Gateway 입력이 된다. 결정 대기는 전체 Gateway의 정지가 아니라 해당 작업의 상태다.

## 6. Lane 보고와 monitor

현재 `ragna report`는 최신 보고를 덮어쓰고 lead pane으로 별도 전달하도록 안내한다. 이 방식으로는 Gateway 중단 중 발생한 여러 질문과 완료 주장을 복구할 수 없다.

제안: lane별 보고 receipt를 event ID, lane key, kind, text, 발생 시각과 함께 영속적으로 접수한다. 최신 보고는 이 이력에서 만든 조회용 값이다. kind는 progress/blocker/question/done-claim을 구분한다.

Gateway가 살아 있을 때도 내려가 있을 때도 lane의 기계용 `report`/`claim-done` 명령은 같은 로컬 보고 spool에 접수한다. spool은 immutable event 파일과 원자적 publication으로 부분 기록을 피하고, event ID는 재시도 시 유지한다. Gateway만 Harness 저장소를 연다. 보고 CLI가 두 번째 Harness writer가 되면 안 된다.

보고 ID는 lane key와 producer가 최초 전송 전에 확보한 UUID로 구성한다. 같은 ID와 같은 payload의 재접수는 기존 receipt를 반환하고, 같은 ID의 다른 payload는 오류다. 보고 명령의 성공은 완전한 이벤트가 원자적으로 공개된 뒤에만 반환한다. 부분 temp 파일은 소비하지 않는다. CLI 재시도는 같은 ID를 전달해야 하며 ID 없이 새로 실행한 보고를 동일 이벤트라고 추정하지 않는다. source 시각만으로 동시 보고의 전후를 확정하지 않고 접수 순서를 보존한다. 초기에는 접수된 보고를 자동 삭제하지 않는다. 보존 한도·archival은 후속 운영 정책으로 정한다.

Gateway monitor가 spool을 읽어 Harness에 접수하고 제출한다. Harness receipt를 확인하기 전에 원본을 삭제하지 않는다. Gateway 복구는 누락 보고를 replay한다. 이는 사용자용 CLI 대화 기능이 아니라 lane-to-Gateway 기계 프로토콜이다.

Monitor 등록·cursor·연결 실패·gap은 Gateway 상태로 추적한다. messenger의 과거 조회와 cursor 계약은 연동별로 검증해야 한다. 조회할 수 없는 구간을 수집 완료로 표시하지 않는다. 보고 경로 장애가 있는 lane은 상태 재확인 전 완료로 확정하지 않는다.

기존 `freshness`의 nudge와 사용자 보고도 Gateway가 조율한다. watcher가 독립적으로 hook을 호출하거나 5분 뒤 종료하지 않는다. `sendVerified()`의 입력창 관측은 agent 수락 증거가 아니므로 이름과 반환 결과를 그 수준에 맞춘다.

## 7. 종료와 재시작

즉시 종료는 lane 작업 완료나 모델 turn 종료를 기다리지 않는다는 계약이다. Gateway 프로세스만 종료하고 Herdr lane은 유지한다. 정상 종료 handler가 호출되지 않는 강제 종료도 시험한다. 접수 성공을 반환한 데이터만 durable 복구 대상으로 약속하며, 저장 전 입력은 원본 재조회나 재전송으로 회수한다.

시작 순서:

1. 설정·실행 사용자·저장소 종류를 확인하고 단일 writer 소유권을 확보한다. LaunchDaemon 등록만으로 수동 중복 실행까지 차단됐다고 간주하지 않는다.
2. 동일 버전의 Gateway extension/tasks와 모델 환경을 등록하고 Harness를 연다. scheduler는 아직 시작하지 않는다.
3. 읽기 전용 `inspect()`와 Ragna records, Registry, Herdr, messenger 전송 근거를 대조한다.
4. messenger 누락분과 lane spool을 저장하고, 연결된 실시간 입력도 receipt 단계에만 접수한다. cursor가 보장하는 수집 경계까지 확인한다.
5. 작업별 복구 상태를 기록한다: 재개 가능, 외부 결과 확인 필요, 사용자 결정 대기. 최신 입력과 상충하는 오래된 작업은 재개 가능으로 표시하지 않는다.
6. 그 후 `resume()`한다. 모든 외부 효과 도구/task는 실행 직전에 현재 작업의 복구 상태와 operation identity를 다시 확인한다. 재개가 막힌 작업도 모델을 통해 설명·질문은 할 수 있지만 원래 외부 효과를 재실행할 수는 없다.
7. Gateway에 복구 관측 입력을 제출하여 상황 보고·질문을 생성한다. 영향을 받지 않는 작업은 계속한다. 막힌 작업은 새 관측이나 사용자 답이 상태를 해제한 뒤 이어간다.

`resume()`는 저장소 전체 scheduler를 시작하므로 작업별 재개 정책을 이 호출 하나로 구현하지 않는다. 재개 불가 작업의 효과는 Ragna 실행 경계에서 막는다. 서비스의 복구 단계와 별도로 각 작업 상태를 두고, 전체 Gateway를 사용자 답변 하나 때문에 멈추지 않는다.

실행 차단은 prompt나 `beforeTool` hook에만 두지 않는다. 복구된 tool의 `execute`와 자체 durable effect task가 모두 같은 실행 조건을 확인한다. 논리 operation별 직렬 실행 구간에서 현재 recovery 상태와 intent revision을 읽고, 허용된 경우에만 attempted 기록을 commit한 후 외부 명령을 실행한다. commit 중에는 외부 명령을 호출하지 않는다. 같은 operation의 다른 실행은 기존 attempt를 대조해야 한다. 차단된 호출은 부작용 없이 확인 필요 결과를 반환한다. attempted commit 뒤 새 지시가 도착한 경우 이미 제출된 외부 명령의 취소를 보장하지 않으며, 당시 revision을 보존해 이후 상태를 대조한다.

모델 설정 변경 후에도 기존 in-flight 모델 요청은 pi-durable이 저장한 설정으로 복구될 수 있다. 새 설정이 이미 저장된 실행을 소급 변경한다고 약속하지 않는다. 이전 모델·task 정의를 사용할 수 없는 경우 blocked 사유를 표시한다.

## 8. 완료·전달·정리

완료 주장을 받으면 Gateway가 저장된 조건과 live 근거로 검증한다. 실패하면 같은 lane에 보완을 요청한다. 모든 조건이 통과하면 검증 receipt를 남기고, 최종 결과 전달을 요청하며, 전달 확인 후 lane 자원을 정리하는 순서를 제안한다.

- 작업 검증 성공과 사용자 전달 성공은 독립 상태다.
- 전송 명령 exit 0만으로 platform acceptance를 선언하지 않는다.
- 최종 전달은 기존 메모의 최대 4회 시도 정책을 따른다. 실행 결과가 불명확한 시도는 무조건 재시도하지 않고 먼저 대조한다.
- 전달 실패로 작업 검증 성공을 지우지 않으며 요청은 미종결로 남긴다.
- cleanup 실패는 별도 pending 상태다. 성공한 전송·정리를 반복하지 않는다.

전송 adapter가 제공해야 할 결과는 accepted(message ID와 destination), rejected(미전송이 확인된 실패), unknown(실행 여부 불명)이다. 이 구분을 외부 CLI의 응답·조회로 뒷받침할 수 없다면 해당 연동의 자동 전송 복구 게이트는 미통과다. 단순 exit code나 문자열 추측으로 accepted를 만들지 않는다. 정본 전송 payload와 논리 delivery ID는 외부 실행 전에 저장한다.

기존 `hooks.threadDone` 알림과 새 delivery task가 같은 결과를 동시에 보내지 않게 한다. 이 분리는 기존 CLI 계약 변경이므로 `SKILL.md`, scripts/done-protocol/sessions references와 관련 테스트도 함께 바꿔야 한다.

## 9. CLI와 로그

제안 명령군은 `service install/start/stop/restart/status`, `config check`, `logs`, `request inspect`, `lane inspect`다. 내부 서비스 진입은 `gateway run`이다. 사용자용 `chat`/`request submit`은 없다. lane의 기계용 보고 명령은 유지한다. 기존 lane 직접 조작 명령의 공개 유지 여부는 승인할 마이그레이션 범위에 포함한다.

CLI 조회는 Gateway의 로컬 endpoint를 통해 읽는다. CLI가 JSONL/SQLite Harness를 동시에 열지 않는다. Gateway가 꺼져 있을 때에는 프로세스 상태·서비스 로그만 즉시 제공하고 durable 상세 조회는 불가 상태를 명시한다. 오프라인 상세 조회 도구는 초기 범위에 추가하지 않는다.

상세 이력은 Harness entries/documents/tasks와 Registry receipts에서 가져온다. 실시간 watch는 현재 snapshot으로 재연결하며 과거 replay로 간주하지 않는다. 중요한 전이는 구조화된 entry에 저장한다. 서비스 부팅 실패 등 Harness가 열리지 못한 사건은 별도 운영 로그에 남긴다.

SQLite 선택은 composition에서 Storage를 바꾸는 것으로 제한한다. Node SQLite 진입점은 `node:sqlite`를 사용하므로 현재 Bun 실행 환경에서의 호환성을 실험하거나 portable SQLite facade로 연결해야 한다. 검증 없이 import만 추가해 SQLite 지원 완료라고 하지 않는다.

## 10. 수정할 코드와 순서

| 파일                                                           | 변경 책임                                                 |
| -------------------------------------------------------------- | --------------------------------------------------------- |
| `src/cli.ts`, `src/config.ts`                                  | 운영 명령, Gateway 모델·storage·messenger 설정, 실행 진입 |
| 새 `src/gateway.ts`                                            | Harness composition, 시작 순서, registry 등록, 생명주기   |
| 새 `src/gateway-state.ts`                                      | typed documents/entries, 안정된 ID 관계                   |
| 새 `src/gateway-input.ts`                                      | monitor 수집과 durable admission task                     |
| 새 `src/gateway-tools.ts`                                      | 기존 lane 함수 연결, 도구별 외부 효과 조건                |
| 새 `src/gateway-delivery.ts`                                   | settlement 관측과 전송·대조 task                          |
| `src/registry.ts`, `launch.ts`, `done-flow.ts`, `freshness.ts` | 실행 의도·보고 이력·검증/전달/정리 분리                   |
| `src/panes.ts`, `session-id.ts`, `sync.ts`                     | 실제 관측에 맞는 결과와 runtime별 capability 한계         |

이는 책임 지도다. 사용하지 않는 파일이나 일반화 layer를 먼저 만들지 않는다. service 등록·로그 endpoint의 파일 분리는 실제 구현 범위가 생길 때 정한다.

순서는 (1) Harness 안의 직접 응답과 영속 admission/delivery, (2) 같은 Gateway의 lane 도구와 보고 왕복, (3) 강제 종료·누락 입력 수집·외부 효과 대조, (4) LaunchDaemon과 운영 CLI다. 처음부터 같은 Gateway extension을 사용하고 두 번째 응답 생성 경로를 만들지 않는다. 단계별로 전체 종료·복구 요구 중 아직 검증하지 않은 범위를 표시한다.

## 11. 검증 게이트와 남은 결정

모델이 성공했다고 말한 것과 테스트 fake의 성공 응답을 완료 근거로 삼지 않는다. 아래는 앞으로 실행할 게이트이며 이번 설계 작업에서 통과한 결과가 아니다.

| 게이트                             | 독립 관측                                                    |
| ---------------------------------- | ------------------------------------------------------------ |
| 입력 접수 직후 강제 종료           | 같은 원본 message ID가 같은 conversation/submission에 연결됨 |
| submit 직후 receipt 갱신 전 종료   | 재시작 후 두 번째 논리 제출이 생성되지 않음                  |
| 응답 완료 후 전송 전 종료          | 저장된 최종 응답으로 전달 task 재개                          |
| 전송 수락 후 기록 전 종료          | 실제 platform message 조회로 대조, 무조건 재전송 금지        |
| tab 생성 후 Registry 연결 전 종료  | 실제 Herdr pane과 operation 연결, 두 번째 tab 생성 금지      |
| Gateway 중단 중 다수 lane 보고     | 마지막 보고뿐 아니라 질문·완료 주장도 모두 접수              |
| 누락분에 기존 지시와 상충하는 입력 | 기존 효과 실행 전에 차단·질문, 다른 작업은 진행              |
| 완료 claim만 있고 검증 실패        | 전달·cleanup으로 진행하지 않고 같은 lane에 보완 요청         |
| 설정 변경 재시작                   | 저장된 task와 새 설정의 적용 범위를 관측                     |
| JSONL / SQLite                     | 같은 시나리오로 ID·상태·복구 결과 확인                       |
| 로그인 전 실행                     | 실제 LaunchDaemon에서 인증·Herdr·저장소·입력 경로 확인       |
| 중복 프로세스                      | 두 번째 writer가 저장소를 열기 전에 거절됨                   |

장애 주입은 정확한 commit/effect 경계에 동기화하며 임의 sleep으로 맞추지 않는다. 실제 messenger 전송·서비스 등록은 별도 승인된 테스트 표면에서 수행한다.

연동 조사로 해결할 것:

- 외부 messenger CLI의 지속 수신·누락분 조회·안정된 ID·전송 readback 계약.
- 설정된 agent command의 실제 보고·세션 식별·후속 입력 수락 능력.
- 1.1.0의 Bun SQLite 실행 호환성과 LaunchDaemon의 로그인 전 접근.

사용자가 결정해야 할 것:

- 첫 E2E에 사용할 messenger 계정·대화와 서비스 전체 장애 알림 대상.
- 전달 확인 후 cleanup 순서 제안의 승인. 전달이 막히면 검증된 lane 자원을 유지하는 효과가 있다.
- Gateway 중지 중에도 durable 상세 조회가 필요한지. 현재 초안은 서비스 로그만 조회 가능하다.

이 문서를 승인해도 실제 서비스 설치나 외부 메시지 전송을 자동 승인한 것으로 해석하지 않는다.

## 근거

- [공개 1.1.0 README](https://unpkg.com/@earendil-works/pi-durable@1.1.0/README.md)
- [1.1.0 Harness/Conversation 타입](https://unpkg.com/@earendil-works/pi-durable@1.1.0/dist/harness/types.d.ts)
- [1.1.0 task/transaction/storage 타입](https://unpkg.com/@earendil-works/pi-durable@1.1.0/dist/types.d.ts)
- [1.1.0 JSONL 진입점](https://unpkg.com/@earendil-works/pi-durable@1.1.0/dist/storage/jsonl/node.d.ts)
- [1.1.0 SQLite 진입점](https://unpkg.com/@earendil-works/pi-durable@1.1.0/dist/storage/sqlite/node.d.ts)
- 현재 코드: `skills/ragna-mode/scripts/src/launch.ts:99-110`, `freshness.ts:34-40`, `done-flow.ts:191-216,337-356,460`, `config.ts`, `messenger/hooks.ts`.
- 현재 운영 계약: `skills/ragna-mode/SKILL.md`, `skills/ragna-mode/references/scripts.md`, `CODING_STANDARDS.md`. 새 설계 승인 전까지 실제 동작 설명의 기준이다.
