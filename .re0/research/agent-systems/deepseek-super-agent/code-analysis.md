# dsh-superagent 프로토타입 코드 수준 분석 노트

상태: **읽기 기록.** 설계 결정이나 구현 승인이 아니다. 글(`reading-notes.md`)이 "무엇을 주장하는가"라면 이 노트는 "코드가 실제로 무엇을 하는가"다. 사용자는 Ragna 구현이 이 구조의 형태로 갈 가능성이 높다고 했다. Ragna 쪽 대응은 15절에 **제안**으로만 적는다.

## 0. 범위, 방법, 신뢰도

| 항목 | 내용 |
| --- | --- |
| 대상 | https://github.com/deepseek-ai/dsh-superagent-prototype , 커밋 `6337fc823ce20251c8de8085948165c81aaa701e` (얕은 클론, 추적 파일 216개, 약 37,000줄, MIT). README는 "연구용 프로토타입, 공식 제품 아님, 글의 일부 설계는 미구현"이라고 밝힌다. |
| 방법 | 읽기 전용 에이전트 3명이 영역을 나눠 읽었다(코어 / 앱·실행기 / 정책·소스·프롬프트·부재 점검). 코드는 한 줄도 실행하지 않았다. |
| 검증 | 에이전트 보고 중 핵심 주장 14개를 내가 클론에서 직접 다시 열어 대조했다(코어 6, 앱 8). 내용은 14/14 일치했다. 코어 보고의 줄 번호는 `model.ts`·`ports.ts`에서 13~23줄 어긋나 있었다. |
| 인용 규칙 | 이 노트의 `path:line`은 **작성 시점에 `grep -F`로 다시 구한 번호**다(커밋 고정). 에이전트가 단 번호를 그대로 옮기지 않았다. 줄을 못 찾은 인용은 `path:?`로 남겨 표시한다. |
| 태그 | **[code]** 코드, **[doc]** 저장소 문서(`docs/`), **[글]** 글 본문, **[추론]** 내 해석. ✔는 내가 직접 다시 열어 확인한 항목. |
| 한계 | 에이전트 보고에서 온 [code] 항목 중 ✔가 없는 것은 "에이전트가 읽고 인용했다"는 뜻이지 내가 전수 확인했다는 뜻이 아니다. 질문받았을 때 결정적인 수치와 부재 주장은 ✔를 붙였다. |

## 1. 저장소 지도

[code] 상위 구조(문서 `docs/007-architecture.md`의 모듈 표와 클론의 파일 목록을 합친 것):

| 경로 | 역할 |
| --- | --- |
| `src/core/` | 도메인 코어. I/O 없음(Node 해시 외 외부 import 없음 [doc]). `engine.ts`(단일 진입점)와 5개 부품 `intake`·`evals`·`tickets`·`assignments`·`replies`, 타입은 `model.ts`, 포트는 `ports.ts`, 상태 표는 `stage.ts`. |
| `src/app/` | 조립과 어댑터. `runtime.ts`(조립 루트), `store.ts`(SQLite), `effects.ts`(내구성 큐), `outbox.ts`, `passes.ts`, `sessions.ts`, `settings.ts`, `prompts.ts`, `assessment.ts`, `http.ts`, 그리고 도구 정의 `tools/main.ts`·`tools/executor.ts`. |
| `src/executor/` | `dsh.ts`(DshExecutor: 티켓당 워커 세션·디렉터리), `background.ts`(워커의 백그라운드 작업 관리). |
| `src/sources/` | Source 플러그인(GitHub, Feishu)과 `SourceKind` 프로토콜. |
| `src/policy.ts`, `admission.ts` | 게이트, 승인 표, 정책 버전. |
| `src/client/` | 패널(React). |
| `src/infra/` | CLI 전송, 환경, 헬스 보드, 텍스트 유틸. |
| `prompts/`, `skills/` | 내장 프롬프트 부품과 스킬. |
| `docs/000~008`, `tests/` | 번호순 문서, 테스트(가장 큰 것: `tests/runtime.spec.ts` 1,796줄, `tests/core-engine.spec.ts` 1,621줄). |

[code] 가장 큰 구현 파일은 `src/executor/dsh.ts`(673줄), `src/app/migration.ts`(616줄), `src/core/tickets.ts`(423줄), `src/sources/github.ts`(459줄)이다(클론의 줄 수 집계 ✔).

[doc] 의존 규칙: `src/core`는 바깥을 import하지 않고, `src/sources`는 `src/app`을 import하지 않으며, 각 상태에는 **쓰는 쪽이 하나**다(Engine이 Trigger·Thread·Decision·Ticket·Assignment를, Settings가 설정을, Effects가 effect 행을, Outbox가 영수증을, 헬스 항목은 그것을 신고한 부품 하나가 쓴다).

## 2. 도메인 모델 (타입)

모두 [code]이며 `src/core/model.ts` 기준이다. 필드 이름은 정확하다.

- **Trigger:** `id`, `source`, `threads: ThreadRef[]`(첫 번째가 primary), `actor`, `human: boolean`(사람 vs 봇·CI), `addressed?: 'mention'|'direct'`, `at`, `text`, `channel?`, `url?`, `meta`. 한 번 저장되면 불변.
- **TriggerDisposition:** `filtered?`, `evalId?`, `decisionId?`, `fanout: string[]`(도달한 티켓 id), `context?`, `requeued?`, `handbacks?`, `acked?`. 트리거마다 "어디로 갔는가"의 감사 기록.
- **Thread:** `key`, `subscriptions`, `context?`(맥락만 따르는 티켓), `correlated`, `pending`(Eval 대기 트리거), `evaluating?`(진행 중 Evaluation), `expired?`(연속 만료 횟수), `meta`.
- **Evaluation:** `triggerIds`, `primary?`(가장 강한 허용 트리거), `strength`, `actor`, `basis: MandateBasis`, `policyVersion`, `startedAt`, `delivered?`, `deadline`, `pausedAt?`.
- **Decision:** 종류 src/core/model.ts:190는 `ignore | accept | reopen | stop | unavailable`. `reopen`을 기록하는 코드 경로는 없다(죽은 잔재, 아래 불일치 참고).
- **Mandate:** `strength`, `policyVersion`, `basis`, `actor`, `scope`. **불변.** 기본 `via`는 `addressed | followup | admission | bot`이고 코드에는 구버전 호환용 `listed`와 `authority`가 남아 있다.
- **Ticket:** `mandate`, `channels`, `ended?{at, by, outcome, reason?}`, `attention?`, `assignments[]`, `inputs[]`, `undelivered[]`, `follows?[]`, `execution?{name, directory, assignment}`, `delivery?`(마지막 입력 전달 실패). `TicketOutcome = completed | merged | closed | dropped | stopped`.
- **Assignment:** `state: pending|running|ended`, `report?{state, summary, at}`. `ReportState = progress | waiting | ready | blocked | failed | dropped`.
- **TicketInput(판별 유니온):** `trigger`(`human?`, `context?`, `readAt?`), `policy-changed`, `reopen`(레거시), `resumed`, `text`, `note`.

핵심 술어(모두 `model.ts`): `followupOwners`(사람의 후속 메시지를 누가 판단하나), `waitsForPerson`(최신 보고가 blocked/failed이고 그 뒤로 사람 메시지가 없음), `settled`(결정이 요청을 해결했나).

## 3. 요청 한 건의 생애 (정상 흐름)

[doc + code] 

1. **수신.** Source가 Trigger를 만들어 `Passes.receive` → `Engine.receive`로 넣는다. 한 트랜잭션 안에서 (a) 같은 id는 `duplicate`로 거른다, (b) Source 범위 밖이면 `filtered`로 기록만 한다, (c) Thread와 연관 Thread를 갱신한다, (d) **구독 중인 모든 티켓에 컨텍스트로 팬아웃**한다(봇·CI 포함, 권한은 주지 않음), (e) 어느 티켓도 소유하지 않는 트리거만 primary Thread의 `pending`에 쌓아 Eval 대상으로 둔다.
2. **패스(2초 주기).** `Passes`가 `effects.kick()` 뒤 `engine.evaluateDue()`를 돈다. Thread마다 Eval은 **동시에 하나**이고, 대기 중이던 트리거 전부가 한 배치가 된다. 배치의 각 트리거는 `policy.gate`를 거치고, 가장 강한 것이 Evaluation의 strength·actor·basis가 된다.
3. **후보 전달.** Eval이 시작되면 `Assessor.request`가 `assessment` effect를 큐에 넣는다. 핸들러가 후보 카드를 **메인(라우터) 세션의 현재 turn에 steer**하고, 그제서야 Eval 마감 시계가 돈다(`candidateDelivered`).
4. **결정.** 라우터 LLM이 명시 요청은 `orchestrator_route`로, 추론 후보는 `orchestrator_eval`·`orchestrator_eval_read`로 읽고 `orchestrator_eval_decide`로 결정한다. **accept**는 한 트랜잭션에서 Decision, Ticket(+Mandate), 첫 Assignment, 구독, 확인 메시지(outbox), 실행기 launch effect를 모두 만든다.
5. **실행.** `launch` effect가 워커 디렉터리를 준비(준비 명령)하고 워커 세션 `worker-<ticketId>`를 만들어 할당 메시지를 보낸다.
6. **보고.** 워커는 `orchestrator_report`로 상태를 알린다. 보고와 라우터로의 relay는 같은 트랜잭션에서 기록된다. 사람의 결정이 필요한 질문은 구조화 필드로 올리고, 라우터가 그대로 전달한다.
7. **후속 메시지.** 이미 구독된 Thread의 이후 메시지는 **라우터 LLM turn 없이** 코드가 `delivery` effect로 워커에게 바로 보낸다. 사람의 메시지는 그 티켓의 워커가 판단하고(처리·확인 `orchestrator_ack` 또는 `orchestrator_trigger_handback`), 라우터는 `follow_up` 통지만 받는다.
8. **종료.** 워커의 `ready`·`dropped` 보고, 사람의 stop, 또는 팔로우 중인 PR의 병합·종료로 끝난다. 끝난 티켓도 구독을 유지하고, 사람의 메시지는 같은 Mandate로 되살린다(사람이 멈춘 티켓은 제외).

## 4. 권한: 게이트, 승인 표, 수락 모드, Mandate 재검증

### 4.1 두 경로 [doc `docs/002-authorization.md`]

Trigger는 두 경로로 갈라진다. **Eval 경로**는 "새 일을 시작해도 되는가"를 판단하고, **구독 경로**는 "이미 맡은 일을 계속"시킨다. 구독된 Thread의 모든 메시지(봇·CI 포함)는 게이트나 허용 목록 검사 없이 구독한 티켓에 **컨텍스트로** 전달된다. 이 전달은 새 권한을 주지 않는다. 티켓은 자기 Mandate 범위 안에서만 움직인다. 사람의 메시지가 티켓 자신의 Thread에 오면 그 티켓의 **워커가 판단**하고(Eval 없음), 라우터는 `follow_up` 통지를 받아 **중단만** 할 수 있다.

### 4.2 게이트 알고리즘 [code ✔ `src/policy.ts`]

사람의 Trigger는 src/policy.ts:191 에서 아래 순서로 판정한다(첫 일치 승).

1. **허용 목록 + 지목(addressed)** → `explicit` (`via:'addressed'`). 표를 보지 않는다.
2. 그 밖에는 셀을 정한다: `admissionCell(allowed, addressed)`. 지목되지 않은 메시지는 Source가 그 범위의 **모든 메시지를 관측**할 때만 표를 쓴다(`receivable = addressed || (listened && observed)`).
3. 표 값이 `explicit`이면 **여기서 확정**한다. 티켓이 있는 Thread에서도 "후속 메시지"로 약화되지 않게 하려는 의도가 코드 주석에 있다.
4. **후속 메시지 강도:** 직접 메시지(DM)에서 허용 목록 밖 사람이면 제외하고, `(allowed || mode !== 'off')`이며 그 Thread에 티켓이 참여 중(`participating`)이면 `via:'followup'`, 강도는 `allowed ? 'explicit' : 'inferred'`.
5. 표 값이 `inferred`이고 `mode !== 'off'`면 `inferred` + `observation:{mode}`.
6. 거절 사유: `!allowed` → `not_a_member`, 표가 ignore → `admission_ignored`, 그 외 → `no_mention`.

`participating`은 "Thread의 구독자와 전달된 티켓 중 `thread.context`(맥락 전용 목록)에 없는 것이 하나라도 있는가"다 [code ✔ `src/policy.ts`, 직접 열어 확인]. 맥락만 따라가는 티켓은 후속 메시지 강도를 만들지 못한다.

봇·시스템 이벤트는 src/policy.ts:171 ✔ 가 맡는다. 발신자 id가 있는데 해당 Source의 **봇 목록에 없으면** `not_human`으로 거절한다. 범위가 듣는 곳이어야 하고 `addressed`이거나 `observed`여야 한다. 봇 목록에 있으면 `mode`가 off일 때 거절, 아니면 `inferred`(`via:'bot'`, `observation:{mode}`). 발신자 id가 없는 시스템·CI 이벤트는 `unlistedUnaddressed` 셀이 `inferred`이고 `mode !== 'off'`여야 통과한다(`via:'admission'`). **봇은 명시 요청도, 중단도 만들 수 없다.**

| 강도 | 경우 |
| --- | --- |
| explicit | 허용 목록의 사람이 지목, 또는 티켓이 있는 Thread의 허용 목록 사람의 후속 메시지, 또는 표가 explicit인 칸 |
| inferred | 허용 목록 밖 사람의 후속 메시지(표가 explicit이 아닌 한), 표가 inferred인 칸, 목록의 봇 |
| 미허용 | 목록 밖 봇, 표가 ignore인 모든 것, `mode=off`일 때 모든 inferred 경로 |

### 4.3 승인 표 [code ✔ `src/admission.ts`]

Source의 정책 부분마다 승인 표가 있고, 행은 "수신 범위"(Feishu는 설정된 채팅·그 밖의 채팅·DM, GitHub는 새 Issue·새 PR·댓글·기본 브랜치 CI)다. 행마다 최대 3칸이다.

| 칸 | 선택지 | 기본값 |
| --- | --- | --- |
| `listedUnaddressed` (목록 안, 지목 안 함) | inferred, ignore | inferred |
| `unlistedAddressed` (목록 밖, 지목) | explicit, inferred, ignore | ignore |
| `unlistedUnaddressed` (목록 밖, 지목 안 함) | inferred, ignore | ignore |

기본값은 src/admission.ts:13 ✔. 불변식은 "목록 안 사람이 지목하면 항상 explicit(표 없음), 지목하지 않은 메시지는 절대 explicit이 될 수 없다"이다. 지목되지 않은 칸은 모든 메시지를 받는 범위(Feishu 채팅의 "전체 메시지", GitHub의 receive-all 스위치)에서만 의미가 있다. 표는 정책 버전의 일부다.

### 4.4 수락 모드와 규칙 [code ✔ `src/policy.ts`]

- 모드: src/policy.ts:84 ✔. **기본은 `observe`.** 명시 요청은 모든 모드에서 동작한다.
- `assessmentOutcome`: 평가는 **켜진 규칙 하나하나에 정확히 한 번** 판단을 내려야 한다(빠지면 예외). accept는 `directionAllowed`(`implementation_requested && target_basis !== 'undetermined' && !requires_design_decision`)를 통과하고, 일치한 규칙이 하나 이상이며, `intent_evidence`가 있어야 한다. 아니면 각각 `directionUnsettled`·`noRuleMatched`로 ignore된다.
- **observe 모드의 핵심:** 추론 후보인데 모드가 `auto`가 아니면 accept 대신 `ignore` + `audit.would_accept:true` + `proposal`로 기록한다(사유 코드 `observed`). 즉 "했을 일"만 남기고 아무것도 실행하지 않는다. 운영자가 기록을 검토한 뒤 `auto`로 올리는 것이 의도된 절차다.
- 내장 규칙 하나가 기본으로 켜져 있다: src/policy.ts:64 ✔ — 간격·정렬·넘침·스타일 같은 국소 시각 수정, 목표가 명시되었거나 객관적 기존 표준이 있을 때만.
- 규칙의 `ruleName` ≤100자, `ruleInstruction` ≤2000자, 평가 타임아웃 30~600초, `maxWorkers` 1~16 등 한도는 `src/limits.ts` [에이전트 보고].

### 4.5 정책 버전과 Mandate 재검증

- src/policy.ts:111 ✔ 와 규칙·모드·Source 정책 부분을 합쳐 해시한다(`key(POLICY_REVISION, JSON.stringify({rules, mode, sources}))`). 모델, 동시성, pause, 폴링 설정은 버전에 포함되지 않아 판정을 무효화하지 않는다.
- 버전이 바뀌면 진행 중 Eval은 폐기·재큐잉되고, 영향받는 **살아 있는 티켓에만** `policy-changed` 입력이 간다. **Mandate는 즉시 철회되지 않는다.**
- src/policy.ts:213 ✔ 는 **끝난 티켓이 되살아나기 직전**에 쓴다. 규칙은 다음과 같다.

| Mandate의 `via` | 유지 조건 |
| --- | --- |
| (모두) | 그 Source가 아직 그 Thread를 듣는다 |
| `followup` | explicit이면 통과. inferred면 `mode=auto`이고 매칭된 규칙이 전부 켜져 있음 |
| `bot` | 그 봇이 아직 봇 목록에 있고, 관측 검사 통과 |
| `admission` | 보낸 사람의 **현재 칸**이 원래 강도 이상을 준다(목록에 새로 들어갔으면 칸이 옮겨감, 목록에서 빠졌으면 실패). explicit이면 여기서 통과, 아니면 관측 검사 |
| `addressed`, `listed` | **보낸 사람이 허용 목록에 계속 있어야 한다** |
| 관측(inferred) 기반 | `mode=auto`이고 매칭된 규칙이 켜져 있어야 한다 |

(에이전트 C는 마지막 두 줄을 "범위 검사만 한다"고 보고했지만 틀렸다. 코드 마지막 분기 `else if (basis.via !== 'bot' && !allowedSender(...)) return false`가 허용 목록을 요구한다.)

- `policyEffects`는 열린 티켓마다 (a) 매칭된 규칙이 꺼졌거나 바뀜, (b) 옛 정책은 통과시키던 Mandate를 새 정책이 통과시키지 못함(`requesterAllowed:false`), (c) inferred인데 `auto`에서 비-`auto`로 바뀜(`proactive:false`)을 계산해 알림 입력을 만든다.
- **되살리기와 중단:** 사람의 메시지가 끝난 티켓의 Thread에 오면 같은 Mandate로 재개된다(Eval·Decision 없음, 보낸 사람 무관). **봇·CI는 깨우지 못한다.** 사람이 멈춘 티켓은 영구히 끝난 채로 남고, 같은 Thread에서 새 일을 시키려면 새 accept가 필요하다. Mandate를 바꾸는 연산은 accept(생성), 사람의 stop(철회), 재검증 실패(폐기) 셋뿐이다.


## 5. 티켓·Eval 상태기계

### 5.1 티켓 상태

- **open/ended**는 `ended` 필드 유무로만 결정된다. `Tickets.end`만 `ended`를 쓰고 멱등이다 src/core/tickets.ts:355. 사람의 stop은 `by:'human', outcome:'stopped'`이며 Mandate를 철회한다. 실행기 쪽 종료는 `completed`·`merged`·`closed`·`dropped`.
- **재개:** 사람의 메시지가 구독 Thread에 도착하면(봇·CI는 안 깨움) `Tickets.wake`가 `Mandate`를 현재 정책으로 재검증하고, 통과하면 새 Assignment를 만들고 `resumed` 입력을 앞세운다. 재검증 실패면 메시지를 놓아주어(letGo) 일반 후보처럼 Eval로 간다.
- **소유(ownership):** 사람의 후속 메시지는 그 Thread를 구독한 티켓들이 **소유**하고, 소유자가 있는 동안 Eval을 타지 않는다. 라우터는 그 메시지에 stop만 할 수 있다. 워커가 `handback`하면(티켓당 한 번, 이유 필수) 소유가 풀리고 새 Eval 후보가 된다 src/core/model.ts:75.
- **끝날 때 미확인 메시지 방출:** 티켓이 끝나면 워커가 읽지 않았거나 확인·답변·handback하지 않은 사람의 메시지는 다른 소유자가 없을 때 Eval로 돌려보낸다. 사람의 stop 메시지 자체는 자동 재평가하지 않는다.
- **화면용 단계(`ticketStage`)**는 첫 일치 규칙으로 `person/delivery → person/answer → person/review → person/blocked·failed → working/queued → idle → working` 순이다 src/core/stage.ts:9. `canRetry`는 src/core/stage.ts:24. 단계 표는 `tests/stage.spec.ts`가 행 단위로 고정한다.

### 5.2 Eval

- **재시도 규칙:** src/core/evals.ts:19 ✔. 마감이 지나면 트리거를 다시 큐에 넣고, 연속 3번째 만료에 `unavailable`(`timeout`)을 기록한다.
- **마감 계산:** 후보가 라우터에게 **전달된 시점부터** 센다. 전달 전에는 만료되지 않는다. 일시정지 중에는 마감이 멈추고, 재개되면 정지한 길이만큼 뒤로 밀린다.
- **정책 변경:** 진행 중인 Eval은 폐기되고 `unavailable(policyChanged)`가 기록되며 트리거는 새 정책으로 다시 큐에 들어간다.
- **결정 종류:** `accept | stop | ignore | unavailable`. 추론 상태의 stop은 `ignore(stopNotExplicit)`로 기록된다 src/core/evals.ts:298 ✔. 이미 티켓을 만든 트리거는 두 번째 accept가 오면 이전 Decision을 그대로 돌려준다(멱등).
- **직접 Eval:** 명시 요청을 위한 게이트 전용 Eval(`directEval`)이 진행 중 Eval과 나란히 즉시 결정될 수 있다.

## 6. 실행 계층

### 6.1 라우터(메인) 세션과 워커 세션 [code]

- 두 세션 모두 DeepSeek Harness(DSH)의 Session이다. 역할 프리셋은 `dsh-superagent-router`와 `dsh-superagent-worker`(번들 패치 `cordis.patch.yml`에서 정의, 이 파일 내용은 직접 읽지 않았다).
- **라우터는 셸을 가진다.** 허용 도구가 `['skill','bash','read','read_image','job_output','job_list','job_kill']`로 제한되고 src/app/sessions.ts:263 ✔, `noWait` 가드가 `sleep`, 30초 초과 `timeoutMs`, 5초 초과 `job_output` 대기를 거부한다 src/app/sessions.ts:70 ✔. 글이 말한 "Bash 없이 돌릴 수도 있다"와 달리 **프로토타입의 라우터는 제한된 셸을 가진다**.
- **라우터 도구(14개)** ✔: `orchestrator_read`, `orchestrator_route`, `orchestrator_ticket_retry`, `orchestrator_ticket_request_status`, `orchestrator_ticket_note`, `orchestrator_trigger_requeue`, `orchestrator_eval`, `orchestrator_eval_read`, `orchestrator_eval_decide`, `orchestrator_reply`, `orchestrator_thread_unsubscribe`, `orchestrator_settings_save`, `orchestrator_policy_sync`, `orchestrator_prompts_save`.
- **워커 도구(6개)** ✔: `orchestrator_read`(자기 티켓), `orchestrator_ack`, `orchestrator_thread_unrelated`, `orchestrator_thread_follow`, `orchestrator_trigger_handback`, `orchestrator_report`. 워커의 작업 도구는 `WORK_TOOLS` 허용 목록으로 한정되고 src/app/sessions.ts:61 ✔, 티켓이 끝나면 도구가 막힌다. 워커는 사람이 없는 상태로 일한다(`ask_user_question` 등 제외).
- **라우터는 기술 판단을 하지 않는다**(프롬프트 규칙, 9절). 라우팅 노트는 30단어 이하이고 원문 트리거 참조는 호스트가 항상 붙인다.

### 6.2 DshExecutor [code]

- **launch 흐름:** 티켓·할당이 아직 유효한지 재확인 → 디렉터리가 없으면 준비 명령을 `sh`로 한 번 실행(제한 src/executor/dsh.ts:28 ✔; 실패하면 티켓이 즉시 failed, 자동 재시도 없음) → 워커 세션 생성/재사용 → 대기 중이던 입력의 옛 inbox 사본 제거 → 할당 메시지 전송(JSON 카드: 티켓 id·제목, 할당 텍스트 1,500자 이내, 트리거 카드 600자 이내).
- **슬롯(WorkerSlots):** `executor.maxWorkers`가 상한이고, **사람의 메시지로 깨우는 경우에 한해 슬롯 하나를 더 쓸 수 있다**. 깨우기가 새 launch보다 우선한다. 봇·CI 입력은 일반 슬롯이 비어야 깨운다.
- **백그라운드 작업:** 워커의 turn이 끝난 뒤에도 셸 잡이나 서브에이전트가 돌면 티켓은 슬롯을 유지한 채 working으로 남는다. 한 turn 뒤 최대 src/executor/dsh.ts:32 ✔(30분)까지 기다리고, 넘기면 셸 잡을 죽이고 waiting으로 보고한다(서브에이전트는 계속 허용). 사람에게 넘길 때(`ready`·질문·blocked·failed)는 슬롯을 즉시 반납하고 서브에이전트는 멈추며, 셸 잡(예: 검토용 서버)은 할당이 끝날 때까지 남을 수 있다.
- **일시적 실패:** HTTP 408·429·5xx와 연결 거부·리셋·타임아웃은 일시적 실패로 보고 `TRANSIENT_TRIES = 3`회 재시도한다(백오프 15초 시작, 2배 증가) src/executor/dsh.ts:30 ✔. 그 밖의 실패와 준비 명령 실패는 재시도 없이 티켓을 실패 처리한다.
- **재시작 복구:** `resume()`이 오래된 티켓 순으로 실행 중이던 워커를 취소하고 `assignmentInterrupted`로 알린다. 코어가 복구 노트 src/core/assignments.ts:21와 함께 새 Assignment를 시작한다(작업 디렉터리·git 이력·GitHub를 먼저 확인하고 이미 끝난 외부 동작은 반복하지 말라는 지시). 보고를 마친 Assignment는 세션을 그대로 둔다. 종료 시 백그라운드 정리는 최대 src/executor/dsh.ts:34 ✔(10초) 기다린다.
- **읽음 계산(`inputsRead`):** 워커 세션이 메시지를 히스토리로 가져간 시점(`user/message` 이벤트)을 읽음으로 보고, 그 뒤 보고나 turn 종료가 따라야 "읽었다"고 센다. 이 값이 "티켓 종료 시 어떤 메시지를 Eval로 돌려보낼지"를 정한다.

### 6.3 MasterAssessor (추론 후보 평가) [code]

라우터는 평가용 읽기 도구(`orchestrator_eval`·`orchestrator_eval_read`)로 **제한된 컨텍스트**(트리거 본문 4,000자, 관련 티켓, 정책 버전, Thread 창: 처음 5개와 트리거 주변 5개 등)를 읽고 `orchestrator_eval_decide`로 결정한다. accept에는 worktree 이름(`WorktreeNameSchema`: 영문 소문자 kebab 1~4단어, 32자 이하. 스키마상 `optional`이지만 `prompts/dispatch.md`가 accept에 포함하라고 지시한다 ✔), 의도 근거(`intent_evidence`, 700자 이하), 확인 문구가 따른다. 결정은 `engine.decide`가 현재 정책으로 다시 검증한다.

## 7. 영속성과 내구성

### 7.1 Store (SQLite)

- `node:sqlite` DatabaseSync, 파일 권한 0600. **`PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL`** src/app/store.ts:64 ✔. `busy_timeout`은 설정하지 않고 단일 프로세스를 전제로 한다.
- 도메인 레코드는 **JSON 한 덩어리**로 저장한다(`trigger`, `disposition`, `thread`, `ticket`, `decision`, `outbox`, `kv`, `effect`, `trigger_thread`). 작업 집합(열린 티켓, 활성 Thread, 구독 Thread, 미전송 outbox 등)은 **생성 컬럼 + 부분 인덱스**로 만든다.
- **트랜잭션:** 중첩 `SAVEPOINT`(`orchestrator_atomic_<level>`)로 구현하고 src/app/store.ts:144, `afterCommit(action)`은 가장 바깥 커밋 뒤에만 실행된다(롤백이면 버려진다).
- **스키마 버전:** src/app/migration.ts:20 ✔, 지원 최소 10. 더 새로운 DB와 10 미만은 거부한다. 10→11 이전은 생성자 안 한 트랜잭션에서 전 레코드를 새 모양으로 다시 쓴다.
- **보존 정책 없음:** 오래된 trigger·decision·outbox 행을 지우는 코드는 없다(문서가 명시, 코드에서도 마이그레이션 외 삭제 없음 [code, 에이전트 보고]).
- **검색:** SQLite FTS가 아니라 `LIKE` + `json_extract`다.
- **단일 인스턴스 보장:** 상태 디렉터리에 `proper-lockfile`로 잠금을 건다(만료 30초) src/app/runtime.ts:93 ✔. 잠금이 깨지면 런타임 헬스가 error가 되고 수명 신호가 abort된다. 생성자가 실패하면 Store를 닫고 잠금을 푼다.

### 7.2 Effects (내구성 큐)

- **원칙:** 도메인 명령은 **트랜잭션 안에서 외부 작업을 큐에 넣기만** 하고, 어댑터가 커밋 뒤에 수행한다(`Executor.start/deliver/stop`, `Outbox.send`, `Assessor.request`가 모두 이 형태). 그래서 "결정은 저장됐는데 효과는 안 일어난" 상태가 없고, 재시작하면 남은 행을 다시 집는다.
- **행:** `(kind, key)`가 기본키, `value`, `seq`(큐 위치), `generation`, `attempts`, `error`, `due`, `since`. 같은 `(kind,key)`가 대기 중이면 **합쳐진다**: 위치는 유지하고 payload와 마감을 바꾸며 `generation`을 올리고 `attempts`를 0으로 돌린다. `generation`은 실행 중인 시도가 더 새로운 행을 지우지 않게 막는다.
- **핸들러 옵션:** `limit`(동시 수, 기본 1), `retry=[초기, 최대]` 기본 src/app/effects.ts:70 ✔, `ordered`(가장 오래된 행 뒤에 줄을 세움, 동시성 1), `quiet`(실패해도 헬스를 error로 만들지 않음).
- **백오프:** `due = now + min(최대, 초기 * 2^min(attempts,16))`. 던지는 `Later`(src/app/effects.ts:5 ✔)는 실패로 세지 않고 `retry[0]` 뒤로 미룬다(예: 워커 슬롯 없음, Source가 꺼짐). 종료(drain) 중에는 실행 중 행을 건드리지 않아 다음 시작 때 이어진다.
- **헬스:** 같은 행이 연속 src/app/effects.ts:7 ✔번 실패하면 그 kind의 헬스가 error가 된다(`delivery`는 `quiet`).
- **6개 kind:**

| kind | 핸들러 | 하는 일 | 동시성 | 재시도 |
| --- | --- | --- | --- | --- |
| `assessment` | MasterAssessor | 후보 카드를 라우터 turn에 steer, 이어서 마감 시계 시작 | 4 (정지 중 0) | 2초→60초 |
| `launch` | DshExecutor | 준비 명령, 세션 생성, 할당 메시지 | 빈 슬롯 수 (정지 중 0) | 5초→300초 |
| `delivery` | DshExecutor | 대기 입력을 실행 중 워커에 순서대로 전달 | 4 (정지 중 0) | 2초→60초, `quiet` |
| `relay` | Sessions | 워커 보고·질문·후속 통지를 라우터에 steer | 1, 순서 보장 | 2초→60초 |
| `notice` | Sessions | 라우터를 깨우지 않고 통지 주입 | 1, 순서 보장 | 2초→60초 |
| `reply` | Outbox | Source Channel로 메시지 전송 | 1 (정지 중 0) | 5초→300초 |

### 7.3 Outbox [code]

- `send`는 한 트랜잭션에서 영수증을 `INSERT OR IGNORE`로 넣고 `reply` effect를 큐에 넣는다. **같은 메시지 id는 한 번만** 나간다.
- **순서:** 같은 티켓의 같은 대화로 가는 메시지는 앞 메시지가 나가거나 3번 연속 실패하기 전에는 뒤 메시지가 기다린다(`ticketId + channel.thread` 복합 키).
- **폐기 조건:** Source가 그 대화를 더 이상 듣지 않으면 `channelIgnored`, Source가 "영원히 받을 수 없다"(삭제된 Issue, 잠긴 대화, 회수된 메시지)고 답하면 `channelGone`. 폐기 사실과 사유·시각·티켓은 기록으로 남는다. Source가 꺼져 있으면 폐기하지 않고 기다린다.

### 7.4 멱등성 모음 [code]

| 대상 | 방법 |
| --- | --- |
| 도메인 id | `key(...)` = `sha256(JSON.stringify(values))`의 앞 32 hex src/core/ids.ts:3 ✔ — Eval, Decision, Ticket, 입력, 확인 메시지, 주의 요청 답변 id가 모두 입력에서 결정적으로 나온다. |
| Trigger | 같은 id 재수신은 `duplicate`. |
| accept | 같은 트리거 재결정은 기존 Decision 반환. `Evals.start`는 이미 티켓을 만든 트리거를 새 배치에서 뺀다. |
| 세션 메시지 | `AgentDelivery`가 `dsh-superagent:<requestId>` 메시지 id로 **요청 id당 한 번** 전달한다. 이력과 대기 inbox를 먼저 확인하고, 통지는 `notice:<name>:<hash>` 키를 쓴다. |
| Outbox | 메시지 id 영수증. |
| 첫 할당 | 메시지 id `assignment:<ticketId>`, 이후 `assignment:<ticketId>:<assignmentId>`. |

## 8. 설정·프롬프트 버전, 헬스, HTTP

- **설정:** 블록별 리비전(`policy`, `eval`, `executor`, `source:<id>`, 별도 `pause`)으로 낙관적 동시성을 쓴다. 저장 출처는 `panel | tool | sync`이며 **실행 환경 필드와 Source 계정 필드는 `panel`만** 바꿀 수 있다(에이전트가 텍스트로 셸 명령을 바꾸지 못하게). 정책 버전이 바뀌면 같은 저장 트랜잭션에서 `policyEffects`를 계산해 영향받는 티켓에만 알리고 진행 중 Eval을 재시작한다.
- **프롬프트:** 번호가 붙은 스냅샷(`prompt-version:<n>`)과 포인터. 내장 부품의 덮어쓰기는 원래 기본 텍스트의 해시(`base`)를 함께 저장하므로, 업그레이드로 기본이 바뀌면 "Default updated"로 표시된다. 저장은 `baseRevision`이 낡았으면 `PromptConflict`로 거부된다. 세션은 **모델 요청마다** 최신 리비전을 읽고, 쓴 리비전을 영속 기록한다.
- **헬스 보드:** 항목마다 쓰는 부품이 하나다. `runtime`, `evals`, `models`, 각 effect kind, `worker`, 각 Source kind의 항목, `sync:<id>`.
- **HTTP 관리 API:** `/orchestrator/api/` 아래 GET 조회(state, overview, search, sources, settings, threads, decisions, tickets, policy/history, models, prompts)와 POST 조작(requeue, dismiss, retry, stop, pause, policy-sync, setup/check, prompts/preview), PUT 설정·프롬프트 저장. 루프백 전용, 요청 헤더 `x-orchestrator-request: 1` 필요, 본문 128KiB 제한.
- **도메인 이벤트 13종**(`trigger.received`, `eval.started`, `decision.recorded`, `ticket.created`, `ticket.resumed`, `ticket.ended`, `assignment.started`, `assignment.ended`, `thread.subscribed`, `thread.unsubscribed`, `trigger.requeued`, `trigger.followup`, `policy.changed`) 중 런타임이 알림으로 바꾸는 것은 `ticket.ended`, `trigger.requeued`, `thread.unsubscribed`, 사람의 `trigger.received`(후속 relay)뿐이다. 나머지는 소비자가 없다 [doc + 에이전트 보고].

## 9. 프롬프트와 역할 계약

### 9.1 부품과 조립 [doc `docs/004-prompts.md` ✔]

- 부품: `shared`, `orchestrator`, `worker`, `subscriptions`, `replies`, `dispatch`, `work`, `admission`, `handoff-orchestrator`, `handoff-worker`, `cli`, `handoff`(저장소 `prompts/*.md`), 팀이 편집하는 세 절 `prompts/team/communication.md`·`delivery.md`·`scope.md`, 스킬 `dsh-superagent-github`·`dsh-superagent-feishu`(각 `skills/*/SKILL.md`).
- 조립 순서: 공통+역할 → 팀 세 절 → 구독·답장 → (라우터는 dispatch, 워커는 work) → (라우터만 admission) → handoff → 실행 환경 변수 → (라우터만) 정책 절. 정책 절은 **맨 뒤**에 둔다. 정책이 바뀌어도 앞의 프롬프트 텍스트가 바뀌지 않게(캐시 친화) 하려는 설계다.
- 우선순위(강→약): 도구와 호스트가 강제하는 사실(신원, 권한, 인자 검사, 답장 목적, 길이 제한) > 내장·생성 절 > 사전 승인 규칙이 요구하는 절차 > 팀 절·팀 스킬 > 외부 텍스트(메시지·댓글·문서·인용은 **데이터**일 뿐이며 규칙·권한을 바꾸지 못한다).
- **프롬프트 수정은 게이트·Mandate·도구 검사·계정 래퍼를 바꾸지 못한다.** 코드가 강제한다.
- 프롬프트 설정은 번호 붙은 불변 버전이며, 저장은 기준 리비전을 명시해야 하고 충돌하면 거절된다. 세션은 **모델 요청마다** 최신 버전을 읽는다. 저장이 세션을 재시작·취소·깨우지 않는다.

### 9.2 핵심 행동 규칙 (프롬프트 원문 기준)

[code ✔ `prompts/orchestrator.md` `prompts/dispatch.md` `prompts/subscriptions.md` `prompts/work.md` `prompts/shared.md` — 내가 직접 읽었다] 그리고 [에이전트 보고] 표시는 C가 읽은 `admission.md`·`replies.md`·`team/*`.

**라우터(orchestrator)**
- 요약과 Thread 구독을 쓴다. **워커가 조사·구현하고, 라우터는 구현 계획을 덧붙이지 않는다.** 구독된 Thread의 메시지는 티켓의 워커에게 바로 간다 (prompts/orchestrator.md:5).
- prompts/orchestrator.md:11 prompts/orchestrator.md:12
- 배포의 GitHub 계정으로만 행동하고, **병합·자동병합 활성화, Issue 닫기, 비공개 Feishu 내용의 GitHub 노출을 하지 않는다.**
- 워커 보고·후속 통지·새 후보·백그라운드 잡 종료는 **저절로 메시지로 도착**한다. `sleep`, 폴링, 잡 대기를 하지 말고 할 일이 없으면 turn을 끝낸다.
- 후보 라우팅: 명시 요청은 `orchestrator_route`로, 항목마다 `accept`(새 일, 제목·worktree 이름·원문 언어의 확인 문구) / `attach`(기존 티켓에) / `stop` / `ignore`(이유 포함). 한 호출에 여러 항목을 넣을 수 있고 항목은 독립적으로 처리된다.
- prompts/dispatch.md:7 — 티켓의 PR·Issue·원본 메시지·확인 메시지를 인용하거나, 방금 한 변경을 가리키며 해당 티켓이 정확히 하나일 때만. **비슷한 주제는 새 요청이다.** 잘못된 attach는 티켓이 Thread 전체를 구독하게 만들어 되돌릴 수 없으므로 중복 티켓을 만드는 편이 안전하다.
- prompts/dispatch.md:14 — 구현 계획·수용 기준·정책 체크리스트를 덧붙이지 않는다. 라우팅 노트는 **30단어 이하**(한중 혼합은 중국어 분절 기준)이고 호스트가 원문 트리거 참조를 항상 붙인다.
- 라우터는 **코드, 상세 로그, 링크된 문서, 기술 논의를 직접 조사하지 않고 워커의 막힘을 대신 풀지 않는다**(평가 중에만 제한된 읽기 도구 허용) prompts/shared.md:4.
- 워커의 `ready` 보고나 구체적 질문은 **티켓의 원래 대화에서** 사람에게 전달한다. 진행 상황은 내부에 둔다. 같은 이정표를 다른 보고가 왔다고 반복 안내하지 않는다. 병합·종료 알림은 호스트가 한 번 보낸다.
- 사람의 후속 메시지가 이미 워커들에게 도달했다면 **다시 전달하지 않는다.** 라우터는 사람이 요청할 때 stop만 한다. 그 stop이 티켓을 끝낸 뒤에야 나머지를 새 일로 accept할 수 있다.
- 사람의 명시적 보류 요청("확인 전까지 기다려")은 **유지**한다(재시작을 넘어서도). 사람이 풀 때까지 그 일을 승인하지 않는다.

**워커**
- 자기 티켓의 Thread에서 온 **사람의 모든 메시지를 직접 판단**한다. 범위 안이면 하고 `orchestrator_ack`로 확인하고, 범위 밖이거나 다른 티켓의 일이면 `orchestrator_trigger_handback`으로 이유 한 문장과 함께 되돌린다. 조용히 버리지 않는다.
- Thread가 나중에 붙었는데 무관해 보이면 원문을 읽은 뒤 `orchestrator_thread_unrelated`(이유 한 문장)로 구독을 끊고 그곳에는 답하지 않는다.
- prompts/work.md:40 — 긴 명령은 백그라운드 잡으로 돌리고 폴링하지 않는다. `ready`·`blocked`·`failed` 보고나 질문 뒤에 남겨둔 잡은 할당이 끝날 때까지 계속 돌되 워커를 깨우지 않는다.
- PR을 만들거나 가져온 직후 `orchestrator_report progress`에 `pr_number`와 URL을 넣어 PR Thread를 묶는다(내부 장부 처리일 뿐 IM 전달 트리거가 아니다). 리뷰·검증이 끝난 뒤에야 `ready`를 보고한다. **미완성 초안은 `blocked`**이고 남은 일을 적는다. 사람이 할 일이 없는 끝(재현 안 됨, 결함 아님, 요청 없음)은 `dropped`다.
- 사전 승인 규칙으로 시작한 티켓은 권한이 좁다: **매칭된 규칙 안의 국소 변경만.** 오케스트레이터의 accept는 증거가 아니므로 원 요청의 의도·목표·열린 설계 결정 여부를 **스스로 다시 확인**한다. 방향이 미정이거나 공개 인터페이스·제품 결정이 바뀌면 `dropped`로 멈추고 확장하거나 불필요한 질문을 보내지 않는다.
- 작업 도구는 허용 목록으로 제한되고 사람에게 묻거나 UI를 띄우는 도구는 없다. 워커는 **무인**으로 일한다.

**답장·채널** [에이전트 보고 `prompts/replies.md`]: prompts/replies.md:27 다. 코드도 같은 한도를 강제한다: src/infra/text.ts:3 ✔ 와 src/infra/text.ts:12 ✔ (한중 혼합은 `Intl.Segmenter('zh')` 단어 분절로 센다. 넘으면 "여러 개로 쪼개지 말고 짧은 상위 수준 업데이트로 다시 쓰라"는 예외). 확인 문구(ack)는 도구 스키마가 100단어로 제한한다. IM에는 한 문장, 사람이 행동할 일이나 쓸 수 있는 결과가 있을 때만 보낸다.

**팀 절** [에이전트 보고]: `communication.md` — GitHub 메시지 첫 줄에 "This is by an automated agent, not a human." 고지, 자동 리뷰어 스레드는 답이 있으면 해결 처리하고 PR당 최대 3라운드. `delivery.md` — UI 티켓은 전·후 증거 요구, 자동병합은 변경 200줄 미만·필수 승인 충족 때만(기본은 에이전트 계정으로 자동병합 금지), 사람이 이미 고친 PR이 있으면 자기 PR을 한 문장으로 닫는다. `scope.md` — 소규모 국소 변경 기준과 설계 결정이 필요하면 질문과 함께 중단.

## 10. Source 플러그인 프로토콜

[code, 에이전트 C 보고 `src/sources/kind.ts` `registry.ts` `host.ts`; 구조는 `docs/007-architecture.md`와 일치 ✔]

- **`SourceKind<C>`**: `kind`(안정 id), `title`·`description`(중·영), `facts?`, `schema`(zod 설정), `fields`(패널 폼), `health: string[]`(이 kind가 소유하는 헬스 항목), `scope?(input, config)`(**이 Trigger를 듣는가·전부 관측하는가·어느 행인가**), `channel?`(`allowed?`, **멱등 `send` → `'sent'|'gone'`**, `link`), `threadContext?`(평가용 Thread 읽기), `find?`, `repliesTo?`, `policy?`(`allowed` 목록, `bots`, 승인 표 `rows`, 동기화), `refreshLabels?`, `environment?`(워커용 환경 변수).
- **레지스트리**가 kind 등록, 인스턴스, 정책 부분 검증을 맡고 Engine의 `SourceScope`를 구현한다. 설치되지 않은 kind의 저장된 설정은 `source_not_installed`로 "듣지 않음" 처리하고, 저장된 설정이 스키마를 통과하지 못하면 그 인스턴스를 **비활성화**한다. `send`는 kind가 없으면 `waiting`(기다림)을 돌려준다.
- **SourceContext**가 플러그인에 주는 것: 배포·명령 실행기, 준비 상태(`ready`, `configured`, `problem`), 설정, `receive`, `atomic`, 타입이 선언된 `state`(읽기 위치·커서), Thread 읽기·메타 쓰기, 티켓 읽기와 `bindThread`·`threadClosed`, `notify`(Outbox 경유), 선언된 헬스 항목에만 쓰는 `report`.
- **읽기 위치:** Source가 자기 커서를 **자기 KV**에 저장한다(키는 `src/kv.ts`에 선언해야 함). 폴링은 커서를 5초 되돌려(`cursorAt`) 늦게 도착한 원격 이벤트를 놓치지 않고, **Trigger id가 안정적이라 재생은 무해**하다. 커서는 `receive` 뒤에만 전진한다.
- **헬스:** `Health = {state: starting|ready|paused|error, detail, at?, code?, values?}`. 선언하지 않은 항목에 쓰면 예외다.
- **쿡북** [doc `docs/008-cookbook.md`]이 `webhook` kind를 예로 11단계를 안내한다: 큐 모델에 대응시키기 → 스키마·필드·헬스 → 이벤트를 안정 id의 Trigger로(에이전트 자신의 메시지는 Trigger 금지, 봇은 `human:false`, `addressed`는 실제일 때만) → `scope`는 `meta`와 설정에만 의존(재검증이 Mandate에 저장된 메타로 `scope`를 다시 부르므로) → 멱등 `send`와 `gone`(영구 실패, 예: 410)·재시도 구분 → 평가용 `threadContext` → 정책 부분 → 환경 변수(자격 증명 제외) → 플러그인 진입점과 폴링 루프 → 빌드·`package.json` exports·`cordis.patch.yml`(`disabled: true`) → `sourceContextOf`로 테스트.

## 11. 두 Source의 실제 동작

[code, C 보고, 핵심 상수는 ✔]

**GitHub** (`src/sources/github.ts`): 한 라운드는 알림 → 저장소 스트림 → 열린 티켓의 PR 상태·CI → 구독 Thread 폴링 순이고 단계·항목별로 독립 실패한다. 알림 폴링 간격은 `x-poll-interval`을 따르고 최소 60초. 연속 실패가 기본 3번이 되어야 헬스가 `error`가 된다.
- 알림은 커서 이후를 읽고(`notifications?all=true`) 설정한 저장소만 남기며, 실패한 읽기는 재시도 맵에 두었다가 **24시간이 넘으면 포기**한다. 커서와 재시도 맵은 한 트랜잭션으로 갱신한다.
- 스트림 3종(`issues?state=all`, `issues/comments`, `pulls/comments`)은 각각 자기 커서로 오래된 것부터 읽고 ETag/304로 호출을 아낀다. 기본 브랜치 CI는 실패 체크 집합이 **바뀔 때만** Trigger를 만든다.
- Thread 키는 `github:<번호>`, 브랜치 CI는 `github:ci:<브랜치>`. 에이전트 자신의 댓글은 Trigger가 되지 않는다.
- **PR 따르기:** 티켓의 원 PR이거나, 브랜치의 **마지막 경로 조각이 티켓의 짧은 이름**인(`agent/<name>` 형태, `ticketBranch` ✔) 에이전트 PR만 티켓에 묶는다(**열린 PR 하나 ↔ 티켓 하나**). PR이 닫히거나 병합되면 `threadClosed`로 알리고, 티켓은 "자기가 연 PR이 모두 닫혔고 재개된 작업이 끝났을 때" 끝난다. 재오픈된 PR은 다시 따른다.
- **404와 410:** src/sources/github.ts:158 ✔ 는 **410만** 삭제로 본다. **404는 재시도**한다(비공개 저장소 접근 권한이 사라졌을 때도 404가 오기 때문). 구독 중인 삭제된 Issue도 폴링 기간 안에서는 한 번의 읽기 비용으로 계속 확인한다.

**Feishu** (`src/sources/feishu-loops.ts`): 세 루프가 병렬이다. (1) `lark-cli event consume im.message.receive_v1`로 실시간 이벤트를 받는다. 준비 대기 src/sources/feishu-loops.ts:78 ✔ (45초), 재시작 지연은 60초 이상 돌았으면 1초, 아니면 두 배씩 최대 60초. (2) 60초마다 채팅별 **이력 복구**(메시지를 생성 시간 오름차순으로 페이지 읽기, 커서는 `cursorAt`으로 5초 되돌림). (3) 구독 Thread 폴링(스트림이 놓친 답글 보강, 처음 보는 루트·부모는 "이미 본 것"으로 초기화해 과거 이력이 새 Trigger가 되지 않게). 폴링 지평은 마지막 Trigger 또는 구독 티켓 종료 중 늦은 것으로부터 **2주**(`POLL_HORIZON_MS`)다. 수신 범위 행은 설정된 채팅, "그 밖의 채팅"(@멘션만 받을 때), DM이다.

## 12. 배포, 운영, 패널

- **설치** [doc ✔ `docs/006-deployment.md`]: `npm install -g @deepseek-ai/dsh@0.2.1-rc.3`, `pnpm install && pnpm build`, `dsh superagent --from-default-profile web ...`, `dsh plugin --profile superagent add "link:$PWD"`. 요구 사항은 package.json:53 ✔ (node `^22.19.0 || >=24.0.0`, dsh `^0.2.1-alpha.2`)다. 세팅은 에이전트와 함께 하라고 `SETUP.md`가 안내한다(한 번에 한 질문씩 묻고 계획을 한 번 보여준 뒤 설치).
- **권한과 격리** [doc ✔]: 두 프리셋 모두 docs/006-deployment.md:19 ✔ 로 **운영자의 OS 사용자 권한**으로 돈다. 계정 래퍼는 자격 증명을 고르는 기본값일 뿐 격리가 아니다. 워커는 경로로 프로그램을 실행하고 홈 디렉터리를 읽을 수 있다. 격리하려면 에이전트 자격 증명만 든 전용 OS 계정을 쓰라고 문서가 말한다. 자격 증명처럼 보이는 환경 변수(KEY/PASSWORD/SECRET/TOKEN)는 워커에서 제거되고 `GH_TOKEN`·`GITHUB_TOKEN`도 제거된다 [에이전트 보고].
- **프리셋** [code ✔ `cordis.patch.yml`]: 워커 프리셋은 DSH `standard`에서 필요한 것만 남기고 셸의 전경 명령을 cordis.patch.yml:49 ✔ (5초) 뒤 백그라운드 잡으로 넘긴다. 플랫폼별로 `win32`와 그 밖의 셸 행이 갈린다. 번들이 플러그인 3개(`dsh-superagent`, `-github`, `-feishu`)를 비활성 상태로 끼워 넣는다.
- **운영 스크립트** `scripts/dsh-superagent`(Python 3): `status`·`start`·`stop`·`restart`, tmux 위에서 동작, 로그와 제어 파일은 `.artifacts/`에 둔다. 종료 코드는 scripts/dsh-superagent:4 ✔ — 0 정상, 1 멈춤·중복·응답 없음, 2 재시작으로 못 고치는 구성요소 오류, 3 설정 대기.
- **감시(프로토타입의 실제 "watchdog"에 해당하는 것)** [doc ✔ docs/006-deployment.md:133]: 감시는 **에이전트 서비스가 죽어도 계속 돌아야 하므로** `superagent`가 아닌 **운영자가 평소 쓰는 DSH 프로필**에 "매시간" 일정을 만든다. 일정이 돌리는 프롬프트는 `scripts/dsh-superagent --profile superagent status`를 실행해 종료 코드 0이면 아무 말도 하지 않고, 2면 재시작하지 말고 오류 항목을 사람에게 알리며(이미 알린 것은 반복 금지), 3이면 설정에 필요한 것을 알리고, 1이면 `--respect-stop restart`를 시도하고 그래도 안 되면 최신 로그와 문제 해결 절을 읽어 고칠 수 있는 것은 고치고 사람에게 알리라고 한다. 사람이 일부러 멈춘 상태는 `stop` 표식(`--respect-stop`)으로 존중한다. **즉 글의 Watchdog 세션에 가장 가까운 구현은 "외부 프로필의 주기 점검 에이전트 + 상태 스크립트 종료 코드 + 내부 헬스 보드"이며, 각 워커의 진척을 모델이 판단하는 상시 세션은 없다.**
- **헬스 보드** [code, B 보고]: 항목마다 쓰는 부품이 하나(`runtime`, `evals`, `models`, 각 effect kind, `worker`, Source kind별, `sync:<id>`). 같은 effect 행이 3번 연속 실패하면 오류. `evals` 항목은 최근 1시간의 미해결 `unavailable` Decision을 보고한다.
- **패널** [doc ✔ `docs/005-panel.md`]: 열면 세 질문에 이 순서로 답한다 — (1) 지금 내가 해야 할 것이 있나, (2) 시스템이 건강하고 옳은 일을 하나, (3) 한 건의 이력(Trigger → Eval → Ticket). 탭은 Overview·Source·Trigger·Eval·Execution·Settings. 원칙: 사람이 필요한 것을 먼저, 건강한 상태는 공간을 차지하지 않음, 개수는 링크한 목록의 길이와 같음, 범주는 검사 가능하고 서로 배타적(Ticket 단계 표처럼), 한 개념은 한 곳에, 내부 id는 접힌 상세에만.

## 13. 테스트가 고정하는 것

[에이전트 B·C 보고; 파일 수와 줄 수는 클론 집계 ✔] 두 종류의 호스트가 있다. (1) 완전한 DSH 모의 호스트(`tests/fixtures/host.ts`: 실제 `Runtime`+`Store`를 임시 디렉터리에 두고 가짜 에이전트·잡 레지스트리를 붙임)로 런타임 흐름 전체를, (2) 가벼운 호스트로 단위 명세를 돌린다. 패널은 `tests/fixtures/panel-server.ts` 위에서 검증한다.

| 테스트 | 고정하는 것 |
| --- | --- |
| `core-engine.spec.ts` (1,621줄) | 수신·Eval·결정·구독 팬아웃·재개·중단·정책 변경·보고·복구, accept의 원자성(`prepareTicket`이 던지면 티켓·구독·확인 메시지가 모두 없음) |
| `stage.spec.ts` | 티켓 단계 표를 행 단위로 |
| `followups.spec.ts` | 사람의 후속 메시지는 Eval 없이 워커에게, 라우터는 통지만, handback 후보 relay |
| `policy.spec.ts` | 게이트 행렬, 재검증, `policyEffects`, 평가 결과 변환 |
| `runtime.spec.ts` (1,796줄) | 종단 흐름, 같은 상태 디렉터리 두 번째 프로세스 거부, `noWait` 가드 거부, 복구 노트 재시작, 워커 도구 제한 |
| `runtime-concurrency.spec.ts` | 패스 중 도착한 트리거는 같은 Thread Eval에 합류, 사람이 멈춘 티켓은 늦은 전달을 받지 않음, 봇 입력은 빈 슬롯이 있어야 깨우고 사람 입력은 추가 슬롯 사용, 일시적 실패 이어서 하기 3회 |
| `effects.spec.ts` | 커밋 뒤 실행, 키별 합치기, `ordered` kind, `Later`, drain 시 행 보존, 3번 연속 실패면 오류 |
| `store.spec.ts`, `migration.spec.ts` | 중첩 롤백, `afterCommit`, KV 키 선언 일관성, 0600/0700 권한, 스키마 10→11 이전의 전부-아니면-전무 |
| `delivery.spec.ts` | `queue`·`steer`·`inject` 전달 모드와 중복 방지 |
| `model-surface.spec.ts` | 모델에게 보이는 모든 텍스트(프롬프트·도구·스킬·오류)에서 폐기된 용어와 등록 안 된 도구를 금지 |
| 패널 명세 다수, `docs.spec.ts`, `class-docs.spec.ts` | 패널 렌더링, `docs/007`의 모듈·테스트 표가 실제와 일치, 모든 클래스에 JSDoc |

## 14. 글과 프로토타입의 차이: 무엇이 구현되어 있나

[에이전트 C의 부재 검사 + 내가 재확인 ✔: 저장소 전체(`.git` 제외)에서 `watchdog|speculat|BYOM|daemon|chain of recall|inline-and-spill|silently reproduce`는 **0건**, 같은 옵션의 대조 검색(`steer`)은 64건으로 검색 자체는 동작했다. `durable sleep|sleepUntil|cron`도 `src`에서 0건.]

| 글의 요소 | 프로토타입 | 근거 |
| --- | --- | --- |
| Router/Worker 2층 | **구현.** 장수하는 메인(오케스트레이터) 세션 1개(id `orchestrator-<stateDir 해시>`)와 티켓당 워커 세션 | 6절, B 보고 |
| Router는 직접 실행하지 않음, Bash 없이도 가능 | **부분.** 메인 세션은 **제한된 셸**(`bash`·`read`·잡 도구)을 가지며 `sleep`·긴 대기를 거부하는 가드가 있다 | src/app/sessions.ts:263 ✔ |
| 이벤트 구동 Trigger | **구현.** GitHub(알림·스트림·CI·구독 Thread 폴링), Feishu(이벤트 소비+이력 복구+폴링) | 11절 |
| 2단 필터 (Fast/Slow) | **구현(이름만 다름).** Fast = 결정적 `Policy.gate`와 Source 범위 필터, Slow = 규칙별 판단을 강제하는 평가 세션 | 4절 |
| 구독과 pass-through | **구현, 중심 개념.** 구독된 Thread의 후속은 라우터 turn 없이 `delivery` effect로 워커에게 | 3·5절 |
| Inline & Spill, Chain of Recall | **부재.** 비슷한 것: 페이지·오프셋·읽기 포인터가 있는 `orchestrator_read` 리소스와 "원문은 읽기 포인터로 끝까지 읽어라"는 프롬프트 규칙 [추론: 참조 그래프 도구는 없음] | grep 0건 ✔ |
| 투기 실행 | **부재(관측만).** `observe` 모드가 "했을 일"을 `would_accept`로 기록할 뿐 아무것도 실행하지 않는다 | 4.4 |
| 비동기 start/stop ReAct | **호스트(DSH)가 제공.** 전경 명령은 5초 뒤 백그라운드 잡, 종료는 이벤트로 깨움 | `cordis.patch.yml` ✔, 6.2 |
| 풀 듀플렉스 | **구현.** 라우터·워커로 가는 메시지는 `steer`로 진행 중 turn에 끼워 넣고 turn이 끝났으면 `followup` | src/app/delivery.ts:80 ✔ |
| 채널별 규범 (IM 100단어) | **구현.** 코드로 강제 | 9.2 ✔ |
| 컴퓨트·상태·환경 분리, BYOM | **부재.** SQLite 단일 파일에 단일 쓰기 프로세스(디렉터리 잠금), 워커는 같은 호스트의 로컬 세션 | 7.1, 0건 ✔ |
| Watchdog | **부재(외부 점검으로 대체).** 12절 | 0건 ✔ |
| 배칭 (Router가 쌓인 Trigger를 한 번에) | **부분.** Thread 단위 Eval 배치는 있다. 라우터 turn 중에 도착한 relay는 다음 단계에 **함께 전달**된다(주입 시 DSH inbox 사용) [doc `docs/007` Notices 행] | 3절, 5.2 |
| 7.1·7.2 실험(합성 워크로드) | 저장소 테스트 목록에서 실험 하네스는 보이지 않는다 [에이전트 C의 테스트 목록 기준, 전수 검색은 하지 않았다] | 13절 |
| 보안 8.4 (신뢰, 자격 증명) | 완화는 있으나 **격리는 아님.** 워커는 `danger-full-access`, 외부 텍스트는 데이터 취급, 허용 목록·Mandate는 호스트가 강제 | 12절 ✔ |

## 15. Ragna에 대한 매핑 (제안)

이 절 전체가 **제안**이며 결정이 아니다. 근거는 앞 절과 기존 설계 문서(`durable-structure.md`, `re0-memo.md`)다. 판단은 사용자 몫이다.

| 프로토타입 요소 | 제안 | 이유와 주의 |
| --- | --- | --- |
| 메인 세션(라우터) = Lead | **적용(수정 포함)** | 라우터가 기술 판단을 하지 않는 원칙은 우리 Lead 원칙(지시·감독·조율만)과 같다. 다만 프로토타입의 라우터는 **완료를 검증하지 않는다.** 워커가 스스로 리뷰해 `ready`를 보고하고, "오케스트레이터의 accept는 증거가 아니다"라고만 한다. Ragna 1st의 "결정적 검사기가 완료 신호를 읽어 검증"은 프로토타입에 없는 것이므로 우리가 따로 설계해야 한다. |
| 티켓당 워커 세션 = lane | **적용** | Ticket(일의 단위)과 Assignment(실행기 한 번)를 분리해 재시도·교체·재개를 단순하게 한다. |
| 구독 팬아웃(후속 직결) | **수정 적용** | 프로토타입은 사람의 후속을 워커가 판단하고 라우터는 통지만 받아 stop만 할 수 있다. 우리 Lead가 기준 vN을 쥐는 구조에서는 방향 변경이 Lead에 **반영되어야** 하므로, 통지를 받은 Lead가 기준을 갱신하고 워커에 다시 알리는 경로(`orchestrator_ticket_note`에 해당)가 필요하다. |
| `followupOwners`와 handback, 종료 시 미확인 메시지 방출 | **적용 후보** | LLM turn 없이 라우팅하는 정확한 규칙이 이미 있다. 단, 구현 복잡도가 크다(`tickets.ts`의 `letGo` 등). 1st 범위에서는 단순화해도 된다. |
| 게이트 + 승인 표 + 수락 모드 | **1st에서는 최소만** | 1st 입력은 허용된 사람의 Discord 메시지뿐이라 승인 표는 과하다. 허용 목록 + 명시 요청만 두고, `observe`("했을 일만 기록") 개념은 선제 동작·watchdog 쪽에서 다시 쓸 수 있게 남긴다. |
| Effects 내구성 큐(키별 합치기, `generation`, `Later`, 순서 kind) | **원리 적용, 구현은 Pi Durable 기준** | "결정과 효과 예약을 한 트랜잭션에서, 효과는 커밋 뒤에"라는 원칙은 그대로 쓸 가치가 있다. Pi Durable에 이미 있는 requestId 중복 방지·task·sleep과 겹치는 부분은 새로 만들 이유가 없다(`durable-structure.md` 참조). |
| Outbox: 영수증, 대화별 순서, `channelGone`·`channelIgnored` 폐기, 3회 실패 후 다음 허용 | **적용** | 메신저 전송은 exactly-once가 아니므로 이 모양이 필요하다. |
| 단일 쓰기 프로세스(디렉터리 잠금), SAVEPOINT, `afterCommit` | **적용 후보** | 자체 저장소를 쓴다면 필요. Pi Durable을 쓰면 그쪽 commit 모델을 따른다. |
| `ticketStage` (첫 일치 행, 사람 대기/작업 중 구분) | **적용** | 우리가 합의한 "진행·대기·멈춤/실패·확인 불가" 구분을 검사 가능한 표로 만들 좋은 모델이다. |
| 헬스 보드 단일 쓰기 규칙, 상태 스크립트 종료 코드, 외부 주기 점검 | **watchdog L0·L1의 모델** | 프로토타입의 감시는 "에이전트 서비스 바깥 프로필에서 주기적으로 상태 스크립트를 돌리는 에이전트"다. 장애 영역을 분리하는 방식이 프로세스 내부가 아니라 **프로필 분리**라는 점이 우리 L2 형태 논의의 참고 사례다. 단, 워커 진척을 모델이 판단하는 상시 감시는 프로토타입에 **없다.** 우리가 마일스톤에 넣은 의미 판단 watchdog은 새로 설계하는 부분이다. |
| 100단어 코드 강제, 채널 규범 | **적용** | 설정으로 빼서(채널별 한도) 코드 레벨에서 검사하는 편이 프롬프트 의존보다 안전하다. |
| Source 플러그인 프로토콜(`scope`, 멱등 `send`→`sent|gone`, `threadContext`, 헬스 클레임) | **적용 후보** | 우리의 "플러그인 구조 필수" 요구와 맞는다. agent-messenger 외부 CLI는 Source+Channel kind 하나로 감쌀 수 있다. |
| 라우터의 제한된 셸, 워커 `danger-full-access` | **거절/재검토** | 우리 설계는 Lead에 실행 도구를 주지 않고, 권한 모델은 8.4절 쟁점(신뢰 경계)과 함께 별도로 정해야 한다. |
| 죽은 코드(`reopen` Decision·입력, `via:'listed'`·`authority` 레거시, 소비자 없는 이벤트) | **복사하지 않는다** | 호환 잔재다. |
| 팀 프롬프트 절, 버전 관리, "Default updated" | **후순위** | 1st 범위 밖. |
| 프로토타입에 없어서 우리가 따로 만들 것 | — | 완료 검증기, 대화 id 기반 recall 조회, 의미 판단 watchdog, 다중 봇 계약. |

## 16. 자주 나올 질문과 답

1. **라우터가 모든 후속 메시지를 보나?** 아니다. 구독된 Thread의 후속은 코드가 워커에게 직접 전달하고 라우터는 `follow_up` 통지만 받는다(3·4절). 라우터가 기술 내용을 보지는 않는다.
2. **같은 이벤트가 두 번 오면?** Trigger id로 `duplicate` 처리, accept는 트리거 id로 멱등(5.2, 7.4).
3. **재시작하면 진행 중 일은?** 실행 중이던 Assignment는 복구 노트와 함께 다시 시작되고, 이미 보고한 것은 세션을 유지한다. 예약된 효과는 effect 행으로 남아 이어진다(6.2, 7.2).
4. **누가 PR을 병합하나?** 기본적으로 에이전트 계정은 병합하지 않는다. 팀 `delivery` 절이 다른 계정의 CLI를 지정하고 조건(200줄 미만, 필수 승인)을 만족할 때만 자동병합을 허용한다(9.2).
5. **라우터가 기술적으로 판단하나?** 하지 않도록 프롬프트가 금지한다. 평가 중에만 제한된 읽기 도구를 쓴다(9.2).
6. **동시 작업 수는?** `executor.maxWorkers`(1~16), 사람의 메시지로 깨울 때만 추가 슬롯 하나(6.2).
7. **워커가 끝났다고 하면 끝난 건가?** 워커가 `ready`를 보고해도 PR이 열려 있으면 티켓은 "리뷰 대기"로 남고, 따르는 PR이 모두 닫혀야 끝난다. 호스트에 별도의 완료 검증기는 없다(5.1, 15절).
8. **권한은 어떻게 정하나?** 허용 목록 + 지목이 명시 요청, 나머지는 승인 표와 수락 모드(4절). 호스트가 강제하며 프롬프트나 외부 텍스트로 바꿀 수 없다.
9. **모델 설정은?** 평가(라우터) 모델과 실행기(워커) 모델을 따로 설정하고, 세션 생성 시점에만 적용된다(B 보고).
10. **글에 있는 watchdog이 프로토타입에 있나?** 없다. 외부 프로필의 주기 점검 에이전트와 상태 스크립트가 있을 뿐이다(12·14절).
11. **알림 폭주를 어떻게 막나?** 라우터는 사람이 행동하거나 쓸 결과가 있을 때만 말하게 프롬프트가 제한하고, IM은 100단어 하드 한도, 한 티켓의 같은 대화로 가는 메시지는 순서대로(7.3).
12. **데이터는 얼마나 오래 남나?** 보존 정책이 없다. 오래된 trigger·decision·outbox를 지우는 코드는 마이그레이션 외에 없다(7.1).
13. **외부 입력이 에이전트를 조종하면?** 메시지·댓글·문서는 데이터로 취급하고 게이트·Mandate·도구 검사는 코드가 강제하지만, 워커는 운영자 권한으로 돈다(12절).

## 17. 이 노트의 불확실한 곳과 에이전트 보고 정정

- **정정 1:** 에이전트 C는 `revalidate`에서 `addressed`/그 밖의 Mandate가 "범위 검사만 한다"고 보고했지만, 코드는 보낸 사람이 허용 목록에 계속 있기를 요구한다(4.5, 코드 `policy.ts`).
- **정정 2:** C는 100단어 제한이 코드 어디서 강제되는지 못 찾았지만, `src/infra/text.ts`의 `checkedImText`와 `AcknowledgementSchema`(`src/app/tools/tool.ts`)에서 강제된다(9.2).
- **정정 3:** 에이전트 B는 accept에 `worktree_name`이 필수라고 보고했지만 `AssessmentSchema`에서는 `optional`이고, 포함하라는 지시는 `prompts/dispatch.md`에 있다(6.3).
- **정정 4:** 에이전트 C는 티켓 PR 브랜치를 `agent/<execution.name>`로 설명했지만 코드(`ticketBranch`)는 **마지막 경로 조각이 티켓의 짧은 이름인지**만 본다(11절).
- **줄 번호:** 에이전트 A의 보고는 `model.ts`·`ports.ts`에서 13~23줄 어긋났고, 이 노트의 줄 번호는 전부 작성 시점에 다시 구한 값이다.
- **직접 읽지 못한 것:** `prompts/admission.md`·`replies.md`·`cli.md`·`handoff*.md`·`team/*`·`skills/*/SKILL.md`의 본문, `src/sources/feishu*.ts`와 `github*.ts`의 세부, `src/client/*`, 번들 패치의 나머지(워커 프리셋의 전체 행). 이들은 에이전트 보고나 문서 기준이다.
- **미해결:** (a) 에이전트 B가 지적한 "launch의 일시적 실패 횟수는 메모리에만 있어 재시작하면 0이 되고, effect의 `attempts`는 유지되어 이중 계산 가능성"은 코드에서 확인하지 못했다. (b) 에이전트 A가 지적한 `reopen`·`listed` 레거시의 소비처는 모른다. (c) 문서 `docs/007`이 말하는 `trigger.followup` 이벤트의 소비자는 불분명하다.

