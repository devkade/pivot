# OpenClaw slice 6 — observability-test-evidence

The checkout was verified at `aee313609a4d3d01185905f60089daa744fec7c2`. Links cite immutable blobs at that commit. The inspection followed `src/entry.ts` through `src/cli/startup-trace.ts`, `src/infra/diagnostics-timeline.ts`, and directly related tests and configuration. Code and tests were read, not run.

## 책임 지도 / 자원 소유자

- **Entry 부트스트랩과 실패 경계:** `src/entry.ts`는 프로세스 진입점, 환경 정리, 시작 추적기 생성, CLI 런타임 import 및 오류 변환을 조율한다. 엔트리 시작 추적기는 파일 최상단에서 `createGatewayDispatchStartupTrace(process.argv, "entry")`로 만들어지며, `runMainOrRootHelp`가 실제 `runCli` dynamic import를 측정하고 `additionalStartupTrace`로 넘긴다. `runCli`가 정착해도 finalizer/process-exit hook 진단이 남을 수 있어 console routing을 프로세스 종료까지 유지한다는 의도가 주석으로 명시되어 있다. [entry.ts L125-L130](https://github.com/openclaw/openclaw/blob/aee313609a4d3d01185905f60089daa744fec7c2/src/entry.ts#L125-L130), [entry.ts L349-L395](https://github.com/openclaw/openclaw/blob/aee313609a4d3d01185905f60089daa744fec7c2/src/entry.ts#L349-L395)
- **측정/표현 정책:** `startup-trace.ts`는 CLI 시작 시각과 단계별 시작/완료·경과시간을 소유한다. `OPENCLAW_GATEWAY_STARTUP_TRACE`와 argv가 켜는 stderr 로그 및 Gateway bootstrap 집계, diagnostics timeline(JSONL)용 mark/span은 서로 별도 경로다. [startup-trace.ts L125-L150](https://github.com/openclaw/openclaw/blob/aee313609a4d3d01185905f60089daa744fec7c2/src/cli/startup-trace.ts#L125-L150), [startup-trace.ts L260-L350](https://github.com/openclaw/openclaw/blob/aee313609a4d3d01185905f60089daa744fec7c2/src/cli/startup-trace.ts#L260-L350)
- **Timeline 기록:** `diagnostics-timeline.ts`의 전역 singleton writer가 pending 이벤트와 flush 타이머를 소유한다. 이벤트 구조에 runId, pid, phase, span 계보, provider, child process 등의 선택 필드가 있지만 이것이 모든 경로에서 채워진다는 뜻은 아니다. 쓰기는 directory 생성 및 안전한 regular-file append로 이어지고 실패 시 한 번 warning 후 진단 이벤트 재생을 시도하지 않는다. [diagnostics-timeline.ts L13-L53](https://github.com/openclaw/openclaw/blob/aee313609a4d3d01185905f60089daa744fec7c2/src/infra/diagnostics-timeline.ts#L13-L53), [diagnostics-timeline.ts L110-L177](https://github.com/openclaw/openclaw/blob/aee313609a4d3d01185905f60089daa744fec7c2/src/infra/diagnostics-timeline.ts#L110-L177)

## 실제 흐름 추적

### 1. Entry → CLI import → 일반 명령

`runMainOrRootHelp`는 help fast path들을 먼저 시도한다. 일반 경로에서는 추적기의 `measure("run-main-import", dynamic import)`로 CLI 모듈을 가져오고, failure handler를 준비한 뒤 `runCli`에 추가 추적기와 복구 환경을 넘긴다. 따라서 import 단계는 실제 측정되지만, 이 파일은 개별 명령 내부의 전체 작업을 자동으로 span화한다고 말하지 않는다. [entry.ts L369-L391](https://github.com/openclaw/openclaw/blob/aee313609a4d3d01185905f60089daa744fec7c2/src/entry.ts#L369-L391)

### 2. 단계 측정 → stderr 및 bootstrap 집계

추적기 생성 시 argv에 `gateway`가 있고 환경 플래그가 truthy여야 명시적 trace가 활성화된다. foreground Gateway 실행에서는 일부 진행 단계가 trace 플래그 없이도 시작/완료 진행 로그로 출력될 수 있다. 측정은 `performance.now()`를 기록하고 `finally`에서 종료시각을 산출한다. 실패한 callback도 stderr 측정에 `failed`로 남지만 오류를 잡아 성공 처리하지 않고 그대로 전파한다. bootstrap 집계는 환경 플래그가 켜졌을 때만 갱신되고 최대 128개 이름을 제한한다. [startup-trace.ts L54-L87](https://github.com/openclaw/openclaw/blob/aee313609a4d3d01185905f60089daa744fec7c2/src/cli/startup-trace.ts#L54-L87), [startup-trace.ts L300-L347](https://github.com/openclaw/openclaw/blob/aee313609a4d3d01185905f60089daa744fec7c2/src/cli/startup-trace.ts#L300-L347)

### 3. Timeline 설정 → buffered event flush → JSONL

경로 변수가 지정되면 timeline 모듈을 비동기 import한다. 활성 상태가 아직 불명확하면 초기 mark와 완료 span을 메모리에 보류한다. `configureCliStartupDiagnostics`는 환경만으로 활성 여부가 판명되지 않을 때 config를 읽고 추적기에 적용하며, 추적기는 대기 이벤트를 flush한다. 실제 timeline writer는 이벤트 내용을 append하고 파일 쓰기 오류는 best effort로 처리한다. 설정·초기화·append 장애에 대한 런타임 보장은 테스트만으로 확대할 수 없다. [startup-trace.ts L141-L172](https://github.com/openclaw/openclaw/blob/aee313609a4d3d01185905f60089daa744fec7c2/src/cli/startup-trace.ts#L141-L172), [startup-trace.ts L200-L218](https://github.com/openclaw/openclaw/blob/aee313609a4d3d01185905f60089daa744fec7c2/src/cli/startup-trace.ts#L200-L218), [startup-trace.ts L352-L370](https://github.com/openclaw/openclaw/blob/aee313609a4d3d01185905f60089daa744fec7c2/src/cli/startup-trace.ts#L352-L370), [diagnostics-timeline.ts L119-L177](https://github.com/openclaw/openclaw/blob/aee313609a4d3d01185905f60089daa744fec7c2/src/infra/diagnostics-timeline.ts#L119-L177)

### 4. 오류 / 종료

엔트리 오류 경계는 `ExitError`만 exit code로 변환한다. CLI 단계에서는 `onError`가 command 시작 여부에 따라 startup/command 문구를 고르고 JSON 모드이면 JSON failure envelope를 쓴다. Startup trace의 이벤트 writer는 단일 pending batch를 즉시/종료 시 flush하도록 구성된다. 이것은 task 취소·재시작 프로토콜이 아니다. 이 조사 경로에서 사용자 작업 취소 및 재시작 상태 복원 계약을 입증하지 못했다. [entry.ts L149-L164](https://github.com/openclaw/openclaw/blob/aee313609a4d3d01185905f60089daa744fec7c2/src/entry.ts#L149-L164), [entry.ts L331-L347](https://github.com/openclaw/openclaw/blob/aee313609a4d3d01185905f60089daa744fec7c2/src/entry.ts#L331-L347), [diagnostics-timeline.ts L136-L175](https://github.com/openclaw/openclaw/blob/aee313609a4d3d01185905f60089daa744fec7c2/src/infra/diagnostics-timeline.ts#L136-L175)

## 근거 기반 관찰 (비교 렌즈)

1. **시작 관측은 호출부 주입형이다.** entry가 추적기를 만들어 CLI에 명시적으로 전달한다. 이는 모든 background lane이나 agent 호출을 자동 관찰하는 범용 trace라기보다 부팅 경로의 계측 seam이다. [entry.ts L379-L390](https://github.com/openclaw/openclaw/blob/aee313609a4d3d01185905f60089daa744fec7c2/src/entry.ts#L379-L390)
2. **진행성 로그와 상세 진단 timeline은 다른 설정면이다.** stderr의 foreground progress는 단계 집합과 argv에 묶이고, JSONL에는 별도 diagnostics flag/path가 관여한다. 한쪽 활성화를 다른 쪽 활성화로 간주하면 안 된다. [startup-trace.ts L31-L43](https://github.com/openclaw/openclaw/blob/aee313609a4d3d01185905f60089daa744fec7c2/src/cli/startup-trace.ts#L31-L43), [startup-trace.ts L129-L146](https://github.com/openclaw/openclaw/blob/aee313609a4d3d01185905f60089daa744fec7c2/src/cli/startup-trace.ts#L129-L146)
3. **실패 단계도 elapsed 측정은 남길 수 있다.** `finally`가 completion 여부를 기준으로 failed suffix를 출력한다. 다만 timeline 미활성/미확정 구간은 완료 span만 buffer하므로 실패 경로의 timeline evidence가 같은 형태로 기록된다고 단정 못 한다. [startup-trace.ts L300-L347](https://github.com/openclaw/openclaw/blob/aee313609a4d3d01185905f60089daa744fec7c2/src/cli/startup-trace.ts#L300-L347)
4. **Timeline의 정합성은 진단 best effort로 제한된다.** 쓰기 실패는 한 번 경고하고 재시도하지 않는다고 구현 주석이 밝힌다. 따라서 이를 durable audit log나 작업 이력의 SSOT로 볼 근거가 없다. [diagnostics-timeline.ts L119-L132](https://github.com/openclaw/openclaw/blob/aee313609a4d3d01185905f60089daa744fec7c2/src/infra/diagnostics-timeline.ts#L119-L132)
5. **비동기 추적 문맥은 별도 관찰 seam을 갖는다.** `AsyncLocalStorage` 기반 observer가 파일 timeline과 독립적으로 span을 관찰하며, observer 예외를 무시해 측정 대상 작업의 결과/실패를 보존한다. 요청 범위 trace 등에 참고 가능한 패턴이지만 본 경로가 이를 전부 사용한다는 의미는 아니다. [diagnostics-timeline.ts L65-L108](https://github.com/openclaw/openclaw/blob/aee313609a4d3d01185905f60089daa744fec7c2/src/infra/diagnostics-timeline.ts#L65-L108)
6. **프로세스별 bootstrap 요약은 일회성 메모리 상태다.** map은 이름별 duration/calls/metrics를 더하고 `consume`에서 배열로 정렬 반환한 뒤 저장소를 비운다. 영속 task history와는 구별된다. [startup-trace.ts L45-L87](https://github.com/openclaw/openclaw/blob/aee313609a4d3d01185905f60089daa744fec7c2/src/cli/startup-trace.ts#L45-L87)
7. **출력 라우팅은 JSON command output과 진단 stderr를 분리하려는 의도를 보인다.** 설정 읽기는 `withConsoleLogsRoutedToStderr`로 감싸며, entry failure handler도 JSON 모드 envelope와 `console.error`를 별도로 처리한다. 실제 모든 로깅 경로의 출력 순서·완전성은 여기서 입증하지 않는다. [startup-trace.ts L352-L370](https://github.com/openclaw/openclaw/blob/aee313609a4d3d01185905f60089daa744fec7c2/src/cli/startup-trace.ts#L352-L370), [entry.ts L331-L345](https://github.com/openclaw/openclaw/blob/aee313609a4d3d01185905f60089daa744fec7c2/src/entry.ts#L331-L345)

## 읽은 테스트와 한계

`src/cli/startup-trace.test.ts`의 `reports foreground Gateway bootstrap before it settles, with tracing disabled`는 deferred promise를 사용해 Gateway foreground의 시작/완료 progress와 status 명령의 무출력을 검증한다. 이는 추적기가 해당 입력에서 쓰는 로그를 확인할 뿐 실제 gateway startup 전체 통합 검증은 아니다. [startup-trace.test.ts L26-L48](https://github.com/openclaw/openclaw/blob/aee313609a4d3d01185905f60089daa744fec7c2/src/cli/startup-trace.test.ts#L26-L48)

`reports CLI milestones only to a supporting updater`는 argv 조건·milestone 선택과 bootstrap 실패의 reject 전달을 검사한다. 테스트 기대값상 실패 bootstrap milestone은 updater 출력에 포함되지 않는다. 이는 updater 전용 프로토콜 검증이지 실패가 로그/다른 telemetry 어디에도 없다는 증거는 아니다. [startup-trace.test.ts L50-L90](https://github.com/openclaw/openclaw/blob/aee313609a4d3d01185905f60089daa744fec7c2/src/cli/startup-trace.test.ts#L50-L90)

`records entry marks and measured spans in the diagnostics timeline`은 mark, span.start/end 및 `timeline:false` 제외를 임시 JSONL에서 검사한다. `flushes buffered startup phases when config enables the timeline`은 env만으론 파일이 없고 config 전달 뒤 이벤트가 기록되는 경우를 확인한다. 파일 I/O·config 주입의 제한된 단위 테스트이며 생산 실패모드, crash/power-loss 내구성, 여러 프로세스 간 동시 쓰기는 증명하지 않는다. 테스트는 읽기만 했고 실행하지 않았다. [startup-trace.test.ts L92-L140](https://github.com/openclaw/openclaw/blob/aee313609a4d3d01185905f60089daa744fec7c2/src/cli/startup-trace.test.ts#L92-L140), [startup-trace.test.ts L142-L177](https://github.com/openclaw/openclaw/blob/aee313609a4d3d01185905f60089daa744fec7c2/src/cli/startup-trace.test.ts#L142-L177)

## 검색 범위 / 미확인

읽은 시작 경로는 `src/entry.ts`; 직접 확인한 파일은 `src/cli/startup-trace.ts`, `src/cli/startup-trace.test.ts`, `src/infra/diagnostics-timeline.ts`이다. 파일명 검색으로 `src/cli/gateway-cli/startup-trace.ts`, `src/plugins/startup-trace-segment.ts` 및 해당 테스트가 추가로 존재함을 확인했으나 그 구현은 이 slice에서 읽지 않았다. 다른 diagnostics event producer, 전체 status/logging/history 저장소, session/task cancellation, 재시작 후 복구와 child process telemetry 소비자는 전수 추적하지 않았다. 따라서 해당 기능의 존재/부재를 단정하지 않는다. `src/entry.ts`에서 `runMainOrRootHelp` 테스트 파일은 이름/직접 검색으로 확인되지 않았으며, 테스트가 전혀 없다고 말하는 것은 아니다.

**Ragna 비교:** 유용한 후보는 (a) 주 작업 전에 얇은 호출 경계에서 trace를 전달하고 (b) 진단 출력과 사용자 프로토콜 출력을 분리하며 (c) config 기반 지연 활성화 때 초기 이벤트를 buffer하는 방식이다. 반례/주의는 이것이 부팅 성능 관찰에 맞춘 구조이고, best-effort JSONL·메모리 집계는 채팅 이력, lane 상태, 재시작 가능한 작업 ledger, acceptance criteria 증적을 대체하지 않는다는 점이다. 외부 실행기/독립 프로필 게이트웨이와의 격리나 성능·보안 보장은 이 범위의 소스 및 테스트에서 확인되지 않았다.
