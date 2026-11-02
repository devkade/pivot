# Interrogate 결과: 1st 최종 설계 (sketch.ts / rationale.md)

상태: **검증된 결함 보고. 수정은 하지 않았다.** 사용자 결정으로 `/cancel`은 나중 문제로 미뤘고, 그 경로에서 생기는 F2·F3도 보류한다. 지금 다룰 것은 F1, F4, F5, F6, F7. → architect 5라운드에서 수정안과 실행 증명을 냈다([rationale](../rationale.md) "Defect fixes"). 공격자 3명(opus, GPT-6.1, opus)이 실제 pi-durable 1.4.0과 faux 모델로 재현했고, 아래 모든 명령을 다시 실행해 같은 출력을 확인했다. 재현 스크립트는 `adversary-N/`(원래 위치 `/tmp/interro-N`, `node_modules`는 그곳에만 있음). 일부 재현은 설계 단계를 손으로 줄인 프로토타입이다(구현이 없으므로).

## Intent

Lead 하나가 대화하며 작업을 여러 개 맡긴다. 작업 = Durable background task(`gw.job`), Lane = job이 소유한 conversation. Lane의 완료는 주장이고 코드가 신호를 확인해 통과하면 "끝났어요" → 결과. 상태는 Durable 기록에서 계산한다. Lead에 쓰는 것은 job뿐이며 결정적 requestId를 쓴다. `/cancel`은 Lead만 멈추고 철회된 job 깨움 보고는 다시 보낸다. 작업 취소는 `abortTask` + Lane 잠금. 재시작해도 이어 가고, 취소 작업은 부활하지 않으며, 보고는 중복도 유실도 없다.

## Findings (7)

### F1. 작업이 "끝났어요"를 말한 뒤 "취소됨"으로 끝날 수 있다
- 찾은 공격자: #1, #3
- 명령: `cd /tmp/interro-1 && node t2.ts` / `cd /tmp/interro-3 && node c3.ts` (`c1.ts`, `c2.ts`는 변형)
- 출력: `LEAD transcript: gw.report:DONE | gw.report:CANCELLED`, job outcome `aborted`. c3: `cancelled -> done`(결과 없음). c1: `done -> result -> cancelled`.
- 의도 위반: `finish`는 "done 알림 → result 알림 → [잠금 + 완료] 한 commit"인데, 앞의 두 Lead 쓰기는 abort 표시와 원자적이지 않다. 그 사이에 `cancel_job`이 오면 사용자는 "끝났어요"를 듣고 작업은 취소로 끝난다. "취소된 작업은 보고·완료 불가"와 "done이면 그 뒤 결과"가 둘 다 깨진다.

### F2. `/cancel`이 job 깨움 보고를 잃는다 (여러 경로, 한 원인)
- 찾은 공격자: #1, #2, #3
- 명령과 출력:
  - `cd /tmp/interro-2 && node f1.ts` → `resentByCancelRule:["ask:2"]` (지금 Lead가 처리 중인 `ask:1`은 inbox에 없어서 재전송 목록에서 빠짐)
  - `cd /tmp/interro-1 && node t6.ts` → inbox 스냅샷 `{"items":[]}`, `pi.live.run.inputs:[8]`, 깨움 `ver:42`는 `unanswered aborted`
  - `cd /tmp/interro-2 && node f2.ts` → 스냅샷 후 abort 전에 온 `ask:B`가 철회되고, 같은 requestId 재시도는 `unanswered aborted`. Lead는 `ask:A`만 봄
  - `cd /tmp/interro-1 && node t5.ts` → 철회된 `ask:7`을 같은 requestId로 다시 보내도 죽은 submission이 돌아옴(재시작한 job이 다시 보내도 무효)
  - `cd /tmp/interro-3 && node g1.ts` → `ask:e2 never reached the Lead`; 같은 ID 재전송 `unanswered aborted`, 새 ID 재전송 `done`
- 의도 위반: "Job wake reports are never lost to a /cancel". 원인은 하나: 깨움 보고가 Lead submission이고, `root.abort()`는 실행 중인 입력과 대기 입력을 모두 `unanswered(aborted)`로 끝내며, 같은 requestId로는 되살릴 수 없다. 설계의 "inbox 스냅샷 → abort → 새 ID로 재전송"은 (a) 실행 중인 깨움을 못 보고, (b) 스냅샷과 abort 사이에 온 것을 놓치고, (c) abort 후 재전송 전에 프로세스가 죽으면 영구 유실된다. 검증 실패 깨움이 사라지면 작업은 `not_done`에서 아무도 판단하지 않는 상태로 남는다.

### F3. abort 직후 Lead 대기열에 남은 보고가 다음 입력 전까지 전달되지 않는다
- 찾은 공격자: #2, #3
- 명령: `cd /tmp/interro-2 && node f4.ts`
- 출력: abort 후 2.5초 동안 Lead가 쉬는데도 `inbox [ 'write', 'write' ]`(done, result 알림), 다음 사용자 입력이 들어와서야 transcript에 `gw.report`가 놓임. `g1.ts`의 `w3`(abort가 정리되는 중 들어온 깨움)도 `NEVER SETTLES (2s)`, inbox에 남고 `Lead run live: false`.
- 의도 위반: "pass => 사용자는 먼저 '끝났어요', 그다음 결과". egress는 Lead transcript에서 읽는데, abort 뒤 대기열의 write와 input은 다음 입력이 와야 놓인다(README: abort 후 queued writes는 남음). 사용자가 아무 말도 안 하면 완료 알림이 무기한 늦는다. `recovered`도 같은 위험.

### F4. steer로 합쳐진 두 사용자 입력이 같은 답 entry를 받는다
- 찾은 공격자: #2
- 명령: `cd /tmp/interro-2 && node f3.ts`
- 출력: `{"t1":{"answer":17},"t2":{"answer":17},"sameEntryId":true}` (서로 다른 스레드 t1, t2)
- 의도 위반: egress는 "settled gw.user submission의 answer EntryId를 그 입력의 스레드로 정확히", `Outbound.id = EntryId`, 표면은 `out.id`로 중복 제거. 같은 id로 두 스레드에 보내면 둘째가 중복으로 버려지고, 하나만 보내면 다른 스레드 사용자는 답을 못 받는다. steer 기본 결정과 "Lead 하나, 스레드는 라우팅 키" 결정이 만나는 지점.

### F5. Lane 잠금이 이미 돌고 있는 Lane run은 멈추지 못한다
- 찾은 공격자: #1
- 명령: `cd /tmp/interro-1 && node t4.ts`
- 출력: `T: job finish commit tombstones lane (run in flight)` 다음에 `lane tool side_effect EXECUTED`; 이후 revise는 `unanswered no_model`
- 의도 위반: `finish`의 "one commit ends the job: no window where the lane can run again". 묘비(`model:null`)는 다음 요청만 막고 진행 중 run의 도구 실행은 막지 않는다(실험 6은 쉬는 Lane만 시험했다). 사용자가 "끝났어요"를 들은 뒤에도 Lane이 파일을 바꿀 수 있어 검증한 파일이 최종본이 아니게 된다. `finish`는 Lane run을 abort하지도 기다리지도 않고, `verify`도 Lane이 쉬는지 확인하지 않는다.

### F6. 완료 주장 뒤에 온 수정(revise)이 조용히 버려지고 작업은 "완료"로 끝난다
- 찾은 공격자: #3 (F5의 "revise가 no_model로 사라짐"도 같은 현상의 일부)
- 명령: `cd /tmp/interro-3 && node d1.ts`
- 출력: lane 기록 `gw.handoff, gw.claim, gw.revise, gw.verify`, job `completed`, revise run의 모델 호출 없음(중단됨), `Lead was told: done -> result | revise_job had returned accepted; no report mentions the dropped revision`
- 의도 위반: "effective brief = handoff + placed revisions"와 "Lead가 판단". 수정이 놓인 뒤에도 옛 claim을 검증해 끝내고, 진행 중이던 수정 run은 종료 commit에 끊긴다. Lead는 "접수됨"을 들었는데 결과는 옛 작업이고 아무도 알리지 않는다. 원인: `viewJob`/`verify` 규칙이 claim이 이후 Down entry(revise, answer)로 낡았는지 보지 않는다.

### F7. 수정 후 Lane이 claim 없이 멈추면 상태가 `running`으로 보인다
- 찾은 공격자: #3
- 명령: `cd /tmp/interro-3 && node h1.ts`
- 출력: `after failed verify: live=false -> not_done` → `lane idle, revised, no claim: live=false -> running` (공격자 정정: "10초 동안"은 스크립트 문구일 뿐, 실제로는 300ms 후 한 번 샘플)
- 의도 위반: 근거 없는 "진행 중" 금지, 막힘·무진척은 알려야 함. 규칙 `!live && no open ask && no claim -> blocked(lane_idle_no_claim)`의 "no claim"이 "마지막 Down 이후 claim 없음"이 아니라 "어디에도 claim 없음"이라, 옛 claim 때문에 이 규칙을 건너뛰고 `running`이 된다. 깨움도 없다. (침묵 알림이 나중에 나올 수는 있으나 상태 단어 자체가 틀림.)

## 원인별 묶음 (요약)

| 원인 | 결함 |
| --- | --- |
| 종료 절차가 Lead 쓰기 → commit 순서라 abort와 원자적이지 않음 | F1 |
| 깨움 보고를 Lead 대기열(submission)에 의존 + `root.abort()`의 철회·대기 동작 | F2, F3 |
| "답 1개 = 입력 1개" 가정이 steer 합류와 충돌 | F4 |
| 종료 시 Lane run을 멈추거나 기다리지 않음 | F5 |
| claim이 이후 Down entry로 낡았는지 보지 않음 | F6, F7 |

## Dropped

- 공격자 #1: 0건 버림. 결함 아님으로 스스로 보고한 확인 사항: 쉬는 Lead에 알림 write는 즉시 놓임, 같은 requestId 중복 제거, `pi.live.run`은 재시작 후에도 유지, abort handler의 Lead 쓰기는 교착 없음. 참고: `Conversation.entries()` 기본 정렬이 내림차순이라 fold와 egress는 `order:"ascending"`을 명시해야 한다(결함 아님, 구현 주의).
- 공격자 #2: 0건 버림. 확인 사항: done → result 순서 유지, 알림 write의 requestId 중복 제거.
- 공격자 #3: 0건 버림. 확인 사항: 쉬는 Lead 알림 즉시 놓임, blocking ask로 끝난 Lane은 답을 받으면 다시 돈다(3ms 간격 샘플링에서 가짜 `lane_idle_no_claim` 0회), Subagent까지 아래부터 취소, abort 표시 직후 kill -9 후 부활 없음, 같은 키·`max=1` fan-out에서 job 1개만 생성.

## 시험하지 않은 것

kill -9가 `/cancel`의 abort와 재전송 사이에 떨어지는 경우(F2의 (c), 같은 메커니즘으로 추론, t5는 같은 requestId 재전송만 실행), 실제 모델, 외부 하네스 Lane.
