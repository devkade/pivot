# OpenBot slice 1 — runtime-lifecycle-concurrency

- 대상: nightly-labs/openbot, 고정 커밋 5a3d08067ccda426ca16b05830ba5030f1555110
- 범위: 프로세스 수명 주기(시작, 종료 신호, 정리 순서)와 동시성 원시 요소(락, 큐, 취소)
- 제약: 읽기 전용. 설치, 빌드, 테스트 실행 없음. 외부 자료 미사용.

## 책임 지도와 핵심 소유권

- 데스크톱 메인 프로세스: `src/main/index.ts`가 종료 플래그(`shutdownStarted`, `quitStarted`)와 종료 이벤트를 소유한다. [index.ts:300-309](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/main/index.ts#L300-L309)
- 서비스 구성과 정리 등록: `createApplicationServices`가 단계를 만들면서 정리 단계를 등록한다. [application-services.ts:59-61](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/main/application-services.ts#L59-L61)
- 정리 순서 표: 순서 번호로 선언하며 생성 순서의 역순이 아니다. [application-services.ts:384-400](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/main/application-services.ts#L384-L400)
- 정리 실행기: `TeardownRegistry`가 단계를 정렬하고 단계마다 시간 제한(기본 10초)을 둔다. [teardown-registry.ts:1-151](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/main/teardown-registry.ts#L1-L151)
- 강제 종료 감시: `exit-watchdog.ts`가 종료 후 남은 파일 요청이 있으면 10초 뒤 SIGKILL을 보낸다. [exit-watchdog.ts:1-50](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/main/exit-watchdog.ts#L1-L50)
- 서버 모드 종료: `remote/api/src/index.ts`가 자체 `shutdown`과 SIGINT/SIGTERM 핸들러를 소유한다. [index.ts:436-459](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/remote/api/src/index.ts#L436-L459)
- 에이전트 설정 변경 직렬화: `custom-endpoints.ts`가 `Semaphore(1)` 체인을 소유한다. [custom-endpoints.ts:76](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/backend/agent/custom-endpoints.ts#L76)

## 실제 호출 흐름

1. 종료 신호: SIGINT, SIGTERM, SIGHUP은 `quitAfterSignal`이 `quitStarted`를 세우고 `app.quit()`을 부른다. 등록 조건은 패키지되지 않았거나 호스팅/서버 모드일 때뿐이다. [index.ts:330-340](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/main/index.ts#L330-L340)
2. `before-quit`: 세션 종료가 아니면 기본 종료를 막고 `prepareForShutdown()`을 기다린 뒤 `app.quit()`을 다시 부른다. `shutdownStarted`가 재진입을 막는다. [index.ts:1475-1490](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/main/index.ts#L1475-L1490)
3. 창 닫힘(macOS 제외): 메인 창이 닫히면 `recordExit` 후 `app.quit()`을 부른다. [index.ts:459-472](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/main/index.ts#L459-L472)
4. Windows 세션 종료: 제공자 런타임만 여기서 멈추고, 나머지는 플러시만 한다. [index.ts:505-520](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/main/index.ts#L505-L520)
5. 정리 실행: `runAll`이 드레인을 시작하고, 드레인이 끝날 때까지 기다린다. 드레인 중 등록된 단계는 정렬된 대기열에 끼워 넣는다. [teardown-registry.ts:72-90](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/main/teardown-registry.ts#L72-L90), [teardown-registry.ts:93-115](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/main/teardown-registry.ts#L93-L115)
6. 단계 실행: 제한 시간을 넘긴 단계는 취소되지 않고 "방치"된다. 뒤 단계는 기다리지 않는다. 데이터베이스 단계만 방치된 단계를 절반 제한까지 기다린다. [teardown-registry.ts:117-140](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/main/teardown-registry.ts#L117-L140)
7. 서버 모드: `shutdown`이 상태 서버 중지, 재로드 대기, `app.stop`, 신호 런타임 해제, `process.exit(0)` 순서로 간다. [index.ts:436-459](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/remote/api/src/index.ts#L436-L459)
8. 에이전트 변경: 모델 목록과 설정 저장은 `runExclusive`로 감싼다. [custom-endpoints.ts:117-119](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/backend/agent/custom-endpoints.ts#L117-L119), [agent-service.ts:2286-2296](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/backend/agent-service.ts#L2286-L2296)

## 근거 기반 발견

- F1. 정리 순서는 생성 순서에 가깝다고 설계 노트가 서술한다. 브라우저 호스트가 PiP 창보다 먼저 닫히고, 제공자 런타임이 그것을 소유한 에이전트 서비스보다 먼저 멈춘다. 이 순서의 이유는 코드 주석에서 확인되지 않았으므로 추정이다. [application-services.ts:59-61](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/main/application-services.ts#L59-L61), [application-services.ts:1086](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/main/application-services.ts#L1086), [application-services.ts:1104](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/main/application-services.ts#L1104)
- F2. 정리 단계는 취소되지 않는다. 제한 시간 뒤에도 실행을 계속하며, 종료 프로세스가 그 작업을 기다리지 않을 수 있다. 제한 시간의 목적은 코드 주석에서 확인되지 않았다. 단일 인스턴스 락(index.ts:218)을 쥔 채 남는 것을 막으려는 것으로 보이나 추정이다. [teardown-registry.ts:117-140](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/main/teardown-registry.ts#L117-L140)
- F3. `runAll` 이후에 등록된 단계는 기다려지지 않는다. 코드 주석이 이 공백을 직접 인정한다. [teardown-registry.ts:72-90](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/main/teardown-registry.ts#L72-L90)
- F4. 종료 감시는 `ps lstart`로 프로세스 시작 시각을 비교해 PID 재사용을 막은 뒤 `kill -9`를 보낸다. [exit-watchdog.ts:1-50](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/main/exit-watchdog.ts#L1-L50)
- F5. 동시성 원시 요소는 대부분 Effect의 `Semaphore.makeUnsafe(1)`이다. 사용처: [acp-client.ts:479](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/backend/acp-client.ts#L479), [agent-service.ts:422](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/backend/agent-service.ts#L422), [custom-endpoints.ts:76](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/backend/agent/custom-endpoints.ts#L76).
- F6. 별도 큐 구현은 수신 큐 `IngressQueue`가 대표적이다. 만료 타이머는 `close()`에서 멈춘다. [ingress-queue.ts:94](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/remote/api/src/ingress-queue.ts#L94), [ingress-queue.ts:138-141](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/remote/api/src/ingress-queue.ts#L138-L141)
- F7. 취소는 `AbortController`와 `AbortSignal`로 한다. 텔레메트리 큐가 대표 사례다. [packages/telemetry/src/queue.ts:36](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/packages/telemetry/src/queue.ts#L36), [packages/telemetry/src/queue.ts:214](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/packages/telemetry/src/queue.ts#L214)

## 테스트 증거와 한계

- 이번 조사에서 `TeardownRegistry`, `stopStuckExitAfterLimit`, `IngressQueue`, `runExclusive`, `Semaphore`를 참조하는 `*.test.ts` 파일은 찾지 못했다(git grep 결과 없음).
- `src/main`의 테스트 파일 15개는 IPC 경계와 권한 쪽이다. 예: [ipc-channel-coverage.test.ts](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/main/ipc-channel-coverage.test.ts). 수명 주기 테스트는 없다. [src/main/AGENTS.md:1-130](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/main/AGENTS.md#L1-L130)이 테스트 범위를 신뢰 경계와 redaction으로 제한한다.
- 테스트는 실행하지 않았다. 따라서 위 발견은 정적 읽기에 근거하며 동작 검증이 아니다.
- 읽지 않은 것: `prepareForShutdown` 본문, `src/main/index.ts` 1-300행의 생성 순서, `agent-service.ts`의 턴 실행 루프, 개발 스택 신호 처리.

## 조사 경로와 미검토 범위

- 조사: `git rev-parse HEAD`로 SHA 확인, `git grep`으로 종료 이벤트, 락, 큐, 취소, 테스트 파일 검색, 위 줄 범위를 직접 읽음.
- 미검토: `src/main/application-services.ts`의 `prepareForShutdown` 연결, `src/backend/provider-runtime.ts` 정지 경로, `scripts/dev-stack.ts`, `src/main/automation-server.ts`.
- 참고 문서: [docs/main-process-design-notes.md](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/docs/main-process-design-notes.md) 와 [docs/hosted-servers.md:150-170](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/docs/hosted-servers.md#L150-L170)의 pre-stop 경로는 설계 의도로만 인용했다.
