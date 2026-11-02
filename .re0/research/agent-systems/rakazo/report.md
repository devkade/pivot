# Rakazo 아키텍처 조사 종합

## 커밋과 조사 범위

- 저장소: `elie222/rakazo`, 로컬 체크아웃 `/Users/devkade/src/lab/supervisor-bot/rakazo`
- 고정 커밋: `ee157300cf5ef2bfc1ae5fd7ba08ea7423a94e08`. 작업 전 `git rev-parse HEAD`가 이 값과 같음을 확인했다. 체크아웃은 수정하지 않았다.
- 입력: `slice-1.md`부터 `slice-6.md`, `architecture.md`. slice 내용은 주장으로만 다루었고, 아래에 남긴 주요 주장은 고정 SHA의 로컬 파일을 다시 열어 줄 범위를 맞춰 보았다.
- 근거 종류는 셋으로 나눈다. **문서 의도**(docs/주석), **도달 경로**(소스에서 따라간 호출), **테스트 단언**(읽은 테스트가 assert하는 것). 테스트는 읽기만 했고 실행하지 않았다. 빌드, 설치, 스크립트 실행도 하지 않았다.
- 재확인 중 slice 하나를 고쳤다. slice-6은 `isDevSecretAllowed`의 `NODE_ENV` 분기를 확인하지 않았다고 적었지만, 이 함수는 `RAKAZO_ALLOW_DEV_SECRETS=1`, `VITEST`가 `true`/`1`일 때, 그리고 `NODE_ENV`가 `development`/`test`일 때 true를 반환한다([`packages/core/src/secrets-guard.ts` `isDevSecretAllowed` L20-L25](https://github.com/elie222/rakazo/blob/ee157300cf5ef2bfc1ae5fd7ba08ea7423a94e08/packages/core/src/secrets-guard.ts#L20-L25)).

## 아키텍처 개요

```text
web / mobile / desktop / team chat webhook
  → apps/api (Hono + oRPC): message + Run row를 Postgres에 커밋
       └─ RunJobPublisher.enqueue: run.wakeAt 기록 + realtime 알림 (Graphile enqueue 아님)
  → apps/worker: RunWorkerHost (알림 구독 + 5초 스캔, interactive/background 레인)
       → RunExecutionHost (메모리 admission) → executor.continueRun
            ├─ Run claim: status=leased, leaseOwner, leaseFence+1, 5분 lease
            ├─ ComputerExecutionLease (computer, bot 단위 직렬화)
            ├─ PiAgentRuntime turn (+ subagent gate 4, depth 1)
            └─ SandboxProvider (docker supervisor / remote / desktop / none)
  → finalizeRun → realtime 알림 → 클라이언트 / outbound 전달
```

컴포넌트 표, compose 서비스, 의존 방향은 [./architecture.md](./architecture.md)에 있다. 여기서는 반복하지 않는다. 다이어그램은 interactive chat run의 기본 경로이며, Graphile은 `run.continue` 외 job과 legacy 전달에 남는다([`packages/adapters/src/run-wakeup.ts` `RunJobPublisher.enqueue` L26-L40](https://github.com/elie222/rakazo/blob/ee157300cf5ef2bfc1ae5fd7ba08ea7423a94e08/packages/adapters/src/run-wakeup.ts#L26-L40)).

## 용어 구분

| 용어 | 이 저장소에서의 의미 | 혼동하면 안 되는 것 |
|---|---|---|
| gateway | 이 저장소에 이 이름의 구성요소는 inspected paths에서 확인되지 않음. 대응물은 `apps/api` HTTP 서버와 team chat bridge | 별도 장기 gateway 프로세스 |
| agent / bot | `Bot` 행이 실행 주체. run, steering, computer lease가 `botId`로 묶인다 | OS 프로세스 |
| profile | 프로세스 profile 개념은 inspected paths에서 확인되지 않음. 격리 단위는 Space와 sandbox provider | 다중 인스턴스 config root |
| session / thread | `Thread`가 메시지·이벤트·run을 묶는 대화 단위 | 실행 중 프로세스 |
| task / run | `Run` 행이 영속 실행 단위, 상태 전이 표로 고정 | Graphile job |
| lane | `RunWorkerHost`의 interactive/background 스캔 레인 | 동시성 상한 |
| subagent | `PiAgentRuntime` 안에서 도는 하위 agent, run당 4개, 중첩 불가 | 별도 run 또는 bot |
| supervisor | `infra/sandboxes/supervisor`: dockerode로 computer 컨테이너를 관리하는 HTTP 서비스 | 위임 결과를 판정하는 coordinator |

전이 표: [`packages/core/src/run-state.ts` `allowed` L50-L59](https://github.com/elie222/rakazo/blob/ee157300cf5ef2bfc1ae5fd7ba08ea7423a94e08/packages/core/src/run-state.ts#L50-L59). subagent 상한: [`packages/adapters/src/pi-runtime-subagent.ts` `MAX_PARALLEL_SUBAGENTS, executeSubagent` L30-L38](https://github.com/elie222/rakazo/blob/ee157300cf5ef2bfc1ae5fd7ba08ea7423a94e08/packages/adapters/src/pi-runtime-subagent.ts#L30-L38).

## 상태/자원 소유권

| 자원/상태 | 소유자·저장 위치 | 한계 |
|---|---|---|
| run 실행 상태 | Postgres `runs` 행의 status, wakeAt, lease 컬럼 | 5분 lease는 코드 상수일 뿐, 복구 지연 보장이 아님 |
| run 소유권 | executor claim의 `updateMany`(leaseOwner, leaseFence) | claim where는 fence를 비교하지 않고 status와 checkpoint만 본다 |
| 모델 스트림 개방 | `mayOpenModelStream`: running, owner, fence, aborted를 모두 확인 | 모든 쓰기 경로를 덮는지는 확인하지 않음 |
| computer 사용 | `ComputerExecutionLease` (computer, bot) unique 행 | 실제 경합 결과는 실행으로 확인하지 않음 |
| 진행 중 run Promise, admission | `RunExecutionHost` 프로세스 메모리 | 재시작하면 사라지고 DB 스캔이 복구 |
| 자격증명 원문 | `EncryptedSecretStore`, DB에는 `secretId` 참조 | 키 순환 경로 미검토 |

근거: [`packages/adapters/src/executor.ts` `continueRun claim` L224-L249](https://github.com/elie222/rakazo/blob/ee157300cf5ef2bfc1ae5fd7ba08ea7423a94e08/packages/adapters/src/executor.ts#L224-L249), [`packages/adapters/src/takeover-resume.ts` `continueRunClaimFence` L60-L65](https://github.com/elie222/rakazo/blob/ee157300cf5ef2bfc1ae5fd7ba08ea7423a94e08/packages/adapters/src/takeover-resume.ts#L60-L65), [`packages/adapters/src/run-lifecycle.ts` `mayOpenModelStream` L155-L165](https://github.com/elie222/rakazo/blob/ee157300cf5ef2bfc1ae5fd7ba08ea7423a94e08/packages/adapters/src/run-lifecycle.ts#L155-L165), [`packages/adapters/src/executor.ts` `acquireComputerExecutionLease, requeueComputerRun` L298-L319](https://github.com/elie222/rakazo/blob/ee157300cf5ef2bfc1ae5fd7ba08ea7423a94e08/packages/adapters/src/executor.ts#L298-L319).

## 실제 흐름: inbound → agent/task → reply

1. **채팅 메시지 → run 실행.** `enqueue`는 RESUMABLE run의 `wakeAt`을 쓰고 알림을 보낸다. 알림 실패는 로그만 남긴다([`packages/adapters/src/run-wakeup.ts` `enqueue` L26-L40](https://github.com/elie222/rakazo/blob/ee157300cf5ef2bfc1ae5fd7ba08ea7423a94e08/packages/adapters/src/run-wakeup.ts#L26-L40)). `scanLane`이 queued, 만료된 leased/running, wakeAt이 지난 waiting 행을 고르고, 다른 run이 live computer lease를 쥔 행은 건너뛰며, 최대 4개 claim 워커로 `dispatch`한다([`packages/adapters/src/run-wakeup.ts` `scanLane, dispatch` L213-L281](https://github.com/elie222/rakazo/blob/ee157300cf5ef2bfc1ae5fd7ba08ea7423a94e08/packages/adapters/src/run-wakeup.ts#L213-L281)). admission이 거절하면 행은 그대로 남는다(`waitForCapacity: false`). 이어서 executor가 claim한다([`packages/adapters/src/executor.ts` `continueRun` L224-L249](https://github.com/elie222/rakazo/blob/ee157300cf5ef2bfc1ae5fd7ba08ea7423a94e08/packages/adapters/src/executor.ts#L224-L249)). 문서 의도도 같다([`docs/run-execution.md` `Run dispatch` L3-L13](https://github.com/elie222/rakazo/blob/ee157300cf5ef2bfc1ae5fd7ba08ea7423a94e08/docs/run-execution.md#L3-L13)).
2. **사용자 stop.** `stopThreadRuns`가 thread 행을 `FOR UPDATE`로 잠그고 활성 run을 `cancelled`로 쓴 뒤 steering을 지운다([`apps/api/src/thread-target.ts` `stopThreadRuns` L1431-L1448](https://github.com/elie222/rakazo/blob/ee157300cf5ef2bfc1ae5fd7ba08ea7423a94e08/apps/api/src/thread-target.ts#L1431-L1448)). worker 쪽 중단은 협력형이다. turn 루프가 이벤트마다 lease 유효성과 `runLeaseLost`를 확인한다([`packages/adapters/src/run-turn.ts` `event loop` L123-L127](https://github.com/elie222/rakazo/blob/ee157300cf5ef2bfc1ae5fd7ba08ea7423a94e08/packages/adapters/src/run-turn.ts#L123-L127)). 이벤트가 없는 구간의 감지 지연은 slice-1의 추론이고 확인 실행은 없다.
3. **위임: subagent.** `executeSubagent`는 `depth > 0`이면 거부하고 run마다 만든 gate(4)를 획득한다([`packages/adapters/src/pi-runtime-subagent.ts` `executeSubagent` L30-L38](https://github.com/elie222/rakazo/blob/ee157300cf5ef2bfc1ae5fd7ba08ea7423a94e08/packages/adapters/src/pi-runtime-subagent.ts#L30-L38), [`packages/adapters/src/pi-runtime.ts` `createGate` L254-L254](https://github.com/elie222/rakazo/blob/ee157300cf5ef2bfc1ae5fd7ba08ea7423a94e08/packages/adapters/src/pi-runtime.ts#L254-L254)). gate는 프로세스 전역이 아니라 run 단위다.
4. **위임: agent 연결 수락.** `connections.respond`가 트랜잭션 안에서 `crossSpaceCommunicationAllowed`를 다시 확인하고, `pending`일 때만 approved/declined로 바꾼다. 0건이면 revoke와의 경합으로 보고 NOT_FOUND를 던진다. 거절은 요청자 알림 없이 반환한다([`apps/api/src/routes/messaging.ts` `connections.respond` L243-L266](https://github.com/elie222/rakazo/blob/ee157300cf5ef2bfc1ae5fd7ba08ea7423a94e08/apps/api/src/routes/messaging.ts#L243-L266)).

## Supervisor와 acceptance criteria: 문서 의도 vs reachable path

- 이 저장소의 "supervisor"는 `infra/sandboxes/supervisor`의 컨테이너 관리 서비스다. 위임 결과를 판정하는 supervisor agent는 inspected paths에서 확인되지 않음.
- "acceptance"를 `apps`, `packages`, `docs`에서 grep한 결과는 문서 쪽 검증 계획(`docs/agent-verification.md`, `docs/context-and-evals-tasks.md`의 "Acceptance:" 항목)과 UI 주석이었다. 이것은 **문서 의도**다. 런타임에서 acceptance criteria를 기계적으로 판정하는 경로는 inspected paths에서 확인되지 않음.
- 도달 경로로 확인한 "수락"은 agent 연결과 채널 초대의 상태 전이뿐이다. 채널 초대 경로(`channels.respond`)에는 교차 공간 재검사가 보이지 않았다. 초대 생성 쪽 검사는 읽지 않았으므로 없다고 단정하지 않는다.
- 테스트 단언: `router-messaging.test.ts`는 승인과 요청자 쪽 거부를 L590-L625에서, revoke 경합을 L845-L879에서 mock 상태 모델로 단언한다([`apps/api/src/router-messaging.test.ts` `connections respond tests` L590-L625](https://github.com/elie222/rakazo/blob/ee157300cf5ef2bfc1ae5fd7ba08ea7423a94e08/apps/api/src/router-messaging.test.ts#L590-L625), [`apps/api/src/router-messaging.test.ts` `status-write races` L845-L879](https://github.com/elie222/rakazo/blob/ee157300cf5ef2bfc1ae5fd7ba08ea7423a94e08/apps/api/src/router-messaging.test.ts#L845-L879)). mock 순서를 검증할 뿐 실제 DB 잠금을 증명하지 않는다.

## Plugin/integration/executor 경계

- 슬롯 레지스트리: `AdapterRegistry`가 slot 문자열로 어댑터를 저장하고 없으면 throw한다([`packages/adapter-kit/src/registry.ts` `AdapterRegistry` L4-L18](https://github.com/elie222/rakazo/blob/ee157300cf5ef2bfc1ae5fd7ba08ea7423a94e08/packages/adapter-kit/src/registry.ts#L4-L18)). 실제 어느 slot이 등록되는지는 미검토.
- 실행 의존성은 `ExecutorDeps` 한 객체로 주입된다(runtime, sandbox, messaging, mcpStdio, cloudAgent)([`packages/adapters/src/executor-deps.ts` `ExecutorDeps` L28-L77](https://github.com/elie222/rakazo/blob/ee157300cf5ef2bfc1ae5fd7ba08ea7423a94e08/packages/adapters/src/executor-deps.ts#L28-L77)).
- MCP stdio는 정책(enabled + 빈 allowlist 아님)과 실행 직전 allowlist 재확인의 두 겹이다([`packages/adapters/src/mcp-transport.ts` `mcpStdioRefusal, stdioParams` L275-L292](https://github.com/elie222/rakazo/blob/ee157300cf5ef2bfc1ae5fd7ba08ea7423a94e08/packages/adapters/src/mcp-transport.ts#L275-L292)). 보안 보장으로 읽지 않는다.
- Codex app server, Claude Code, ACP CLI 같은 외부 executor 실행기 코드는 inspected paths에서 확인되지 않음. Codex는 모델 provider 카탈로그 테스트로만 보였다.

## Profiles, isolation, 자원

- sandbox 선택은 `SANDBOX_PROVIDER` 문자열 switch다. 원격 provider 키가 없으면 실패하지 않고 `NoneSandboxProvider`로 떨어진다([`packages/adapters/src/sandbox-factory.ts` `missingRemoteKey, createSandboxProvider` L47-L56](https://github.com/elie222/rakazo/blob/ee157300cf5ef2bfc1ae5fd7ba08ea7423a94e08/packages/adapters/src/sandbox-factory.ts#L47-L56)). none은 실행을 거부할 뿐 격리 보장이 아니다.
- `desktop` provider는 명령을 호스트 OS 사용자로 직접 실행한다. Electron 또는 `NODE_ENV` development/test에서만 허용된다([`packages/adapters/src/desktop-sandbox.ts` `assertHostCommandsAllowed` L56-L69](https://github.com/elie222/rakazo/blob/ee157300cf5ef2bfc1ae5fd7ba08ea7423a94e08/packages/adapters/src/desktop-sandbox.ts#L56-L69)).
- docker supervisor 토큰은 전용 비밀이어야 하고 다른 비밀과 겹치면 실패한다. 개발 placeholder는 `isDevSecretAllowed`일 때만 쓴다([`packages/core/src/secrets-guard.ts` `resolveSupervisorToken` L96-L105](https://github.com/elie222/rakazo/blob/ee157300cf5ef2bfc1ae5fd7ba08ea7423a94e08/packages/core/src/secrets-guard.ts#L96-L105)).
- 동시 run 수에는 상한이 없다. admission은 가용 물리 메모리와 V8 heap 여유를 `ATTACHMENT_MAX_BYTES * 4`와 비교한다([`packages/adapters/src/run-execution.ts` `admissionMemory` L6-L34](https://github.com/elie222/rakazo/blob/ee157300cf5ef2bfc1ae5fd7ba08ea7423a94e08/packages/adapters/src/run-execution.ts#L6-L34), [`docs/run-execution.md` `admission` L81-L88](https://github.com/elie222/rakazo/blob/ee157300cf5ef2bfc1ae5fd7ba08ea7423a94e08/docs/run-execution.md#L81-L88)). RAM 사용량은 측정하지 않았으므로 어떤 메모리 보장도 하지 않는다.

## Recovery와 observability

- **worker crash:** 스캔과 claim이 같은 `leaseExpiresAt <= now` 조건으로 만료 run을 다시 집는다. claim은 fence를 올리고 `checkpoint`를 지운다([`packages/adapters/src/executor.ts` `claim where/data` L231-L247](https://github.com/elie222/rakazo/blob/ee157300cf5ef2bfc1ae5fd7ba08ea7423a94e08/packages/adapters/src/executor.ts#L231-L247)).
- **worker SIGTERM:** `shutdown.abort()`를 호출하지만([`apps/worker/src/index.ts` `stop` L356-L361](https://github.com/elie222/rakazo/blob/ee157300cf5ef2bfc1ae5fd7ba08ea7423a94e08/apps/worker/src/index.ts#L356-L361)), slice-1에 따르면 worker의 `createRunExecutor`에는 `shutdownSignal`이 없어 run을 abort하지 않고 drain한다. 반면 executor는 `deps.shutdownSignal`이 있으면 run을 abort한다([`packages/adapters/src/executor.ts` `onShutdown` L489-L494](https://github.com/elie222/rakazo/blob/ee157300cf5ef2bfc1ae5fd7ba08ea7423a94e08/packages/adapters/src/executor.ts#L489-L494)). API `stop()`도 `shutdown.abort()`를 먼저 부르지만([`apps/api/src/app.ts` `stop` L1326-L1331](https://github.com/elie222/rakazo/blob/ee157300cf5ef2bfc1ae5fd7ba08ea7423a94e08/apps/api/src/app.ts#L1326-L1331)), API에서 run이 실행되는 경로는 `inMemoryJobs`일 때만 확인했다([`apps/api/src/app.ts` `inMemoryJobs.start` L653-L655](https://github.com/elie222/rakazo/blob/ee157300cf5ef2bfc1ae5fd7ba08ea7423a94e08/apps/api/src/app.ts#L653-L655)).
- **terminal 정산:** `expireStuckRun`은 오래된 queued run이나 사람 대기 run만 `cancelled`로 바꾸고 `error`에 status line을 넣는다([`packages/db/src/expire-stuck-run.ts` `expireStuckRun` L29-L61](https://github.com/elie222/rakazo/blob/ee157300cf5ef2bfc1ae5fd7ba08ea7423a94e08/packages/db/src/expire-stuck-run.ts#L29-L61)). 실행 중 crash된 run을 failed로 바꾸는 별도 경로는 inspected paths에서 확인되지 않음. 그런 run은 lease 만료 재claim으로 처리된다.
- **team chat 전달:** 만료된 delivering 행에 handle이 없으면 재전송하지 않고 `delivered` + `unconfirmed`로 정산한다. 주석은 "Prefer a lost reply over a duplicate post"다([`apps/api/src/team-chat-bridge.ts` `delivery lease expiry` L1524-L1540](https://github.com/elie222/rakazo/blob/ee157300cf5ef2bfc1ae5fd7ba08ea7423a94e08/apps/api/src/team-chat-bridge.ts#L1524-L1540)).
- **observability:** 로거 flush에는 2초 timeout 옵션이 있고([`apps/worker/src/index.ts` `logger.flush` L375-L375](https://github.com/elie222/rakazo/blob/ee157300cf5ef2bfc1ae5fd7ba08ea7423a94e08/apps/worker/src/index.ts#L375-L375)), 텔레메트리는 OTEL endpoint가 있을 때만 켜지며 초기화 실패 시 `work()`로 폴백한다([`packages/adapters/src/pi-telemetry.ts` `telemetry init` L9-L35](https://github.com/elie222/rakazo/blob/ee157300cf5ef2bfc1ae5fd7ba08ea7423a94e08/packages/adapters/src/pi-telemetry.ts#L9-L35)). flush의 경쟁 구현은 읽지 않았다. redaction 본문은 미검토.

## 비교 렌즈

순위가 아니라 다른 시스템과 볼 때 쓸 축이다.

- **내구성 모델:** OpenClaw류의 프로세스 내 lease/receipt와 달리 Rakazo는 run 상태를 Postgres 행에 두고 알림을 힌트로만 쓴다. 대가는 DB 의존과 최대 5초 스캔 주기다.
- **위임:** subagent는 run 내부 기능(4개, depth 1)이고 agent 간 협업은 연결 승인과 메시징으로 이루어진다. 결과를 판정하는 supervisor 역할은 코드 경로에서 보이지 않는다.
- **격리:** 격리 단위는 Space와 sandbox provider다. 프로세스 profile로 인스턴스를 나누는 모델이 아니다.
- **실패 선택:** 중복보다 유실을 택하는 전달, 대기 대신 행을 남기는 admission처럼 "다시 발견 가능한 행"을 우선하는 방향이 일관된다.

## 테스트: 읽은 것과 실행한 것

실행한 테스트는 없다. 아래는 읽은 단언이다.

- `run-wakeup.test.ts`: 중복 enqueue가 핸들러를 한 번만 부르고 Graphile `enqueue`를 부르지 않으며, `stop()`이 실행 중 핸들러가 풀리기 전에 끝나지 않는다([`packages/adapters/src/run-wakeup.test.ts` `drains long executions` L317-L348](https://github.com/elie222/rakazo/blob/ee157300cf5ef2bfc1ae5fd7ba08ea7423a94e08/packages/adapters/src/run-wakeup.test.ts#L317-L348)). fake 기반이며 실제 crash를 재현하지 않는다.
- `takeover-resume.test.ts`: `continueRunClaimFence`가 status와 checkpoint만 돌려준다고 단언한다([`packages/adapters/src/takeover-resume.test.ts` `continueRunClaimFence test` L75-L82](https://github.com/elie222/rakazo/blob/ee157300cf5ef2bfc1ae5fd7ba08ea7423a94e08/packages/adapters/src/takeover-resume.test.ts#L75-L82)).
- `expire-stuck-run.test.ts`: mock transaction에서 cancelled 전이와 status line([`packages/db/src/expire-stuck-run.test.ts` `expireStuckRun tests` L114-L135](https://github.com/elie222/rakazo/blob/ee157300cf5ef2bfc1ae5fd7ba08ea7423a94e08/packages/db/src/expire-stuck-run.test.ts#L114-L135)).
- `sandbox-factory.test.ts`: 키 누락 시 `none` 폴백, 알 수 없는 kind throw([`packages/adapters/src/sandbox-factory.test.ts` `createSandboxProvider tests` L15-L70](https://github.com/elie222/rakazo/blob/ee157300cf5ef2bfc1ae5fd7ba08ea7423a94e08/packages/adapters/src/sandbox-factory.test.ts#L15-L70)).
- `*.postgres.test.ts` 계열은 `VERIFY_DATABASE=1` 환경에서만 도는 것으로 읽었고 본문 다수는 이름만 확인했다. 프로세스 kill 중간 상태를 재현하는 테스트는 inspected test files에서 확인되지 않음.

## 검색 범위 및 미검토 범위

- 검색: `git ls-files`, `git grep`(`acceptance`, `supervis`, `delegat`, `createSandboxProvider(`, `mcpStdioRefusal`)과 slice가 인용한 파일의 해당 줄.
- 미검토: `executor.ts` 520-1300 본문, `finalizeRunOnce`, outbox 소비자, `infra/sandboxes/supervisor` 실행 본문, `apps/desktop`/`mobile`/`web`, routine 스케줄링, plugin catalog/marketplace, `AgentRuntime` 인터페이스 정의 위치.
- 이 범위 밖의 동작은 판정하지 않는다.

## 증거 원장

| claim | evidence link | evidence kind | limit |
|---|---|---|---|
| API는 agent 실행을 Graphile에 enqueue하지 않는다 | [`docs/run-execution.md` `Run dispatch` L3-L13](https://github.com/elie222/rakazo/blob/ee157300cf5ef2bfc1ae5fd7ba08ea7423a94e08/docs/run-execution.md#L3-L13), [`packages/adapters/src/run-wakeup.ts` `enqueue` L26-L40](https://github.com/elie222/rakazo/blob/ee157300cf5ef2bfc1ae5fd7ba08ea7423a94e08/packages/adapters/src/run-wakeup.ts#L26-L40) | 문서 의도 + 도달 경로 | `run.continue`에 한정 |
| 알림 유실은 주기 스캔이 복구 | [`packages/adapters/src/run-wakeup.ts` `comment` L36-L36](https://github.com/elie222/rakazo/blob/ee157300cf5ef2bfc1ae5fd7ba08ea7423a94e08/packages/adapters/src/run-wakeup.ts#L36-L36) | 문서 의도(주석) | 스캔 주기 보장 아님 |
| 만료 lease는 다른 worker가 재claim | [`packages/adapters/src/executor.ts` `claim` L231-L247](https://github.com/elie222/rakazo/blob/ee157300cf5ef2bfc1ae5fd7ba08ea7423a94e08/packages/adapters/src/executor.ts#L231-L247) | 도달 경로 | 경합 실행 없음 |
| claim where는 fence를 비교하지 않음 | [`packages/adapters/src/takeover-resume.ts` `continueRunClaimFence` L60-L65](https://github.com/elie222/rakazo/blob/ee157300cf5ef2bfc1ae5fd7ba08ea7423a94e08/packages/adapters/src/takeover-resume.ts#L60-L65) | 도달 경로 + 테스트 단언 | `run` 읽기 시점 미확인 |
| 모델 스트림은 owner·fence 일치 시에만 | [`packages/adapters/src/run-lifecycle.ts` `mayOpenModelStream` L155-L165](https://github.com/elie222/rakazo/blob/ee157300cf5ef2bfc1ae5fd7ba08ea7423a94e08/packages/adapters/src/run-lifecycle.ts#L155-L165) | 도달 경로 | 도구 쓰기 경로 전체는 미확인 |
| claim 병렬 4, run 수 상한 없음 | [`packages/adapters/src/run-wakeup.ts` `claim pool` L271-L281](https://github.com/elie222/rakazo/blob/ee157300cf5ef2bfc1ae5fd7ba08ea7423a94e08/packages/adapters/src/run-wakeup.ts#L271-L281), [`docs/run-execution.md` `admission` L81-L88](https://github.com/elie222/rakazo/blob/ee157300cf5ef2bfc1ae5fd7ba08ea7423a94e08/docs/run-execution.md#L81-L88) | 도달 경로 + 문서 | 성능 주장 아님 |
| subagent 4개, 중첩 불가 | [`packages/adapters/src/pi-runtime-subagent.ts` `executeSubagent` L30-L38](https://github.com/elie222/rakazo/blob/ee157300cf5ef2bfc1ae5fd7ba08ea7423a94e08/packages/adapters/src/pi-runtime-subagent.ts#L30-L38) | 도달 경로 | run 단위 gate |
| 연결 수락은 pending 조건부 쓰기 | [`apps/api/src/routes/messaging.ts` `updateMany` L255-L262](https://github.com/elie222/rakazo/blob/ee157300cf5ef2bfc1ae5fd7ba08ea7423a94e08/apps/api/src/routes/messaging.ts#L255-L262) | 도달 경로 | 격리 수준 미검증 |
| stuck 정산은 queued/human wait만 | [`packages/db/src/expire-stuck-run.ts` `expireStuckRun` L29-L61](https://github.com/elie222/rakazo/blob/ee157300cf5ef2bfc1ae5fd7ba08ea7423a94e08/packages/db/src/expire-stuck-run.ts#L29-L61) | 문서(주석) + 도달 경로 | 호출 주기 미검토 |
| 전달 lease 만료 시 재전송하지 않음 | [`apps/api/src/team-chat-bridge.ts` `delivery expiry` L1524-L1540](https://github.com/elie222/rakazo/blob/ee157300cf5ef2bfc1ae5fd7ba08ea7423a94e08/apps/api/src/team-chat-bridge.ts#L1524-L1540) | 도달 경로 | provider 도달 여부 불명 |
| desktop provider는 개발/Electron 한정 | [`packages/adapters/src/desktop-sandbox.ts` `assertHostCommandsAllowed` L56-L69](https://github.com/elie222/rakazo/blob/ee157300cf5ef2bfc1ae5fd7ba08ea7423a94e08/packages/adapters/src/desktop-sandbox.ts#L56-L69) | 문서(주석) + 도달 경로 | 권한 제한 아님 |
| 원격 키 누락 시 none 폴백 | [`packages/adapters/src/sandbox-factory.ts` `missingRemoteKey` L47-L54](https://github.com/elie222/rakazo/blob/ee157300cf5ef2bfc1ae5fd7ba08ea7423a94e08/packages/adapters/src/sandbox-factory.ts#L47-L54) | 도달 경로 + 테스트 단언 | 상위 처리 미확인 |

## 독립 검증이 특히 필요한 5개 주장

1. **worker SIGTERM은 실행 중 run을 abort하지 않고 drain한다.** `apps/worker/src/index.ts`의 `createRunExecutor` 인자에 `shutdownSignal`이 없다는 것은 slice-1의 grep 결과이고, 이 보고서는 executor 쪽 abort 연결(L489-L494)만 직접 확인했다.
2. **claim where가 leaseFence를 비교하지 않아도 안전하다.** claim where는 status와 checkpoint만 비교한다. 종료 쓰기([`packages/db/src/events.ts` `finalizeRun 종료 쓰기` L1690-L1706](https://github.com/elie222/rakazo/blob/ee157300cf5ef2bfc1ae5fd7ba08ea7423a94e08/packages/db/src/events.ts#L1690-L1706))와 waiting_input 전이([`packages/db/src/events.ts` `waiting_input 쓰기` L1240-L1258](https://github.com/elie222/rakazo/blob/ee157300cf5ef2bfc1ae5fd7ba08ea7423a94e08/packages/db/src/events.ts#L1240-L1258))는 where에서 `leaseOwner`와 `leaseFence`를 함께 비교하지만, `assertRunCanWriteHistory`는 run 존재와 cancelled 여부만 본다([`packages/db/src/messages.ts` `assertRunCanWriteHistory` L112-L129](https://github.com/elie222/rakazo/blob/ee157300cf5ef2bfc1ae5fd7ba08ea7423a94e08/packages/db/src/messages.ts#L112-L129)). 도구 효과 경로를 포함한 stale worker의 다른 쓰기가 모두 막히는지는 확인하지 않았다.
3. **실행 중 crash된 run은 lease 만료 재claim으로만 정산된다.** failed/lost로 바꾸는 별도 경로는 inspected paths에서 확인되지 않았을 뿐이다.
4. **연결 수락과 revoke는 interleave하지 않는다.** 주석, `crossSpaceCommunicationAllowed`의 bots 행 `FOR NO KEY UPDATE` 잠금([`packages/db/src/cross-space-communication.ts` `crossSpaceCommunicationAllowed` L4-L26](https://github.com/elie222/rakazo/blob/ee157300cf5ef2bfc1ae5fd7ba08ea7423a94e08/packages/db/src/cross-space-communication.ts#L4-L26)), pending 조건부 `updateMany`, mock 테스트에 근거한다. 실제 Postgres 격리 수준에서의 동작은 실행으로 검증되지 않았다.
5. **런타임 acceptance criteria 판정 경로가 없다.** grep 기반의 부정 주장이며, `docs/context-and-evals-tasks.md`의 Acceptance 항목이 eval 하네스(`packages/testkit`)에서 구현되는지는 확인하지 않았다.

## 독립 검증 반영

[verification.md](./verification.md)의 **반박**·**한정** 행을 각각 고정 SHA 체크아웃에서 다시 열어 확인했다. 이 파일에 해당하는 행은 아래 6건이며 검증자의 지적이 모두 맞았다(유지+근거 0건). 이 표의 조치는 본문 해당 문장을 제자리에서 고친 것이다.

| 주장 | 판정 | 조치 | 근거 |
|---|---|---|---|
| 5개 주장 2번: claim where가 `leaseFence`를 비교하지 않아도 안전하다 | 한정 | 한정: claim where는 status/checkpoint만 비교한다는 점을 유지하고, 종료 쓰기와 waiting_input 전이가 owner와 fence를 where에서 비교함을 추가했다. `assertRunCanWriteHistory`는 run 존재와 cancelled만 본다는 것과 도구 효과 경로 미확인을 명시했다 | [`packages/db/src/events.ts` `finalizeRun 종료 쓰기` L1690-L1706](https://github.com/elie222/rakazo/blob/ee157300cf5ef2bfc1ae5fd7ba08ea7423a94e08/packages/db/src/events.ts#L1690-L1706), [`packages/db/src/events.ts` `waiting_input 쓰기` L1240-L1258](https://github.com/elie222/rakazo/blob/ee157300cf5ef2bfc1ae5fd7ba08ea7423a94e08/packages/db/src/events.ts#L1240-L1258), [`packages/db/src/messages.ts` `assertRunCanWriteHistory` L112-L129](https://github.com/elie222/rakazo/blob/ee157300cf5ef2bfc1ae5fd7ba08ea7423a94e08/packages/db/src/messages.ts#L112-L129) |
| 5개 주장 4번: 연결 수락과 revoke는 interleave하지 않는다 | 한정 | 한정: bots 행 `FOR NO KEY UPDATE` 잠금을 근거에 추가하고, 실제 Postgres 격리 수준 동작은 실행 검증이 없다고 한정했다. 미검토 범위에서 `crossSpaceCommunicationAllowed` 본문(과 이번에 읽은 `assertRunCanWriteHistory` 본문)을 뺐다 | [`packages/db/src/cross-space-communication.ts` `crossSpaceCommunicationAllowed` L4-L26](https://github.com/elie222/rakazo/blob/ee157300cf5ef2bfc1ae5fd7ba08ea7423a94e08/packages/db/src/cross-space-communication.ts#L4-L26) |
| 개요: `isDevSecretAllowed`는 `development`/`test`에서도 true를 반환한다 | 한정 | 한정: `RAKAZO_ALLOW_DEV_SECRETS=1`, `VITEST`가 `true`/`1`인 경우를 서술에 추가했다 | [`packages/core/src/secrets-guard.ts` `isDevSecretAllowed` L20-L25](https://github.com/elie222/rakazo/blob/ee157300cf5ef2bfc1ae5fd7ba08ea7423a94e08/packages/core/src/secrets-guard.ts#L20-L25) |
| `expire-stuck-run.test.ts`가 cancelled 전이와 status line을 단언한다 | 한정 | 수정: 링크 범위를 L100-L130에서 테스트 본문이 시작하는 L114-L135로 바꿨다(L100-L113은 mock 헬퍼) | [`packages/db/src/expire-stuck-run.test.ts` `expireStuckRun tests` L114-L135](https://github.com/elie222/rakazo/blob/ee157300cf5ef2bfc1ae5fd7ba08ea7423a94e08/packages/db/src/expire-stuck-run.test.ts#L114-L135) |
| `router-messaging.test.ts`가 승인, 요청자 쪽 거부, revoke 경합을 단언한다 | 한정 | 수정: 승인/요청자 거부(L590-L625)와 revoke 경합(L845-L879)을 별개 링크로 분리했다 | [`apps/api/src/router-messaging.test.ts` `connections respond tests` L590-L625](https://github.com/elie222/rakazo/blob/ee157300cf5ef2bfc1ae5fd7ba08ea7423a94e08/apps/api/src/router-messaging.test.ts#L590-L625), [`apps/api/src/router-messaging.test.ts` `status-write races` L845-L879](https://github.com/elie222/rakazo/blob/ee157300cf5ef2bfc1ae5fd7ba08ea7423a94e08/apps/api/src/router-messaging.test.ts#L845-L879) |
| observability: 로거 flush는 2초와 경쟁하고 텔레메트리는 opt-in이며 실패해도 실행을 막지 않는다 | 한정 | 한정: flush는 2초 timeout 옵션만 확인했고 경쟁 구현은 읽지 않았다고 고쳤다. opt-in(OTEL endpoint)과 실패 시 `work()` 폴백은 유지했다 | [`apps/worker/src/index.ts` `logger.flush` L375-L375](https://github.com/elie222/rakazo/blob/ee157300cf5ef2bfc1ae5fd7ba08ea7423a94e08/apps/worker/src/index.ts#L375-L375), [`packages/adapters/src/pi-telemetry.ts` `telemetry init` L9-L35](https://github.com/elie222/rakazo/blob/ee157300cf5ef2bfc1ae5fd7ba08ea7423a94e08/packages/adapters/src/pi-telemetry.ts#L9-L35) |

미해결(판정하지 않고 열어 둠):

- 용어표의 `profile` 개념 부재와 격리 단위(Space, sandbox provider) 서술은 코드로 검증되지 않았다(verification.md C).
- stale worker의 도구 효과 쓰기가 fence로 막히는지는 `assertRunCanWriteHistory` 외 쓰기 경로 전체를 읽지 않아 열려 있다.
- 연결 수락과 revoke의 실제 Postgres 동작은 실행 없이 판정할 수 없다. `FOR NO KEY UPDATE`와 mock 테스트까지만 읽었다.
- acceptance grep 히트 중 읽지 않은 4개(`docs/agent-verification.md`, `docs/context-and-evals-tasks.md`, `cloud-agent.postgres.test.ts`, `computer-use.e2e.test.ts`)는 열려 있다.
- 이벤트가 없는 구간에서 협력형 stop의 감지 지연, 로거 flush 경쟁 구현, 텔레메트리 redaction은 읽지 않았다.
- `*.postgres.test.ts` 계열과 모든 테스트는 읽기만 했고 실행 결과는 없다.
