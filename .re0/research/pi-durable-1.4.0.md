# pi-durable 1.4.0: Gateway 활용 분석

1.5.0에서 바뀐 점과 스파이크 재실행 결과는 [pi-durable 1.5.0](pi-durable-1.5.0.md)에 있다.

조사 기준: npm `@earendil-works/pi-durable@1.4.0` (2026-10-21), 함께 `pi-ai`·`chord`·`pi-telemetry`·`pi-codemode` 1.4.0. 로컬 `node_modules`의 README·CHANGELOG·`.d.ts`, GitHub 태그 `v1.4.0`의 `packages/durable/test/examples`를 읽었다. 기존 [ActiveGraph 비교](activegraph-pi-durable.md)와 [PiDurableKit 참고](../iteration/v2-pi-native-gateway/pidurablekit-reference.md)는 1.1.0 기준이며 결론은 유효하지만 아래 1.2–1.4 변경을 반영하지 않는다.

## 실행으로 확인한 것 (Node 24.18, faux provider)

| 항목 | 결과 |
| --- | --- |
| 공식 예제 13-recovery | close 시점 checkpoint `{phase:"tick", n:2}` 보존, reopen 후 5까지 완료 |
| 공식 예제 23-subagent-background | spawn·send·stop·status 동작, 재시작 뒤 lane 보고가 lead에 follow-up으로 도착 |
| durable sleep (SQLite) | 마감 전 close → reopen 후 4 ms 지연으로 deliver phase 실행 |
| `harness.wake()` | `{active:false, at:<마감>}` 정확히 보고 |
| 재시작 후 같은 `requestId` 재제출 | 기존 submission 반환 (중복 접수 없음) |
| `HarnessOptions.telemetry` (`InMemoryTelemetryContext`) | span `pi.durable.submit`, `pi.durable.phase`, `pi.ai.request`; metric `pi.durable.tasks.active`, `pi.durable.phase.duration`, `pi.ai.request.duration`, `pi.ai.tokens`, `pi.ai.cost` 등 |

**발견한 결함:** v1.4.0(및 main)의 예제 23 tool이 1.2.0에서 `output`으로 바뀐 `content` 필드를 반환한다. 모델은 빈 tool 결과를 받는다. `--experimental-strip-types`는 타입 검사를 하지 않아 조용히 통과한다. 예제를 차용할 때는 `output`으로 고치고 `tsc`로 검사한다.

## 1.1.0 이후 Gateway 관련 변경

| 버전 | 변경 | Gateway 의미 |
| --- | --- | --- |
| 1.4 | durable sleep (`runtime.sleepUntil`, `sleeping` 상태, `onWake`/`wake()`) | 장시간 무진척 확인·보고 watchdog을 재시작에 안전한 task로 구현. 별도 스케줄러 불필요 |
| 1.4 | `HarnessOptions.telemetry`, 저장되는 trace carrier | 입력 → 처리 → 작업 → 응답 상관관계가 재시작 뒤에도 유지. 내용은 담지 않음 |
| 1.4 | crash-loop guard (`settings.restartLimit`, parked, `retryTask`), `onReport(error, info)` 분류 | 운영 로그·장애 원인 분류의 재료 |
| 1.4 | `models`/`settings`에 함수 허용 | reopen 없이 설정 교체 |
| 1.4 | `settings.afterFailedRun` | 실패한 run 뒤 대기 입력 처리 정책 |
| 1.4 | `defineDoc`에 `checkpointWhen` 필수, SQLite 스키마 v2 자동 마이그레이션(롤백 불가) | 업그레이드 전 DB 백업 필수 |
| 1.2 | display-only write 즉시 append | 모델을 깨우지 않는 선제 보고·알림 기록 |
| 1.2 | input `entry: {kind, data}` | 메신저 원문(작성자·채널) 보존 |
| 1.2 | 중첩 tool 호출, codemode, deferred tool + `tool_search` | lane 내부 fan-out, 대규모 플러그인 tool |
| 1.2 | storage 오류 → Session 종료, `harness.closed` | host는 "실패 시 reopen" 루프 하나 |
| 1.2 | `abandonOnRestart`, `abortOwned`, `ownedTasks` | 메모리에서만 기다리던 작업의 재시작 정리 |

## Gateway 요구 대응

원칙: **프로세스 내부의 정본은 모두 Durable**에 두고, Gateway core는 transport 어댑터와 host 루프만 가진다. 기능은 Pi extension(tools·sections·hooks·tasks)으로 더한다.

| 요구 | Durable 대응 |
| --- | --- |
| 대화와 작업 병행 | lead = root conversation, lane = background anchor task가 소유한 conversation (예제 23) |
| 완료 보고 | background reporter task → lead에 `followUp`, 고정 `requestId`로 재시작 중복 방지 |
| 메신저 입력 중복 | 메신저 message id를 `requestId`로 사용 |
| 방향 변경 | lane conversation에 `whenBusy: "steer"` |
| 취소 | anchor/lane abort: bottom-up, terminal commit이라 재시작 후 부활하지 않음 |
| 무진척 선제 보고 | watchdog task: `sleepUntil` → `pi.live`/task graph 확인 → 보고 → 재sleep |
| 질문·blocked·검증기준 | `defineDoc` 도메인 문서. Durable에는 "사용자 답 대기" 상태가 없으므로 직접 정의 |
| lead/lane 기준 불일치 | 기준 문서 버전 + lane 적용 버전을 같은 commit에 기록 |
| lane supervisor → subagent | lane 내부 subagent는 foreground 소유: lane 취소 시 함께 취소, lead와 분리 |
| 관측성 | 대화 기록 = transcript, 작업 상태 = task graph + `inspect()`, 흐름 = telemetry, 운영 오류 = `onReport` |
| 플러그인 | registry install/uninstall/동명 교체. 저장되는 것은 이름뿐이므로 재시작 시 재설치 |

## 경계

- 한 storage는 한 프로세스만 연다(프로세스 간 잠금 없음). lane을 같은 Harness의 conversation으로 두는 것이 Durable을 최대로 쓰는 배치다. 외부 worker 프로세스를 쓰면 실제 실행 복구는 Gateway 책임이다.
- 외부 효과는 exactly-once가 아니다. 메신저 전송은 outbox task + memo/idempotency key + 수신 측 대조.
- `watch()`/`watchEvents()`는 최신 view 스트림(100 frame 초과 시 snapshot 대체)이지 전달 큐가 아니다.
- API는 experimental. 1.2와 1.4 모두 breaking change. 정확한 버전 고정, 업그레이드 전 storage 백업.

이 대응을 lead·lane·subagent 배치, 플러그인, 경계로 펼친 제안은 [Durable 구조안](../iteration/v2-pi-native-gateway/durable-structure.md)에 있다.

## 한계

faux provider 기반 정상 close/reopen만 확인했다. 강제 종료(SIGKILL)·전원 장애, 실제 모델·메신저 연동, 장시간 운용은 검증하지 않았다.
