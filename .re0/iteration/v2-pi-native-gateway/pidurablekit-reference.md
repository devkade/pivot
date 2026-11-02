# PiDurableKit — Durable 활용 참고 사례

**요청 해석:** PiDurableKit을 현재 Gateway의 Durable 활용 사례로 분석한다. 코드 채택·의존성 추가·아키텍처 확정은 하지 않는다. Gateway는 대화하다가 일을 맡길 수 있는 동료형 시스템이며, 요구의 정본은 [re0 memo](re0-memo.md), 구체적 장면은 [story cases](story-cases.md)다.

조사 기준: [`finnvoor/PiDurableKit@a89d9091ed8f0d92b4e59a044b43f2b26d14b7ea`](https://github.com/finnvoor/PiDurableKit/tree/a89d9091ed8f0d92b4e59a044b43f2b26d14b7ea). 아래 외부 링크는 이 커밋에 고정했다. 소스·README·테스트 코드를 조사했으며, 테스트 통과나 실제 장애 복구를 확인한 보고서는 아니다.

## 결론

**Durable을 제품에 어떻게 넣는지 보여주는 참고 사례로 적합하다.** PiDurableKit은 별도 Durable 엔진이 아니라 `@earendil-works/pi-durable`을 JavaScriptCore에서 실행하고 Swift API로 노출하는 Apple 플랫폼 라이브러리다. Node/TypeScript 호스트를 선택한다면 Swift 래퍼를 도입하기보다 같은 Pi 패키지를 직접 사용하면서 책임 분리와 복구 패턴을 참고하는 편이 자연스럽다. Gateway의 최종 호스트·프로세스 배치는 아직 확정하지 않았다.

참고 가치는 task checkpoint에만 있지 않다. **기존 Pi 실행 코어를 재사용하고, 플랫폼 입출력·저장소 어댑터·사용자 화면을 주변에 붙이는 구조**가 minimal Gateway 방향과 맞는다. 반면 사용자 질문·업무 상태·메신저 결과 전달 정책까지 완성된 Gateway 사례는 아니다.

## 1. 실제 구성과 재사용 경계

```text
Swift 앱 / SwiftUI
  → PiDurableKit API
  → JSON bridge / JavaScriptCore
  → pi-durable + pi-ai + chord
  → Swift 플랫폼 어댑터: 네트워크, SQLite, 파일, 타이머 등
```

- [JS/package.json](https://github.com/finnvoor/PiDurableKit/blob/a89d9091ed8f0d92b4e59a044b43f2b26d14b7ea/JS/package.json#L13-L17)은 `pi-durable`, `pi-ai`, `chord`를 모두 `1.1.0`으로 고정한다.
- [bridge/harness.ts](https://github.com/finnvoor/PiDurableKit/blob/a89d9091ed8f0d92b4e59a044b43f2b26d14b7ea/JS/src/bridge/harness.ts#L110-L158)는 실제 Pi `Harness.open()`을 호출하고 기본적으로 `resume()`을 실행한다. Swift로 독립 scheduler를 다시 만든 구조가 아니다.
- [README의 플랫폼 대응표](https://github.com/finnvoor/PiDurableKit/blob/a89d9091ed8f0d92b4e59a044b43f2b26d14b7ea/README.md#how-it-works)는 fetch→URLSession, SQLite→SQLite3, 타이머→DispatchQueue 등의 연결을 설명한다.
- [Package.swift](https://github.com/finnvoor/PiDurableKit/blob/a89d9091ed8f0d92b4e59a044b43f2b26d14b7ea/Package.swift)는 Swift tools 6.0과 Apple 플랫폼 타깃을 선언한다. 이 패키지 자체를 Node용 라이브러리로 취급하지 않는다.

**Gateway에 대한 해석:** Pi가 맡는 대화·모델·tool·task 실행을 별도 registry/queue로 중복 구현하기 전에, 호스트에 정말 남는 transport·업무 정책·worker 연결 책임부터 구분할 좋은 사례다. 이는 프로세스 배치나 adapter 인터페이스를 지금 확정한다는 뜻은 아니다.

## 2. 가져올 만한 패턴

| 패턴 | 확인한 근거 | Gateway에서의 가치와 한계 |
| --- | --- | --- |
| 앱 상태도 Durable 문서로 관리 | [Your own state](https://github.com/finnvoor/PiDurableKit/blob/a89d9091ed8f0d92b4e59a044b43f2b26d14b7ea/README.md#your-own-state): typed document, scope, history, migration | 업무 상태를 대화 옆에 저장할 후보. trace나 별도 status JSON을 업무 정본으로 쓰는 중복을 줄일 수 있다. |
| 하나의 commit에서 관련 상태 변경 | [Subagents and transactions](https://github.com/finnvoor/PiDurableKit/blob/a89d9091ed8f0d92b4e59a044b43f2b26d14b7ea/README.md#subagents-and-transactions): task·conversation·document 변경을 atomic commit으로 묶음 | 작업 생성과 관련 상태 갱신을 함께 저장하는 데 참고. 외부 메시지 전송까지 같은 트랜잭션이 되는 것은 아니다. |
| 저장 상태를 관찰하는 화면 | [SwiftUI](https://github.com/finnvoor/PiDurableKit/blob/a89d9091ed8f0d92b4e59a044b43f2b26d14b7ea/README.md#swiftui): `views()`, snapshot 및 event stream | 재접속 시 현재 상태를 다시 보여주는 운영 화면에 참고. 최신 view만 보관하는 스트림은 모든 알림을 빠짐없이 보내는 전달 큐가 아니다. |
| 기존 extension 체계 사용 | [Tools / JavaScript extensions](https://github.com/finnvoor/PiDurableKit/blob/a89d9091ed8f0d92b4e59a044b43f2b26d14b7ea/README.md#javascript-extensions): install/uninstall, conversation별 선택 | Gateway 플러그인과 Pi registry의 중복을 줄일 후보. 재시작 시 코드를 다시 등록해야 하며 저장 상태가 코드까지 저장하지는 않는다. |
| 단계별 checkpoint와 migration | [Tasks.swift:3–66](https://github.com/finnvoor/PiDurableKit/blob/a89d9091ed8f0d92b4e59a044b43f2b26d14b7ea/Sources/PiDurableKit/Tasks.swift#L3-L66) | 작업을 처음부터 다시 수행하지 않고 저장된 phase에서 이어갈 계약. 메모리상의 실행 위치를 그대로 복원하는 것은 아니다. |
| 소유 관계가 있는 하위 작업 | [Durable tasks](https://github.com/finnvoor/PiDurableKit/blob/a89d9091ed8f0d92b4e59a044b43f2b26d14b7ea/README.md#durable-tasks): child task, join, fail-fast | 취소 전파·하위 결과 결합의 참고 사례. 독립 사용자 요청들의 우선순위·전역 동시성 정책은 별도다. |

## 3. 복구 계약에서 중요한 구분

### 접수 중복과 외부 효과 중복

[Persistence and recovery](https://github.com/finnvoor/PiDurableKit/blob/a89d9091ed8f0d92b4e59a044b43f2b26d14b7ea/README.md#persistence-and-recovery)는 같은 `requestId`로 재제출하면 기존 submission을 찾는다고 설명한다. 이것은 **입력 접수의 중복 방지**이지 메신저 전송·파일 변경 등 외부 효과의 exactly-once 보장이 아니다.

[TaskType 주석](https://github.com/finnvoor/PiDurableKit/blob/a89d9091ed8f0d92b4e59a044b43f2b26d14b7ea/Sources/PiDurableKit/Tasks.swift#L38-L40)은 phase가 crash 뒤 다시 실행될 수 있으므로 commit까지 재실행 안전해야 한다고 명시한다. [TaskRun.memo](https://github.com/finnvoor/PiDurableKit/blob/a89d9091ed8f0d92b4e59a044b43f2b26d14b7ea/Sources/PiDurableKit/Tasks.swift#L238-L247)는 idempotency key 같은 값을 유지한다. 상대 서비스가 그 키를 처리하거나 실제 결과를 대조하는 로직까지 자동으로 생기지는 않는다.

[Tools 문서](https://github.com/finnvoor/PiDurableKit/blob/a89d9091ed8f0d92b4e59a044b43f2b26d14b7ea/README.md#tools)는 crash로 중단된 tool은 `replay: .safe`일 때만 다시 실행하고, 아니면 interrupted 오류를 모델에 전달한다고 설명한다. 이 계약은 이번에 장애 실험으로 재현하지 않았다.

### 입력 수용과 독립 대화 병행

follow-up은 나중에 처리할 입력이고 steer는 현재 실행 중인 일에 합류하는 입력이다. **입력을 받는다고 다른 화제에 즉시 독립적으로 응답하는 것은 아니다.** README의 subagent 예제도 부모 tool이 자식 완료를 기다리는 foreground 형태다. 따라서 이것만 복사하면 “초안 작성 중 일상 대화 계속” 요구가 충족된다고 볼 수 없다.

설계 시 foreground/background ownership와 대화 분리 여부를 비교해야 한다. 로컬 `node_modules/@earendil-works/pi-durable/README.md`의 `Abort and Subagents`에는 background anchor task와 완료 reporter 패턴이 설명돼 있어 추가 조사할 직접적인 후보다. 이 로컬 문서의 예제를 PiDurableKit에서 구현·검증한 사실로 섞지 않는다.

### task waiting과 사용자 답변 대기

[NextState.waiting](https://github.com/finnvoor/PiDurableKit/blob/a89d9091ed8f0d92b4e59a044b43f2b26d14b7ea/Sources/PiDurableKit/Tasks.swift#L140-L180)은 지정된 task들이 끝나기를 기다린다. 사용자에게 질문을 남기고, 답 없이 가능한 부분은 계속하고, 더 진행할 수 없을 때만 blocked가 되는 업무 정책과 같지 않다. 질문 ID·응답 연결·blocked 이유는 Gateway의 도메인 상태로 설계해야 한다.

### 기다림 취소와 작업 취소

[Concepts](https://github.com/finnvoor/PiDurableKit/blob/a89d9091ed8f0d92b4e59a044b43f2b26d14b7ea/README.md#concepts)는 wait의 취소가 work를 취소하지 않는다고 구분한다. [Conversation.abort](https://github.com/finnvoor/PiDurableKit/blob/a89d9091ed8f0d92b4e59a044b43f2b26d14b7ea/Sources/PiDurableKit/Conversation.swift#L110-L115)는 queued 입력 철회와 현재 work 중단, background 포함 옵션을 노출한다. 특정 맡긴 일만 취소할지는 소유 관계와 취소 대상으로 결정해야 한다.

Task abort handler는 terminal state를 commit해야 한다. README의 예제는 aborted로 종결할 뿐, 이미 전송한 메시지나 결제를 자동으로 되돌리지 않는다. 재시작 후 취소된 일을 다시 실행하지 않는지와 외부 효과 정리는 별도 검증 대상이다.

## 4. 현재 Gateway 요구에 대입

아래는 [확정된 사용자 경험](re0-memo.md#확정된-사용-이야기와-마일스톤)에 대한 분석이며 새 요구나 구현 승인이 아니다.

- **1st — 대화와 작업 하나의 병행:** Durable task/document/관찰 스트림이 상태 유지 기반의 후보가 된다. 독립 대화와 worker 실행의 ownership, background 완료 보고는 추가 설계가 필요하다.
- **질문·blocked·방향 변경:** 입력 큐·steer·문서 저장은 재료이며 질문 정책 그 자체는 아니다. 현재 작업 지시와 다른 화제를 구분할 책임이 남는다.
- **재시작·취소:** checkpoint·abort·같은 저장소 reopen이 가장 직접적인 참고 지점이다. 실제 worker 프로세스나 외부 실행 결과도 복구됐다는 뜻은 아니다.
- **2nd — 여러 작업의 병행:** child ownership와 task graph가 참고가 되지만, 독립 업무의 의존 관계·우선순위·동시성 한도는 기존처럼 미정이다.
- **Chord·Telemetry:** Chord는 번들 의존성 및 상태 관찰의 기반으로 드러난다. 이것이 Gateway의 직접 Chord 활용 경계를 결정하지는 않는다. 이번 조사로 Telemetry 요구의 충족을 확인하지 않았다.

[pi-chat 참고 조사](pi-chat-reference.md)는 worker 기동·VM·workspace·메신저 연결을 다루고, 이 사례는 그 안에서 실행하는 대화·작업의 저장 상태를 다룬다. 둘은 상호 보완적이지만 연결 완료 사례는 아니다. [Session.open 주석](https://github.com/finnvoor/PiDurableKit/blob/a89d9091ed8f0d92b4e59a044b43f2b26d14b7ea/Sources/PiDurableKit/Session.swift#L59)은 한 저장소를 동시에 쓰는 session/harness는 하나로 제한한다. 여러 worker가 같은 저장소를 각자 열어도 된다고 가정하지 않는다.

## 5. 검증 수준과 다음 확인 후보

[TaskTests.swift](https://github.com/finnvoor/PiDurableKit/blob/a89d9091ed8f0d92b4e59a044b43f2b26d14b7ea/Tests/PiDurableKitTests/TaskTests.swift)에는 phase 진행, child join/fail-fast, abort, SQLite reopen·migration 테스트가 있다. 특히 [284–321행](https://github.com/finnvoor/PiDurableKit/blob/a89d9091ed8f0d92b4e59a044b43f2b26d14b7ea/Tests/PiDurableKitTests/TaskTests.swift#L284-L321)은 `harness.close()` 후 다시 여는 테스트다. **정상 close/reopen 테스트를 강제 종료·전원 장애 검증으로 확대하지 않는다.**

조사 에이전트가 임시 checkout에서 `swift test`를 시도했으나 `TestingMacros` plugin을 찾지 못하는 컴파일 오류로 테스트 실행 전에 중단됐다. 따라서 실행 통과 근거는 없다. README의 CI·업데이트 workflow 설명은 참고하되 운영 안정성의 증명으로 삼지 않는다.

구현 범위 승인 뒤 유용한 검증 후보:

1. 작업 접수 후 프로세스를 강제 종료하고, 별도 프로세스에서 같은 저장소를 열어 기존 입력 ID·작업 ID·checkpoint를 대조한다.
2. 질문 대기와 취소 상태 각각에서 재시작해, 사용자 화면뿐 아니라 실제 worker의 실행 여부를 관찰한다.
3. 결과 전송 직후 로컬 완료 기록 전에 종료한다. 별도 수신 측 로그로 중복·누락을 확인한다. sender의 성공 플래그만으로 전달 성공을 판정하지 않는다.

현재 권고는 **호스트/코어 경계와 복구 패턴을 참고 자산으로 보존하는 것**이다. Swift 라이브러리 도입, worker 배치, Gateway 업무 상태 스키마는 별도 설계 결정으로 남긴다.
