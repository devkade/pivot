# pi-durable-bot (Pots) 구조 re0-memo

대상: https://github.com/Crokily/pi-durable-bot v0.6.1 (커밋 히스토리 1개, pi 1.5.0 계열 고정). 목적: Pivot이 같은 pi-durable 위에서 같은 문제를 푸는 다른 구현으로서, 무엇을 가져오고 무엇을 버릴지 다음 사이클이 바로 쓸 수 있게 남긴다. 코드를 그대로 베끼기 위한 문서가 아니다.

## 읽은 범위 (증거의 한계)

실제로 읽음: README, AGENTS.md, docs/development.md(테스트 표·크래시 마커), `src/core/{channel,wake}.ts`, `src/gateway/{gateway,inbox,outbox,waker,log(스키마),timers(헤더)}.ts`, `src/agent/{agent(1~330행),children(1~260행),judge,memory(헤더),screen(헤더)}.ts`, `src/bot/{bot(1~140, 480~560행),definition,control,prompt(헤더)}.ts`, `src/main.ts`, `spec/Outbox.tla`, `spec/{Debounce,Inbox}.tla` 헤더, `src/channels/slack/index.ts` 헤더.
읽지 않음: agent.ts 나머지(약 550행), bot.ts 중간, memory.ts 본문, mcp.ts, codemode.ts, tracing/telemetry, cli/*, 어댑터 본문, 테스트 본문. **테스트·TLC는 실행하지 않았다.** 아래 "동작한다"는 주장은 모두 문서·코드 주석 기준이며 실행으로 확인한 것이 아니다.

## 1. 구조 (사실)

```
Channel adapter (slack/discord/telegram/terminal/test)   ← 플랫폼 개념은 여기서만
   │ raw event (ack 전에 디스크 저장)
Gateway core (Effect Layer 서비스, 봇당 1개)
   Inbox ─▶ MessageLog(SQLite gw_*) ─▶ Waker(debounce·judge·steer) ─▶ WakeTarget.deliver
   Outbox(send_id 상태기계), Timers/Routines(bot_timers, routines)
Bot (WakeTarget 구현)
   Agent = pi-durable Harness, root conversation 1개(장기 대화)
     tools: read write edit bash screen | send react call | task | codemode(+MCP)
     children = 별도 conversation(채널 도구·task 없음), Anchor/Reporter task로 보고
   memory passes(fork), judge, ControlServer(unix socket, `pots` CLI)
```

- 프로세스: `main.ts`가 `~/.pots/bots/*/bot.json` 폴더를 5초마다 스캔해 봇 시작/중지/정의 적용. 게이트웨이 1개가 봇 N개. PID 파일로 단일 실행 보장.
- 저장: 봇당 `bot.sqlite` 하나. gw_inbox/events/messages/places/people/outbox/pending_wakes/state, bot_wakes/bot_state/bot_timers, pi_* (pi-durable 저널)가 한 연결을 공유(Proxy로 close 무력화).
- 경계 계약은 두 파일뿐: `core/channel.ts`(ChannelAdapter, Happening, 5개 공통 단어와 불투명 Address)와 `core/wake.ts`(WakeTarget, PlaceWake, 이유 5종 mention/dm/relevant/heard/steer). 게이트웨이는 bot을 `WakeTarget` 인터페이스로만 안다.
- 에이전트는 "응답할지"를 코드로 정하지 않는다. 코드는 깨우기 메커니즘(디바운스, 멘션/DM 즉시, judge 선택, 이미 일하는 place면 steer)만 가진다. judge 실패 시 이벤트를 버리지 않고 봇에게 넘긴다(fail-open).
- 프롬프트는 section 목록(고정 순서, `pin`으로 페이지 동안 텍스트 고정). 바뀌는 정보는 wake 메시지로 넣어 프롬프트 캐시를 지킨다.

## 2. 내구성 메커니즘 (사실, 코드 확인)

| 대상 | 메커니즘 | 출처 |
|---|---|---|
| 수신 | `inbox.receive`가 gw_inbox 저장 후에만 ack. (channel,event_id) PK로 중복 제거. 순서대로 1개씩 apply. 미연결 채널 이벤트는 채널별 대기열 | inbox.ts |
| 재시작 복구 | `redeliver`(미전달 wake) → `log.undecided` → `inbox.replay` → connect → open → drain → backfill 순 | gateway.ts start |
| 송신 | send_id당 none→sending→sent. sending이면 `findSent`로 플랫폼 조회 후 없을 때만 전송("check, then send"). send 툴은 `replay:"safe"`, task ID로 send_id 도출 | outbox.ts, agent.ts |
| screen 툴 | `replay:"unsafe"` (재실행 시 두 번 클릭 위험 → 모델에 "중단됨" 결과) | agent.ts |
| wake 멱등 | wake id = `reason:place:마지막 event id`. `bot_wakes`·`agent.submitted(id)`·`requestId`로 같은 wake는 같은 submission | waker.ts, bot.ts #submit |
| child 보고 | Reporter task의 deliver/report 2단계 checkpoint. 한 commit에서 "보고 결정+reported 기록". stop 경쟁은 `withdraw`로 처리 | children.ts |
| 실패 알림 | 모델 실패 시 place별 1회 안내, 같은 send_id로 재시도. 이유는 공유 place에 노출 안 함(키 설정 누출 방지) | bot.ts |

정합성 근거: `spec/{Inbox,Outbox,Debounce}.tla`가 코드 주석에서 대응 파일을 명시하고, AGENTS.md 규칙 6이 gateway를 바꾸면 `npm run tla`를 요구한다. Outbox 모델은 "findSent는 정확하다"를 가정으로 명시한다(= Telegram은 이 가정이 깨져 중복 가능, README 인정).

## 3. 테스트 전략 (사실, 문서 기준)

- 바깥에서만: 실제 `pots start`를 격리 POTS_HOME에서 띄우고 fake 모델(OpenAI 호환 서버)+fake 플랫폼(Slack/Discord/Telegram 로컬 서버, 실제 WebSocket)을 쓴다. 검증은 플랫폼 상태, SQLite 로그, 모델 요청, `pots trace`만 본다 → 내부 리팩터링에 면역.
- 크래시 주입: 봇 폴더에 빈 파일(`crash-after-send`, `crash-after-wake`, `crash-before/after-child-report`, `crash-after-child-stop`, `crash-before-memory-pass`)을 두면 해당 지점에서 1회 자살.
- 시간: Effect `TestClock`으로 wake 시각을 정확히 검증, fast-check로 속성(그룹핑, send_id당 1메시지, 루틴 중복 실행 없음).
- CI: Linux/macOS/Windows, tarball 설치 후 `pots init`→서비스 실행→`pots chat -m`→깨끗한 종료(`shutdown`, `bot stopped` 출력)까지.

## 4. 교훈 (다음 사이클이 쓸 것)

### 4.1 가져올 가치가 있는 것 (근거 있음)
1. **크래시 주입 마커 파일.** 코드에 훅(`crashTests.beforeReport` 등)을 두고 파일 존재로 1회 발동. 구현이 작고, "정확히 한 번" 주장을 이벤트 사이 모든 틈에 대해 시험한다. Pivot의 Receipt/Recovery 경로에 대응 지점을 먼저 나열할 것.
2. **외부 계약 2개만 두고 나머지를 감춘다**(channel.ts, wake.ts). Pivot의 Router/Executor 경계 테스트 대상이 되는 단일 인터페이스 파일을 두는 방식.
3. **"모델 판단 vs 코드 메커니즘" 규칙을 문서화**(AGENTS.md 3번). judge 실패는 fail-open으로 정한 점이 구체적 사례.
4. **replay 안전성 선언**(`safe`/`unsafe`)을 도구 정의에 붙이는 방식. 재실행 정책을 호출부가 아니라 도구가 가진다.
5. **캐시 친화 프롬프트**: pin된 section + 변경분은 wake에. 메모리 패스를 메인 대화 fork로 돌려 캐시 히트 확보(주장이며 측정은 못 봄).

### 4.2 안티패턴과 잡는 게이트
| 안티패턴 | Pots에서의 증거 | 다음 사이클 게이트 |
|---|---|---|
| **전권 에이전트에 격리를 문서로만 위임** | README "full control, no approval step. Give it a computer of its own"; 모든 비멘션 메시지가 wake 후보(judge 기본 off) + bash/screen/call | Pivot 설계에서 외부 입력이 도구 권한으로 가는 경로마다 "출처 표시/권한 상한" 항목이 있는지 체크리스트로 강제. 문서 한 줄로 대체 금지 |
| **비용 상한이 개수 하나** | `maxChildren` 50, `childThinking` 기본 xhigh, 토큰/일 예산은 읽은 범위에 없음 | 동시성 상한만이 아니라 시간당 wake·토큰 예산을 지표로 두고 측정 후에 기본값 결정(Pivot v3 telemetry-plan과 연결) |
| **exactly-once가 어댑터 가정에 의존** | Outbox.tla의 "findSent exact" 가정; Telegram은 findSent 없음 | 가정을 spec 상단에 쓰고, 가정이 깨지는 어댑터는 "at-least-once"로 표기해 사용자에게 보임 |
| **거대 파일에 책임 혼재 징후** | agent.ts 879, bot.ts 678, memory.ts 649, prompt.ts 526행 | 분리 시점 기준을 정해둘 것(예: 한 파일에 서로 다른 크래시 마커 3종 이상이면 분리 검토) |
| **단일 SQLite 연결 공유 해킹** | agent.ts의 `close` 무력화 Proxy | 공유 연결이 필요하면 소유자를 명시하는 어댑터로. Proxy 우회를 따라 하지 말 것 |
| **런타임 의존성 쏠림** | pi 1.5.0 계열 6개 패키지+effect 4.x+chat SDK를 정확 고정, Dependabot 그룹 | 업그레이드는 그룹 단위 PR+전체 크래시 테스트 통과를 게이트로 |

### 4.3 Pivot과의 차이 (비교할 때 쓰는 어휘)
- Pots: 봇 = 장기 대화 1개. 작업 추적 단위 없음(child는 보조). Pivot: Ticket 단위 기간 수명주기, Executor 분리, prod/dev/lab 환경 분리 — Pots에는 해당 구조가 보이지 않는다(읽은 범위 기준).
- Pots의 child = 같은 프로세스의 pi-durable 하위 conversation. Pivot의 Executor 분리와 다른 선택이다. 보고 정확히 1회를 Reporter task 2단계로 푼 방식은 Pivot의 deliver/Resume 설계 비교 대상.
- TLA+ 모델링 범위: Pots는 inbox/outbox/debounce(수신·송신 경로), Pivot은 Ticket period. 서로 겹치지 않으므로 모델 자체를 재사용할 수는 없고 "코드 변경 시 모델 실행 규칙"만 공통.

## 5. 미확인 / 다음에 할 것 (우선순위)
1. `npm test`와 `npm run tla`를 실제로 돌려 문서 주장을 확인(Java, tla2tools.jar 필요).
2. children.ts 나머지(stop 경쟁, task 툴, cap 검사)와 memory.ts의 fork 가드("코드가 거부하는 호출" 목록)를 읽고 크래시 지점 목록을 만든다.
3. `Telemetry`/`tracing`의 wake→run→send 링크 모델을 Pivot telemetry 계획과 대조.
4. 위 4.1의 1번(크래시 주입)을 Pivot의 Recovery 경로에 대응 지점 표로 먼저 만든다.

## 6. 검증 체크 (이 메모가 스스로 지킨 것)
- 모든 "사실" 행은 읽은 파일에 근거를 달았다. 실행으로 검증한 것은 없다.
- 평가(교훈 4.x)는 근거 파일과 함께 썼고, 단일 사례를 계열 게이트로 올렸다(예: Telegram 중복 → 어댑터 가정 표기).
- 모델명 예시(`gpt-6.1-sol` 등)는 검증하지 못했고 메모에 쓰지 않았다.
