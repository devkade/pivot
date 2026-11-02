# 1st 최종 설계 (architect 4라운드 합성)

상태: **설계 스케치, 미승인.** 컴파일하지 않았다. 타입은 [`sketch.ts`](sketch.ts). 요구는 [re0 memo](../re0-memo.md) 1st 절(수정안 적용본). 실험 규칙 R1–R7은 [비교 메모](compare-A-vs-durable-max.md)와 [`spikes/`](spikes/). 이전 안과 4라운드 후보 원본은 `alt/`.

## Problem

결정은 끝났다(Lead 하나, 작업 = Durable background task, Lane = job 소유 conversation, 자체 상태 문서 없음, 완료 신호 검증, push+pull, steer 기본, `/cancel`은 Lead만). 이번 라운드는 그 결정을 **구현 가능한 모듈 경계·공개 API·단계 기계·테스트 순서**로 바꾸는 일이다. 직전 초안은 같은 지식이 여러 파일에 흩어져 있었다: Lead에 쓰는 규칙이 세 파일, Lane 어휘가 정의·쓰기·읽기 세 파일, `definePlugin`은 타입 오류(`PluginRef`에 일반 객체를 넣음).

## Usage (caller's view)

```text
호스트가 쓰는 것:     createGateway({ storage, models, model, workspace, plugins, policy })  →  start() / stop() / inspect
플러그인이 쓰는 것:   타입만 ("./plugin"):  GatewayPlugin { name, surface?, commands?, checkers?, lane?, onEvent? }
내부 (가져올 수 없음): src/internal/*   (package.json exports에 없음 → import하면 빌드 실패)
```

플러그인은 일반 객체다. 표면(Surface)을 더하려면 `{start(sink), deliver(out)}`, 완료 신호 종류를 더하려면 `{kind, check(signal, env)}`. Tx·Harness·Lead에 손댈 길이 없다. 전체 흐름은 `sketch.ts` 0.3.

## 그림 1: 파일과 의존 방향

```text
src/index.ts   ── createGateway 하나만 export
src/plugin.ts  ── 타입만 export
src/internal/
  vocab.ts    Lane 어휘(gw.* entry), Brief, DoneSignal               (순수 타입)
  view.ts     foldLane + viewJob: 모든 상태 단어의 유일한 주인        (순수)
  report.ts   REPORT_POLICY 표 + planReports: Lead 쓰기 규칙의 유일한 주인 (순수) + LeadPort
  facts.ts    readJob: Durable에서 작업 사실을 읽는 유일한 곳
  verify.ts   완료 신호 결정적 확인 (core는 파일 신호만)
  lane.ts     Lane 도구 3개(ask, progress, claim_done), openLane, deliverDown, tombstone
  job.ts      task gw.job: 단계 기계
  lead.ts     Lead 도구 5개 + 규칙 section
  egress.ts   task gw.egress: Lead transcript → 사용자
  gateway.ts  부팅 순서, /cancel, 플러그인 검증, inspect

의존: vocab ← view ← facts ;  report ;  verify ;  lane  →  job, lead, egress  →  gateway   (순환 없음)
plugins/*: discord-surface, memory-surface(테스트), subagent, command-signal, jobs-command, ops-log
```

## 그림 2: job 단계 기계

```text
setup ──▶ handoff ──▶ watch ◀──────────┐
 Lane 생성   일 전달      │ 짧게 자고 깸 (R3) │
 (모델 명시)  (requestId) │                  │
                         ├─ claim 발견 ──▶ verify ──fail──┘ (Lead를 깨움, 판단은 Lead)
                         │                  │
                         │                 pass
                         │                  ▼
                         │               finish: "끝났어요" → 결과 → [Lane 잠금 + 종료] 한 commit
                         │
 취소(abort 표시) ──────────▶ abort handler: "취소됨" → [Lane 잠금 + 종료] 한 commit
 abort 표시 이후 job의 run commit은 Durable가 거부 → 취소된 작업은 보고·완료 불가
```

## 그림 3: Lead 쓰기 규칙 (`REPORT_POLICY` 한 표)

```text
종류                          Lead에 어떻게            사용자 알림
handoff, state                운영 기록(모델 안 봄)     없음
ask, blocked, verify_failed,  깨움(input, followUp)    없음 (Lead의 답이 곧 메시지)
  failed
progress, silence             알림(모델이 봄), 15분 1회 있음
done → result                 알림, 이 순서            있음
cancelled, recovered          알림                     있음
requestId는 원인 기록에서 결정적으로 만든다 → 재시작해도 한 번만
```

## Shape

- **모듈은 "무엇을 아는가"로 나눈다.** 상태 단어는 `view.ts`만, Lead에 쓰는 규칙은 `report.ts`만, Durable 읽기는 `facts.ts`만, 사용자에게 보내는 길은 `egress.ts`만 가진다. 판정과 계획(`viewJob`, `planReports`)은 순수 함수라 표 기반 테스트로 검증한다.
- **R1 교차 폴링 문제 해결.** 커서 이후 entry만 읽으면 앞선 폴링에서 본 "열린 blocking 질문"을 잊는다(판정이 찾은 직전 초안·두 후보의 결함). `LaneFold`(열린 질문, 최근 진척)를 job 체크포인트에 캐시로 둔다. 버리고 처음부터 다시 접어도 같은 결과라서 두 번째 정본이 아니다. pull(`job_status`)은 항상 전체를 다시 접는다.
- **타입으로 막는 것:** `Brief.done`은 비어 있을 수 없다(`NonEmpty`). `REPORT_POLICY`는 `Record<ReportKind, …>`라 새 보고 종류에 규칙이 없으면 빌드가 실패한다. 내부 파일은 package exports로 가져올 수 없다.
- **LeadPort.** `job.ts`는 Lead 모듈이 아니라 `LeadPort.report()` 한 메서드에만 의존한다. 가짜로 바꿔 job 기계를 단독 테스트할 수 있다.
- **`/cancel` 보완 (판정이 찾은 위험).** `root.abort()`는 Lead 대기열의 입력을 모두 철회하는데, 거기에는 job이 보낸 깨움 보고도 섞여 있을 수 있고 같은 requestId로는 다시 보낼 수 없다. 그래서 `/cancel`은 대기열을 먼저 읽고, 철회된 깨움 보고는 새 requestId로 다시 보내며, 철회된 사용자 메시지는 목록으로 알린다.
- **외부 하네스 Lane 자리(D5, 만들지 않음).** 플러그인의 `lane.external`: `caps`(재전송 안전 여부, 실행 복구 여부) + `onOpen`(job이 소유한 어댑터 task 생성) + core가 건네주는 `LaneReport` 메서드로만 보고. gw.* 어휘는 core 내부에 남는다.
- **일부러 뺀 것:** 자체 상태 문서, 원장, Relay, reconcile, 공개 `LaneDriver`, `definePlugin`, Lead용 플러그인 도구, 우선순위, Lane fork, 자동 재시도, 핫 리로드.

## O1–O4 답 (제안)

| 질문 | 답 | 이유 |
| --- | --- | --- |
| O1 플러그인 적재 | 일반 객체. chord는 `Context`, telemetry 헬퍼(`traceIn`), 출력 제한(`chord/output`)에만 | chord `PluginRef`는 `Facet\|string\|URL`이고 facet은 Chord 계약 서비스·핫 리로드·다중 프로세스용이다. 1st는 프로세스 하나이고 Durable는 확장 이름만 저장해 어차피 부팅 때 재설치한다. 필요해지면 `facetOf(plugin)` 다리를 더한다 |
| O2 Lead 맥락 증가 | Durable 자동 compaction 켜기, reset 없음 | 작업 사실은 Lead 맥락이 아니라 Durable 기록에 있고 `job_status`로 다시 계산된다. 손실이 보이면 `beforeCompact` hook으로 작업 키·열린 질문을 고정 |
| O3 Lane 맥락 | Lead가 `hand_off`에 `context`를 직접 쓴다(8000자 제한), fork 없음 | fork는 여러 주제의 Lead 맥락과 Lead 도구를 Lane에 끌고 간다. 자기완결 brief는 외부 Lane·봇에도 그대로 쓰인다 |
| O4 명령 신호 | core는 프로세스를 실행하지 않음. 플러그인이 Durable `ExecutionEnv.exec(argv)`로, 호스트가 정한 allowlist·시간 제한·셸 없음·작업 디렉터리 고정 | 파일 신호는 작업 디렉터리 안으로 경로 제한. 모르는 종류는 실패로 닫힘. 샌드박스는 아니다 |

## Synthesis decision

- **Base: r4c2** (교차 판정 32점; r4c1 27, r4c3 27, 직전 초안 22). 유일하게 R1 교차 폴링 문제를 해결했고(`LaneFold`), 공개 면이 가장 작다(진입점 둘, `definePlugin`·`LaneDriver` 삭제).
- **r4c3에서:** `LeadPort`(job을 Lead 없이 테스트), 외부 Lane의 `caps`와 보고 메서드, `context` 길이 제한.
- **r4c1에서:** 명령 신호는 Durable `ExecutionEnv.exec`(r4c2의 node `execFile` 대신), egress 규칙을 `notice` 열 하나로.
- **판정 위험 반영:** `/cancel`이 job 깨움 보고를 잃는 문제 → 재전송 규칙.
- **버린 것:** r4c1의 공개 `LaneDriver` 부재와 `Command`·`PluginApi` 삭제(대신 `/jobs` 같은 명령은 플러그인으로 유지: Lead가 바쁠 때 결정적 상태 응답이 필요), r4c3의 "job 모듈이 Lead 도구를 소유"(Lead 모듈이 도구를 갖고 `facts`·`lane`을 호출하는 r4c2 쪽이 의존 방향이 단순).
- **교차 판정은 한 모델(GPT 계열)의 의견**이고 Durable API 확인은 표본이다.

## Test plan (R1–R7 대응)

| 층 | 무엇 | 규칙 |
| --- | --- | --- |
| 순수 | `viewJob` 표(혼합 라운드, 취소 흡수, claim→verify 실패→not_done, 질문 두 종류), `foldLane` 증분 = 전체 재접기(속성 테스트), `planReports`(합치기, 침묵, 깨움 키, done→result 순서), `verify`(파일, `..`·심볼릭 링크 탈출, 모르는 종류), `resolveAsk` | R1, R6, R7 |
| Durable faux | 기존 spikes 재사용 + 한 작업 끝까지(memory surface), 동시 3개, `/cancel`이 job 유지·철회 보고 재전송, steer, 묘비 재시작 후 유지, `cancel_job`이 Subagent까지 정리 | R1, R2, R4, R5, R6 |
| SIGKILL | watch 중 6회, 보고와 체크포인트 사이, abort handler 중, egress 배치 중간; 취소 작업 미재시작, 질문 대기 유지, recovered 1회 | R2, R3 |
| 구조 | 내부 import 금지(exports), 의존 방향 검사 | red flags |
| 벤치 | 작업 50개·긴 Lane에서 비용이 새 entry 수에만 비례 | R7 |

## Implementation order

1. `vocab` + `view` + `report`(순수) 와 표 테스트.
2. 첫 수직 조각(faux): memory surface → Lead `hand_off` → `gw.job` setup/handoff/watch → Lane `claim_done` → 파일 verify → done/result 알림 → egress.
3. ask/answer/revise/`cancel_job`.
4. `/cancel`(재전송 규칙 포함) + egress 정확 전달.
5. SIGKILL 묶음과 recovered.
6. 플러그인: ops-log, subagent, jobs-command, command-signal.
7. Discord surface.

## Tradeoffs accepted

- 실험적 Durable 문서 모양(`pi.live`, `pi.inbox`)에 결합한다. `facts.ts` 한 곳에 가두고 버전 고정·업그레이드 전 백업.
- `LaneFold`가 체크포인트에 있어 상태 사본처럼 보인다. 재구성 가능한 캐시로 정의하고 속성 테스트로 동일성을 지킨다.
- Lane 오류는 종료가 아니라 `blocked(lane_error)`: Lead가 판단한다.
- 깨움 보고에는 사용자 알림이 없다. Lead가 답하지 않으면 사용자는 모른다(규칙과 테스트로 완화).
- 핫 리로드 없음, 폴링 지연, 템플릿 알림, 명령 신호는 샌드박스가 아닌 allowlist.

## Alternatives considered

1. **Durable 메커니즘별 파일(직전 초안).** 같은 개념이 세 파일에 걸쳐 수정이 동시에 필요하다(정보 누출).
2. **지식별 4개 큰 모듈(r4c3).** 소유는 명확하나 `job/`이 가장 크고 Lead 도구까지 가져가 Lead–job 경계가 흐려진다. `LeadPort`만 채택.
3. **순수 코어 + 공개 `definePlugin`(r4c1).** 깔끔하나 R1 교차 폴링 결함이 있고 플러그인 면이 더 크다.
4. **chord facet 플러그인.** 두 번째 수명주기만 늘어난다(O1).

## Open questions and risks

0. **결정과 보류 (이번 대화):**
   - 접두어는 `gw.*` 그대로 쓴다(사용자 결정).
   - **역할 분리 방향:** Lead와 Lane을 코드에 박지 않고 역할 정의(모델·지침·도구)로 분리하는 방향에 사용자와 합의. 역할은 Durable conversation의 에이전트 설정(`pi.agent`: model, instructions, extensions, tools, cwd)에 대응한다. core가 고정하는 것: Lead는 작업 도구 없이 Lead 도구 5개, Lane은 보고 도구 3개 항상 포함. 1st 역할은 둘뿐.
   - **보류(사용자가 더 고민):** 스킬의 형태와 Lane 스킬 선택 방식, soul(정체성·성격) 설계. 참고 자료: [Durable 구조안](../durable-structure.md) 1부 E "개성 있는 bot 구조"(OpenMausBot 참고). Durable에는 스킬 개념이 없고 `instructions`와 section만 있다(README 104, 378행).
   - **보류:** 결과(완료·취소·복구)를 Lead 경유로 사용자에게 전달할지, 지금처럼 egress가 직접 보낼지.
   - **보류(사용자):** `/cancel` command는 나중 문제로 둔다. interrogate F2·F3(`/cancel`이 깨움 보고를 잃음, abort 뒤 대기열 정체)도 함께 보류.
   - **결정(사용자):** 1st 표면 = Discord, agent-messenger 봇 모드(`DiscordBotClient`/`DiscordBotListener`, Dori 연결 코드 재사용). 전용 iOS 앱(jessfraz/agent 방식)은 2nd. [표면 비교](surface-comparison.md). 2nd에서 앱이 작업 상태·Lane 대화를 구독하려면 Surface 계약 확장이 필요하다(그때 결정).
   - **방향(사용자):** `SOUL.md`를 두고 에이전트 지침(instructions)에 연결해 넣는다. 메모리도 같은 방식으로 연결해 넣는 구조가 될 것이다. **메모리 기능 자체는 깊게 따로 설계한다(보류).** Durable 대응 후보: 지침은 conversation별 `instructions`(마지막 section으로 렌더) 또는 파일을 읽는 section. section은 바뀐 것만 다시 보내므로(README 378) 파일이 자주 바뀌지 않으면 프롬프트 캐시가 유지된다. 대화 기록이 아니라 section이라 compaction·reset 뒤에도 남는다.

1. 실제 모델 행동: 혼합 라운드, `claim_done` 누락, Lead가 `job_status` 없이 단정하는 빈도, Lead가 `context`를 빠뜨리는 빈도. faux로는 모른다.
2. compaction이 작업 키·열린 질문을 지우는지(O2).
3. `silence`가 Lead를 깨워야 하는지(지금은 알림).
4. Lane `model_error`가 submission에 어떻게 드러나는지(`blocked(lane_error)` 판정 근거, 미검증).
5. 외부 Lane에 Down을 `input`으로 보낼지 `write`로 보낼지(모델 없는 Lane에서 input은 `no_model`로 끝남, 미검증). `deliverDown` 한 곳만 바뀐다.
6. `/cancel` 재전송 규칙은 실험하지 않았다(실험 4의 철회 동작에서 추론).

## Next implementation step

`internal/vocab.ts`, `view.ts`, `report.ts`를 쓰고 `viewJob`·`foldLane`·`planReports` 표 테스트부터 통과시킨다.
