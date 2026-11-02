# 1st 설계 스케치 (B, Durable 최대 활용): 근거와 그림

상태: **설계 스케치, 미승인.** 컴파일하지 않았다. 요구는 [re0 memo](../re0-memo.md)의 "1st: 대화하며 작업을 맡기고 동시에 굴리기"(수정안 적용본), 타입은 [`sketch.ts`](sketch.ts), 결정 과정은 [시나리오 재정렬](scenario-realigned.md), 대안 비교와 실험은 [A vs B 비교](compare-A-vs-durable-max.md)와 [`spikes/`](spikes/). 이전 안들은 `alt/`(대화 하나 c3, round-1 reducer, round-2 메시지 원장 A, round-3 후보 원본).

## Problem

동료처럼 대화하는 Lead 하나가 조사·분석·변환 작업을 여러 개 동시에 Lane에 맡기고, 위임 때 정한 완료 신호로 결과를 검증하며, 진척·질문·방향 수정·취소·재시작을 정직하게 다룬다. 제약: Pi 철학(작은 core, 플러그인), chord·durable·telemetry 필수, Durable 1.4.0은 실험적 API이고 "답 대기" 상태와 역할 개념이 없으며 외부 효과는 exactly-once가 아니다. 사용자는 **pi-durable을 최대한 활용**하기로 했다: Durable가 하는 일은 그대로 쓰고, 못 하는 것만 만든다.

## 그림 1: 무엇이 있는가

```text
 사용자 ── Surface 플러그인 (Discord 스레드 1순위)
             │ receive: '/cancel' 등 command는 여기서 처리 (Lead 모델 안 거침)
             │ 그 외: Lead.submit(whenBusy: steer, requestId = 메시지 ID)
             ▼
┌─ Lead conversation (root, 하나) ─────────────────────────────────┐
│ 전체 맥락의 chief-of-staff. 작업 도구 없음.                       │
│ 도구: hand_off revise_job answer_question cancel_job job_status   │
│ transcript: 사용자 입력, 답, gw.report(보고), gw.note, gw.result   │
└──────▲───────────────────────────────┬──────────────────────────┘
       │ push: job task만 Lead에 씀     │ hand_off (작업마다 1개, 동시 무제한)
       │ (깨움 / 알림 / 운영 기록)       ▼
       │        ┌─ task gw.job (background) ─────── 여러 개 ──────┐
       │        │ setup → handoff → watch(짧은 sleep 폴링) → 끝   │
       │        │ 완료 신호 검증(verify.ts)도 여기서              │
       │        └──────┬─────────────────────────────────────────┘
       │               │ 소유 (취소는 아래부터)
       │               ▼
       │        ┌─ Lane conversation (job 소유) ─────────────────┐
       └────────│ transcript = 메시지 로그                         │
     job이 읽음  │  ↓ gw.handoff gw.revise gw.answer  (Lead→Lane)  │
                │  ↑ gw.ask gw.progress gw.claim     (Lane 도구)  │
                │    gw.verify                       (job이 기록) │
                │ 도구: ask progress claim_done (+ subagent 플러그인)│
                └──────┬─────────────────────────────────────────┘
                       │ 소유 (foreground)
                       ▼
                 Subagent conversations (재귀 불가, Lane에게만 보고)

 task gw.egress (표면마다): Lead transcript → 사용자 스레드, 체크포인트 = 커서
 자체 상태 문서: 없음
```

## 그림 2: 상태는 어디서 나오나

```text
viewJob( job task 기록, Lane transcript·pi.live·pi.inbox, parked 여부 )  ← 읽기만
  ├ abort 표시 / aborted         → cancelled  (이후 무엇이 와도 그대로)
  ├ completed                    → done
  ├ failed                       → failed
  ├ parked (restart_limit)       → blocked(parked)
  ├ Lane 근거 없음               → cannot_verify
  ├ 열린 blocking ask entry      → blocked(needs_answer)   ← run 종료가 아니라 entry (규칙 R1)
  ├ claim 있고 verify 아직       → verifying
  ├ 마지막 verify 실패           → not_done  (Lead가 보완 판단)
  ├ 열린 비-blocking ask         → awaiting_answer (일은 계속)
  ├ 일 안 함 + 질문·claim 없음    → blocked(lane_idle_no_claim)
  └ 그 외                        → running
```

## 그림 3: 보고 (push + pull)

```text
Lane 사건            job이 Lead에          Lead 모델           사용자
─────────────────    ─────────────────    ────────────────    ─────────────
ask / blocked        input(followUp)      깨어나 판단          알림
verify 실패           input(followUp)      깨어나 보완 판단     알림
실패                  input(followUp)      깨어나 판단          알림
진척 (15분 1줄)       write(model 보임)    다음 턴에 앎         알림
완료 (verify 통과)    write: done → result 다음 턴에 앎         "끝났어요" → 결과
취소 완료             write                다음 턴에 앎         알림
handoff, 세부 결과    write(모델 안 봄)    운영자 기록만        -

pull: Lead가 job_status() → 모든 작업의 단계·최근 진척·지금 하는 일·Subagent·질문·검증 상태
```

## Shape

- **Lead 하나 (사용자 결정).** CoS의 전체 맥락과 주제 간 연결. 주제 스레드는 라우팅 키(`Origin.thread`). 맥락 증가는 Durable compaction·reset으로 다룬다(정책 미정).
- **작업 = background job task, Lane = job이 소유한 conversation.** 동시 작업 무제한(정책값 `maxConcurrentJobs`만 구현). 소유 트리 덕분에 작업 취소는 `abortTask(job)` 하나로 Subagent까지 아래부터 정리되고 재시작 후에도 유지된다(실험 2).
- **메시지 로그 = Lane transcript의 타입 있는 entry, 수신 확인 = Durable submission.** Lead→Lane은 `entry:{kind}`를 단 input submission(requestId로 중복 제거, steer). Lane→Lead 사실은 Lane 도구가 Lane transcript에 쓰고 job task가 읽어 Lead로 옮긴다. 자체 원장·수신 상태 문서는 없다.
- **job task가 Lead에 쓰는 유일한 코드다.** 모든 Lead 쓰기는 결정적 requestId를 단 `Lead.submit`(input = 깨움, write = 알림)이다. abort 표시 이후 job의 run commit은 Durable가 거부하므로 취소된 작업은 보고·검증·완료를 할 수 없다.
- **완료 = 주장 + 결정적 검증.** Lane의 `claim_done`은 주장일 뿐이다. job task가 `verify.ts`로 완료 신호를 실제로 읽고(파일 신호는 core, 다른 종류는 `SignalChecker` 플러그인, 모르는 종류는 실패로 닫힘), 결과를 `gw.verify`로 남긴다. 통과하면 완료, 실패하면 Lead를 깨워 결과를 주고 Lead가 `revise_job`이나 사용자 질문을 판단한다(자동 반복 없음).
- **사용자 입력은 steer 기본.** Lead가 도구 실행 중이면 그 run에 합류한다(실험 5).
- **`/cancel`은 Lead만 멈춘다 (사용자 결정).** `root.abort()`는 background 작업을 건드리지 않지만 Lead 대기열의 입력도 철회하므로 철회된 메시지를 알린다(실험 4). 작업 취소는 Lead가 `cancel_job`으로 판단한다.
- **실험 규칙:** R1 blocked는 entry에서 도출, R2 종료·취소 시 Lane 묘비, R3 감시는 sleep 폴링, R4·R5는 위 두 항목.
- **Pi 패키지:** durable(상태·task·conversation·inbox·복구·소유 트리), chord(`Context`, telemetry 헬퍼, 플러그인 적재 여부는 미정), telemetry(Harness 옵션, 저장된 trace carrier, `gw.inbound`/`gw.egress` span). 쓰지 않음: codemode, tool-search.
- **인터페이스 깊이:** 공개 면은 `createGateway`, `definePlugin`, `Surface`, `Command`, `SignalChecker`, `LaneDriver`, 계약 타입. task 단계, 폴링, 검증 실행, requestId 규칙, 묘비, 부팅 순서는 숨는다.
- **일부러 뺀 것:** 자체 상태 문서·원장·수신 상태(uncertain/refused), Relay task, reconcile, 우선순위·스케줄링, 맥락 fork, 반복 실패 한도, 외부 하네스 Lane 구현, 대시보드.

## Synthesis decision

- **Base: r3c2** (Durable 최대 활용 후보 중 교차 판정 최고점 27, 기존 합성안 A 26). 자체 문서 없이 job task + Lane transcript + Durable submission으로 같은 요구를 덮는다.
- **사용자 결정으로 바뀐 것:** 한 작업 → 동시 작업, 완료 신호와 검증 추가(r3c2에는 없음: `verify.ts`, `gw.claim`/`gw.verify`, phase `verifying`/`not_done`), push+pull 보고와 깨움/알림 구분, steer 기본, `/cancel` = Lead 취소와 `cancel_job` 분리, Lead 하나.
- **실험으로 바뀐 것:** r3c2의 "blocked = run 종료" → entry 도출(R1), "watch는 긴 phase 대기" → sleep 폴링(R3), Lane 묘비 추가(R2).
- **Graft:** r3c1의 정확한 답 전달(submission `answer` EntryId), r3c3의 `LaneCaps`와 외부 Lane 어댑터 모양, A의 Lane 근거 층 구분(축소: `laneBusy`·parked), r3c1의 Subagent 재귀 차단.
- **이 문서가 새로 정한 것(근거 약함, 확인 필요):** Lead 쓰기를 전부 submit(write/input)으로 하는 규칙(mid-run appendEntry의 순서 위험 회피), 깨움/알림 분류표, 키(`JobKey`)와 `group`.

## Tradeoffs accepted

- 실험적 Durable 문서 모양(`pi.live`, `pi.inbox`, `ConversationView`)에 결합한다. 대신 원장·Relay·reconcile이 사라진다. 버전 고정과 업그레이드 전 백업이 필수.
- 상태 변경 이력은 Lead의 note 흐름으로만 남는다. Durable는 task의 최신 기록만 보관하므로, 알리지 않은 전이는 telemetry에만 있다.
- `uncertain`/`refused` 수신 상태가 core에 없다. 재전송이 위험한 외부 Lane은 어댑터가 `gw.lane.status{unknown}`으로 표시한다.
- 진척 반영은 폴링 간격(`pollMs`)만큼 늦다. 폴링 비용은 작업 수에 비례한다(미측정).
- Lead 쓰기와 job 체크포인트가 같은 commit이 아니다. requestId 중복 제거로 재시도를 안전하게 만든다(실험 3에서 note 1개 확인).
- 알림 문구는 템플릿이 기본이라 딱딱하다.

## Alternatives considered

1. **A: 자체 메시지 원장 + Relay + LanePort** (`alt/round2-message-ledger/`). 경계 객체가 명시적이고 `uncertain`·재생 가능한 이력이 있으나 Durable inbox·requestId·abort와 기능이 겹쳐 같은 사실을 두 곳에 적는다(맞추는 reconcile 필요). 사용자의 "Durable 최대 활용" 결정으로 탈락.
2. **r3c1: 질문마다 child task + AskSlot 문서.** blocked를 Durable `waiting`으로 표현하지만 task는 바깥 답으로 끝낼 수 없어 문서 우편함이 필요하다. 개념이 더 많다.
3. **r3c3: Lead transcript를 로그로, 틱 폴링 앵커.** 로그가 Lead에 몰려 CoS 맥락을 오염시킨다.
4. **대화 하나 + 모델 호출 task (`alt/c3-*`).** Lead/Lane 분리 결정과 충돌.

## Open questions and risks

1. **미검증 Durable 가정 (가장 하중 큼):**
   - ~~기본 모델이 있는 배치에서 `model:null` 묘비가 통하는지~~ 확인됨(실험 6): Durable에는 전역 기본 모델이 없고 재시작 후에도 묘비 유지. 단 Lane 생성 시 모델을 명시적으로 넣어야 한다.
   - ~~Lane 도구의 `appendEntry`가 Lane 자신의 run 중에 순서를 깨지 않는지~~ 확인됨(실험 7): kind/data-only entry는 모델 맥락에 안 들어가고 도구 결과 순서도 유지. transcript 순서는 commit 순서라 `call` 키로 판단.
   - `onYield` 1회 재촉의 memo 범위
   - Chord `PluginRef`와 `definePlugin`의 관계: chord로 플러그인을 적재할지, chord는 `Context`만 쓸지. 플러그인 경계 단계에서 결정.
2. **실제 모델에서의 행동:** 혼합 라운드 빈도, `claim_done` 누락 빈도(엄격 규칙: claim 없이 쉬면 blocked(lane_idle_no_claim)), Lead가 `job_status`를 부르지 않고 단정하는 빈도.
3. ~~**폴링 간격과 비용**~~ 측정함(실험 8): 작업 50개·0.2초 폴링에서 CPU 8% 이하, Lead 응답 영향 없음, 저장 크기 증가 없음. 남은 것: 긴 Lane transcript의 읽기 비용(커서 이후만 읽게 구현), `pollMs` 기본값(1초 제안).
4. **침묵 알림이 Lead를 깨워야 하나** (지금은 알림만).
5. **명령 신호의 허용 범위:** 플러그인 allowlist 안. 1st core에는 파일 신호만.
6. **Lane 맥락 전달:** 최근 대화 원문 발췌(기본) vs Lead fork.
7. **compaction·reset 정책:** Lead 하나가 계속 커진다.
8. **미측정 비용:** Lead 대기열에 보고가 많을 때의 응답성. 깨움 보고가 사용자 대화와 같은 줄에 선다.

## Next implementation step

(구현 승인 후) `contract.ts`의 `viewJob`을 표 기반 테스트로 먼저 쓴다(R1 혼합 라운드, 취소 흡수, claim→verify 실패→revise, 열린 질문 두 종류). 그다음 `gw.job` task를 faux provider로 묶어 위 1번 가정을 실험하고, SIGKILL 반복 시험을 동시 작업 여러 개로 늘린다.
