# 1st 설계 (architect 5라운드): 결함 수정판

상태: **설계 스케치, 미승인.** 컴파일하지 않았다. 타입은 [`sketch.ts`](sketch.ts)(기반 r5c1, 접목 표시 `[G-c2]` `[G-c3]`). 4라운드 설계와 그 근거는 [`alt/round4-final/`](alt/round4-final/rationale.md)에 있고 이 문서는 **바뀐 것**만 다룬다(모듈 경계, Lead 도구, Lane 도구, 상태 계산 원칙, R1–R7은 그대로). 결함 보고는 [`interrogate/report.md`](interrogate/report.md), 수정 증명은 [`proofs-r5/`](proofs-r5/).

## 이번 라운드의 입력

- interrogate가 실제 실행으로 확인한 결함 F1, F4, F5, F6, F7.
- 사용자 결정:
  - `/cancel`을 제외한다(F2·F3 보류).
  - 1st 표면은 Discord(agent-messenger 봇 모드), iOS 앱은 2nd.
  - `gw.` 접두어를 유지한다.
  - Lead와 Lane을 역할 정의로 분리한다(스킬·SOUL·메모리는 자리만).
- 정할 것: 결과를 Lead 경유로 전달할지.

## 바뀐 것

### 1. 작업 종료는 "봉인(seal)" commit 하나가 결정한다 (F1, F5, F6)

```text
claim 발견 ─▶ verify(코드) ─▶ seal commit ─────────────▶ announce ─▶ terminal
                              ├ 같은 commit 안에서 다시 확인:     (봉인된 기록에서     (completed)
                              │  · Lane run 없음                   파생, requestId로
                              │  · 대기 입력 없음                  한 번만)
                              │  · claim보다 새 entry 없음
                              ├ 하나라도 어긋나면 → 아무것도 안 쓰고 watch로 (낡은 판정 버림)
                              └ 통과 → Lane 잠금 + 단계 "announce"로 = 봉인
취소(abortTask)가 오면:
  봉인 전  → "취소됨", aborted
  봉인 후  → 작업은 이미 끝난 것. 같은 announce 경로로 completed
```

- "완료냐 취소냐"를 정하는 지점이 하나라서 "끝났어요" 뒤에 "취소됨"이 나올 수 없다(F1).
- 봉인 조건에 "Lane이 쉰다"가 들어 있어서, 일하는 중인 Lane을 잠그지 않는다(F5).
- claim보다 새 수정·답이 있으면 그 claim은 낡은 것으로 보고 버린다. 수정된 일이 끝나 새 claim이 오면 그것을 검증한다(F6).
- 봉인 뒤에 온 수정은 `unanswered(no_model)`로 끝나고, `revise_job`이 "이미 끝남, 결과 유지"로 Lead에게 알린다.

### 2. 상태 규칙: "마지막 지시 이후의 claim"만 유효 (F6, F7)

claim은 마지막 Down entry(handoff·revise·answer)보다 새것일 때만 유효하다. 그래서 수정 뒤 Lane이 claim 없이 멈추면 `running`이 아니라 `blocked(lane_idle_no_claim)`이다(F7). Down 종류 목록은 한 곳에 두고 view, 봉인 검사, facts가 같이 쓴다.

### 3. 결과는 Lead가 전달한다 (사용자 확정)

- 후보 셋이 모두 이 안을 냈고, 교차 판정도 같은 결론이다.
- `done`은 Lead를 **깨우는** 보고 하나로 바뀐다. 검증된 요약, 발췌, 파일 목록, 원래 스레드를 담는다. 따로 있던 `result` 보고는 없앴다. 쓰기가 하나로 줄어 "done → result" 사이의 틈이 사라진다.
- Lead 규칙: `done` 깨움을 받으면 "끝났어요"를 한 문장으로 먼저 말하고, 결과를 전하고, 첨부 파일을 언급한다. 깨움에 없는 내용은 주장하지 않는다.
- 원문 파일은 egress가 **코드로** 첨부한다(모델이 옮겨 쓰지 않음).
- 깨움이 `unanswered`로 끝나면(모델 오류) egress가 템플릿 "작업 X 완료(검증됨), 파일: …"을 보낸다. 완료가 조용히 사라지지 않는다.
- `recovered`도 깨움이다. `cancelled`는 Lead가 직접 요청한 것이라 알림 쓰기만 하고 따로 사용자 알림을 보내지 않는다(Lead의 답이 메시지).
- 진척(progress, silence)은 그대로 15분 1회 알림과 사용자 알림이다.

### 4. 같은 Lead 답이 두 스레드에 걸칠 때 (F4) — 7절의 `reply` 도구로 대체됨

- egress가 답을 (답 entry, 스레드) 쌍으로 보낸다. id는 `<entryId>@<thread>`이고, 같은 답이 두 스레드에 각각 한 번씩 간다.
- 남는 문제: Lead의 답 하나가 두 스레드 내용을 함께 담아 양쪽에 간다(교차 노출).
- 그래서 선택 정책 `steerAcrossThreads`를 두었다(기본 true, 사용자 결정 "steer"를 유지). false면 다른 스레드의 입력은 steer 대신 followUp으로 넣어 답을 분리한다([G-c3]).

### 5. `cancel_job`은 결과를 기다려 정확히 답한다 ([G-c2])

`abortTask` 뒤 작업이 실제로 끝날 때까지 기다려 "취소됨" 또는 "늦음: 이미 완료"를 돌려준다. 교차 판정이 Lead 도구 안에서 기다려도 교착이 없음을 실행으로 확인했다(완료 깨움은 followUp으로 대기열에 들어갈 뿐이다).

### 6. 그 밖의 결정 반영

- `/cancel`을 없앴다. core에는 명령이 없다(`/jobs` 같은 명령은 플러그인).
- 표면 `discordBot`은 agent-messenger 봇 모드로 만든 Surface 플러그인 하나다. Dori 코드에서 owner·채널 필터, 👀 반응, 재연결 시 놓친 메시지 채우기를 가져온다. Discord 타입은 Surface 밖으로 새지 않는다.
- 역할 정의 `roles: {lead, lane}`는 모델과 지침(instructions)을 받는다. core 도구는 지울 수 없다. 스킬·SOUL·메모리는 지침과 section에 연결할 자리만 둔다.

### 7. 사용자에게 보내기: egress 대신 Lead의 `reply` 도구 (판단으로 결정, 사용자 위임)

사용자가 "egress로만 보내야 하나, 모델이 CLI로 보내면 안 되나"를 묻고 판단을 맡겼다. **모델이 도구로 보내는 쪽**으로 바꾼다(Dori 방식). 근거는 단순함, 모델이 스레드·분할·첨부를 정하는 자유, F4 같은 다중 스레드 답의 자연스러운 처리다. 대신 아래 세 가지를 같이 둔다.

```text
Lead run ──▶ reply 도구 ──▶ Surface.deliver (Discord)        ← 모델의 목소리는 이 길 하나
   │
   └ run 끝(onYield)에 reply가 없으면: 한 번 재촉 → 그래도 없으면 notify가 템플릿
notify (작은 코드) ──▶ Surface.deliver                         ← 진척·침묵 템플릿, 대체 문구만
```

- **`reply{text, files?, to}`**: Lead 도구에 추가(6개).
  - `to`는 스레드 ID가 아니라 기록에서 찾아 주는 선택지다. 지금 run이 답하는 입력들의 스레드, 또는 작업 키(그 작업의 원래 스레드).
  - 모델이 스레드 ID를 잘못 쓸 수 없다. steer로 두 스레드 입력이 합쳐지면 모델이 스레드마다 `reply`를 부른다(F4가 자연히 풀림).
  - 완료 결과의 원문 파일은 `files`로 코드가 첨부한다.
- **빠뜨림 감시**: `GenerationTask.onYield` hook이 사용자 입력이나 작업 깨움에 대한 run이 `reply` 없이 끝나려 하면 한 번 재촉한다.
  - **실험 9로 확인**: faux 모델이 평문으로만 답하고 send를 빠뜨림 → hook이 재촉 → send 호출 → run 종료, 모델 호출 3회, 전송 1건(`spikes/exp9.ts`).
  - 재촉 뒤에도 없으면 notify가 템플릿으로 알린다. 완료면 "작업 X 완료(검증됨), 파일: …"이다.
  - 실험은 "이번 run에 reply가 있었나"를 전역 카운터로 판정했다. 구현은 run의 도구 호출 기록으로 판정해야 한다.
- **notify**: 모델을 깨우지 않는 사용자 알림만 보낸다. 진척·침묵(작업당 15분 1회)과 대체 문구다. 사용자에게 가는 길이 둘(모델의 `reply`, 시스템의 notify)이지만 책임이 겹치지 않는다(목소리 대 시스템 알림).
- **중복과 유실**: agent-messenger `DiscordBotClient.sendMessage`에는 `nonce` 옵션이 없다(소스 확인: `content, thread_id, reply_to`만). 그래서 `reply`는 replay `"unsafe"`로 둔다. 크래시가 도구 실행 중에 나면 Durable가 "interrupted"로 기록하고 모델이 판단한다. 드물게 유실이나 중복이 있을 수 있다(받아들이는 위험). Discord REST의 `nonce`/`enforce_nonce`를 직접 쓰는 방법은 미확인이다.
- **없어지는 것**: egress task, 라우팅 규칙 3개, `<entryId>@<thread>` id 규칙(F4 수정이 `reply`로 대체됨), 답 entry 추적.

## Defect fixes (재실행으로 확인)

명령은 `/tmp/arch-1st/r5cN/proofs`(사본은 `proofs-r5/cN/`, 실행에는 `node_modules`가 있는 원래 위치가 필요)에서 `node <file>.ts`.

| 결함 | 수정 | 증명 | 출력 (재실행 결과) |
| --- | --- | --- | --- |
| F1 | seal commit이 유일한 결정점 | c1 `f1.ts` | `[A] abort beforeSeal: outcome=aborted … wakes=[cancelled]` / `[B] abort afterSeal: outcome=completed … wakes=[done]` |
| F1 (강제 종료) | announce는 봉인 기록에서 파생, 한 번만 | c3 `p1b.ts` | `child1: … SIGKILL` → `child2: job outcome = completed \| Lead told: ended:completed \| count = 1` |
| F4 | (답, 스레드) 쌍으로 전달 | c1 `f4.ts`, c3 `p2.ts` | `Outbound[]: 17@t1, 17@t2`; 스레드별 followUp 정책 시 `t1:17@t1 t2:20@t2 t3:23@t3` |
| F5 | 봉인은 Lane이 쉴 때만, 취소는 아래부터 | c1 `f5.ts`, c3 `p3.ts` | `seal REFUSED … work EXECUTED … terminal: completed`; 취소 시 `side_effect ran: false, job: aborted` |
| F6 | claim은 마지막 지시보다 새것이어야 | c1 `f6.ts`, c2 `f6.ts` | `gw.claim(v1) \| gw.revise \| gw.claim(v2) \| gw.verify`, 결과 `v2`; `GUARD discarded stale verdict` |
| F7 | 같은 규칙 | c1 `f7.ts` | `not_done` → `blocked(lane_idle_no_claim)` (전에는 `running`) |

증명의 범위:
- 증명은 프로토타입(수정된 단계만 구현)과 faux 모델로 한 것이다.
- F4는 egress 라우팅 함수 수준에서만 확인했다. Discord 중복 제거는 실행하지 않았다.
- F7은 상태 계산까지만 확인했다. blocked 깨움 발행은 만들지 않았다.

## Synthesis decision

- **Base: r5c1** (교차 판정 24점, r5c2·r5c3 22점). 가장 작고(스케치 211줄) 결정을 모두 지킨다. 봉인 commit 하나와 "새 claim" 규칙 하나로 F1, F5, F6, F7을 함께 푼다.
- **r5c2에서 접목:**
  - `cancel_job`이 결과를 기다려 정확히 답함
  - Lane이 바쁜 동안의 새 claim은 `running`으로 표시
- **r5c3에서 접목:**
  - 강제 종료 증명(`p1b`)
  - 스레드별 followUp 정책(선택, 기본 꺼짐)
  - 코드 오류 → `failed` 깨움 경로(할 일)
- **버린 것:**
  - r5c3의 `gw.req` → `forwardDown` 두 번째 Down 경로. 봉인 검사만으로 F5·F6이 풀리므로 같은 일을 두 길로 하게 된다.
  - r5c3의 기본 steer 변경. 사용자 결정 "steer"와 충돌한다.
  - r5c2의 큰 스케치 구조.
- **판정이 찾은 r5c2의 약점은 c1에 없다.** `abortRequested`를 봉인보다 앞세우면 완료될 작업을 "취소됨"으로 보인다. c1은 "봉인이 이긴다"로 처리했다.
- **교차 판정은 GPT 계열 한 곳의 의견이다.** 판정이 직접 실행한 교착 탐침 외에 새 결함은 실행으로 확인되지 않았다.

## Tradeoffs accepted

- 완료마다 Lead 모델 호출이 1회 생긴다. "먼저 끝났다고 말하기"는 Lead가 지시를 지키는 데 달려 있다(실제 모델 미검증). 실패하면 템플릿으로 대체한다.
- 봉인은 Lane이 쉴 때만 일어난다. 끝나지 않는 도구를 가진 Lane은 봉인되지 않는다. 이는 침묵 알림으로만 드러난다.
- 봉인 검사가 Durable 내부 문서(`pi.live`, `pi.inbox`)를 commit 안에서 읽는다. 실험적 API에 결합한다.
- `steerAcrossThreads`가 기본 true라서 Lead의 답 하나가 두 스레드에 함께 갈 수 있다. 사용자의 steer 결정을 지키는 대신 받아들인 비용이다.

## Open questions and risks

1. 실제 모델에서 Lead가 "끝났어요 먼저"를 지키는지, Lane이 수정 뒤 다시 claim하는지.
2. ~~`steerAcrossThreads` 기본값~~ 사용자 결정: true(steer 유지). 교차 노출은 받아들인다.
3. 끝나지 않는 Lane 도구(무한 대기)를 감지할 시간 제한이 필요한가.
4. 이전 판의 열린 질문들(스킬·SOUL·메모리, compaction이 작업 키를 지우는지)은 그대로 남아 있다.
5. 보류: `/cancel`과 F2·F3.

## Next implementation step

이전 구현 순서를 유지한다(순수 함수 → faux 수직 조각 → …). 추가할 것: `quiescent` 봉인 검사와 "새 claim" 규칙의 표 테스트, 그리고 `proofs-r5`를 회귀 테스트로 옮기기.
