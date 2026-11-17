# Always-on agents (Anthropic 아티클) re0-memo

Anthropic이 쓴 always-on agent 설계 가이드를 읽고, Pivot의 현재 구조와 대조한 메모. 요약·번역이 아니라 **주장의 구조와 Pivot에 이미 있는 것/없는 것**을 남긴다. 같은 계열의 구현 조사는 [comparison.md](comparison.md), [agent-systems/](agent-systems/README.md).

## 출처와 읽은 범위 (증거의 한계)

| 항목 | 값 |
| --- | --- |
| 제목 | Building always-on agents (부제: "Always-on agents run indefinitely, deciding how and when to act across many sessions. This guide walks through their core primitives and how they fit together.") |
| 저자 | William Hu (감사의 글: Rodrigo Olivares, Michael Segner) |
| 발행처 | Anthropic, Claude 리소스 — 카테고리 Best practices, 제품 Claude Platform |
| 게시일 | 2026-11-13 (페이지 표기 "2026년 11월 13일"), 읽기 14분 |
| 원문 URL | https://claude.com/ko/resources/articles/building-always-on-agents |
| 읽은 날짜 | 2026-11-16 (KST) |
| 읽은 언어 | **영어**. `/ko/` URL은 200으로 열렸지만 UI 문구만 한국어이고 본문은 영어 원문 그대로다. 같은 글의 `/resources/articles/building-always-on-agents` 본문(추출 텍스트 12,678자)과 완전히 같음을 비교로 확인했다. 이 URL이 한국어 본문을 주지는 않는다. |

**실행한 것: 없음.** 글은 벤더가 쓴 설계 가이드이고, 인용한 수치도 원문 진술이다. 이 메모의 "사실"은 "글이 그렇게 말한다"는 뜻이며, 독립 검증되지 않았다. 페이지의 날짜·모델명(Opus 5.5 등)도 글에 적힌 그대로다.

## 한 줄 요약

always-on agent는 **"항상 켜져 있는" 것이 아니라 짧은 run을 무한히 반복하는 구조**이고, 그 구조를 떠받치는 다섯 가지 배관(inbox, timer, memory, permission, outbox)이 제품 경험이 아니라 신뢰성을 결정한다.

## 1. 주기: always-on은 UX 이름이다

- 글의 첫 정정: "An always-on agent is not actually 'always on.' This is just a description of the user experience."
- 실제로는 대부분 **잠들어 있고**, 주기적으로 깨어 **run** 하나를 한다. run = 이벤트 수신 → 작업 → 무엇이 일어났는지 저장.
- run은 **session**(메시지·도구 호출의 기록) 안에서 돈다. run이 끝나면 다시 잠들고, 이 사이클이 무한히 반복된다.
- 정의상 always-on agent는 **stateful + proactive**: 세션을 넘어 문맥을 관리하고, 감독 없이 행동한다. 코어 루프 자체는 보통 에이전트와 같다. 차이는 **언제 깨어날지, 무엇이 run 사이를 건너갈지, 작업이 어떻게 사용자에게 도달할지**를 정하는 주변 아키텍처다.
- 유행의 이유로 두 가지를 든다. (1) 판단력: 사용자 의도 파악과 "언제 물어볼지"가 나아졌다. (2) 가격: 지능이 싸지고 있고 장기 작업에서 이득이 크다.

## 2. 다섯 원시 요소

| 요소 | 하는 일 | 구현 모양 | 글의 규칙 |
| --- | --- | --- | --- |
| **Event inbox** | 모든 입력원(사용자 메시지·webhook·예약·백그라운드 작업)이 에이전트를 **직접 호출하지 않고** 이벤트를 쌓는 곳 | 보통 DB 테이블 + 핸들러(HTTP 엔드포인트) + 워커(백그라운드 서비스) | 이벤트마다 상태 추적, 소스의 고유 id로 중복 제거, 관계형 DB 권장, **사용자당 inbox 하나**로 시작 |
| **Timers** | 에이전트가 스스로 정한 마감(follow-up)과 정해진 주기(schedule) | inbox와 **분리된** 별도 저장소, 스케줄러가 주기적으로 폴링 | 타이머는 스스로 run을 시작하지 않는다. 스케줄러가 due를 찾아 상태를 갱신하고 inbox에 이벤트를 넣는다 |
| **Memory** | 흩어진 run 사이의 연속성 | 파일 디렉터리 → 실제 저장은 DB/오브젝트 스토리지(워커가 죽어도 남게) | **"다시 조회할 수 없는 것"만** 저장. 다른 시스템에 있는 것은 포인터만 |
| **Permissions** | 감독 없이 도는 run이 무엇을 해도 되는지 | 자격증명 프록시 + 분류기 auto mode + 지연된(deferred) 도구 호출 | 글은 여기를 **가장 위험한 곳**이라고 명시한다 |
| **Outbox** | 결과를 사용자에게 내보내는 곳 | 발신 메시지 테이블 + 디스패처(워커의 대응물) | 발신량을 조절하고 오류에서 복구하려면 정식 outbox가 필요하다 |

### 2.1 Inbox 세부 규칙 (가장 촘촘한 부분)

구조: ① 이벤트의 durable 목록(보통 테이블) ② 이벤트를 목록에 쓰는 핸들러 ③ 목록에서 읽는 워커.

글의 best practice 다섯:

1. **핸들러는 빨리 ack한다.** webhook 제공자는 느린 응답을 실패로 본다. 가벼운 검사만 하고, 프롬프트 인젝션 같은 깊은 검사는 run 안에서 한다.
2. **inbox가 진실의 원천이다.** 워커는 깨어나면 먼저 inbox에서 최신 이벤트를 당긴다. 그래야 run 중간에 워커가 죽어도 새 워커가 같은 이벤트를 재시도한다.
3. **inbox당 활성 워커는 하나.** 두 run이 같은 일을 중복하거나 서로 덮어쓰는 것을 막는다.
4. **run 중 새 이벤트가 오면** 다음 run으로 밀기 / 현재 run에 접기 / 중단 후 재시작 중 하나를 고른다.
5. **대기 이벤트를 배치로 묶는다.** 사용자가 연속으로 보낸 메시지는 한 run으로 합쳐 답장도 한 번만.

분기 규칙: 앞선 작업을 잇는 이벤트(사용자의 답장)는 **기존 세션을 재개**하고, 나머지는 새 세션을 연다.

### 2.2 Timers

- **follow-up**: 에이전트가 자기가 정한 마감(예: 답장 확인). 처리 후 완료로 표시.
- **schedule**: 알려진 주기(예: 매일 뉴스레터). 스키마는 비슷하지만 **recurrence를 따로 추적**해야 한다.
- 스케줄러 한 번의 pass: due 스캔 → 타이머 종류별 갱신(follow-up은 done, schedule은 다음 발생 시각) → inbox에 이벤트 추가 + 워커 깨우기.
- 직접 만들거나 durable execution engine을 쓴다.

### 2.3 Memory: 네 종류

"규칙: memory는 에이전트가 **다시 조회할 수 없는 것**만 담는다. 이슈 트래커 등 다른 시스템에 이미 있는 것은 포인터만 저장한다."

| 종류 | 담는 것 | 로딩 방식 |
| --- | --- | --- |
| 사용자 지시 | 에이전트 행동에 대한 지시 | 자기 파일, **매 run 시작에 로드** (사용자가 늘 옆에 있지 않으므로) |
| 사용자 노트 | 역할·선호·정정 사항 | 처음엔 한 파일, 늘면 여러 작은 파일 + 인덱스만 로드, 필요할 때 개별 파일을 당김 |
| 과거 메시지 | 이미 사용자에게 말한 것(반복 방지) | 별도 파일 또는 워커가 최근 메시지 몇 개를 로드 |
| 작업 진행 | 진행 중인 작업별 무엇을 했고 무엇이 남았는지 | 인덱스만 로드, 필요할 때 개별 파일 |

- 추가로 **dreaming**: 과거 세션을 검토해 메모리를 큐레이션하고, 낡은 항목을 교체하고, 여러 run에 걸쳐야 보이는 패턴을 찾는다.

### 2.4 Context window

- 작업 전에 시스템 프롬프트·도구 정의·메모리 파일을 로드한다. 이 **초기 오버헤드는 매 run에 과금**되므로 lean하게 유지하고 prompt caching을 쓴다.
- 새 세션은 이 오버헤드 + run을 촉발한 이벤트만으로 시작한다. 기존 세션은 이전 run의 메시지·도구 호출까지 되살린다.
- 세션이 길어지면 오래된 메시지를 압축하거나 새 세션을 연다. **둘 다 디테일을 잃으므로** 남겨야 할 것은 그때그때 memory에 쓴다.

### 2.5 Permissions: 글이 "가장 위험"이라고 부르는 곳

- run은 사용자의 접근 권한을 쥐고, 설계상 **무인으로** 돈다. 도구 호출마다 스스로 진행/차단/승인 대기를 판단해야 한다.
- **Credential store**: 에이전트 환경 **밖의 프록시**가 나가는 요청에 자격증명을 주입한다. 에이전트는 자격증명 없이 요청하고 프록시가 실제 값을 붙인다.
- **Auto mode**: 분류기가 고위험 행동을 검토해 위험하다고 판단한 것을 막고 더 안전한 길을 찾게 한다. 그래도 **가장 중요한 결정은 사람 검토가 필요**하다.
- **Deferred tool call**: 훅이 도구 호출을 보류한다. 그러면 **run이 끝나고 세션이 호출 중간 상태로 저장**된다. 요청은 사용자에게 보이고(MCP Apps 카드 등), 답은 **inbox 이벤트로** 돌아와 새 run이 저장된 세션을 재개한다. 기다리는 동안 워커는 다른 이벤트를 집으므로 에이전트가 막히지 않는다.

### 2.6 Outbox

- 보통 에이전트는 응답을 스트리밍하지만, always-on agent는 대부분 **백그라운드**에서 일하고 사용자에게는 결과와 몇 가지 디테일만 준다(단계별 설명 전체가 아니라).
- run의 종료는 셋 중 하나: outbox에 메시지를 보냄 / 보낼 것이 없다고 판단 / deferred 호출로 권한·추가 입력을 요청.
- 대부분은 **`send` 도구 하나로 충분**하다. 정식 outbox는 **발신 속도 조절(pacing)이나 오류 복구**가 필요할 때 쓴다.
- 발신량 조절이 중요하다. 너무 많으면 소음, 너무 적으면 놓친다. **eval을 만들어 균형을 찾고, 실전에서는 조용히 시작해 주의를 벌어들이는 쪽이 낫다**("it's better for the agent to start quiet and then earn more of the user's attention over time").

## 3. 전체가 맞물리는 방식

```
event inbox ──▶ worker ──▶ agent(run) ──▶ outbox ──▶ dispatcher ──▶ user
     ▲                        │  ▲            │
     │                        │  │            └─ (deferred 요청은 outbox 또는 UI로)
     └── scheduler ◀── timers ◀┘  └─ memory (읽고, 끝나면 갱신)
                                   사용자 답장 ──▶ inbox 이벤트
```

한 run은 짧지만, run이 타이머를 걸고 사용자 답장이 이벤트로 돌아오면서 **사이클이 무한히 이어진다.** 글은 이것이 "always on"이라는 느낌을 만든다고 말한다.

## 4. 숫자와 사례

| 수치/사례 | 내용 |
| --- | --- |
| 비용 | 한 장기 코딩 벤치마크에서 Opus 5.5가 **해결 과제당 비용 78% 절감**(Opus 5 대비). 일반 작업에서는 **40% 절감** |
| 규모 | 원시 요소 5개, 가장 단순한 inbox는 3개 부품, 분량 14분 |
| 배포 형태 | 사용자당 inbox 하나로 시작하고 병렬성이 더 필요하면 쪼갠다 |
| 모델 판단력 | 최신 모델이 "사용자 의도 파악"과 "언제 확인할지"에서 더 믿을 만해졌다(정성 주장, 근거 수치 없음) |

## 5. 글이 지목한 안티패턴

| 안티패턴 | 글이 드는 이유 |
| --- | --- |
| 이벤트 소스가 에이전트를 직접 호출 | 동시 도착한 두 이벤트가 경쟁 run을 만들고, 크래시 한 번에 이벤트가 사라진다 |
| 핸들러에서 느리게 응답 | webhook 제공자는 느린 응답을 실패로 처리한다 |
| inbox를 거치지 않고 메모리에서 이벤트를 넘김 | 워커가 run 중간에 죽으면 재시도할 근거가 없다 |
| inbox 하나에 워커 여럿 | 같은 일을 중복하거나 서로 덮어쓴다 |
| 타이머를 inbox에 그냥 섞기 | inbox는 **지금 처리할 수 있는** 이벤트만 담아야 한다 |
| 조회 가능한 데이터를 memory에 저장 | 중복·불일치의 원인. 다른 시스템의 것은 포인터만 |
| auto mode만 믿기 | 가장 중요한 결정은 사람 검토가 필요하다 |
| 배경 작업을 단계별로 다 보고 | always-on은 결과와 요약을 주는 경험이고, 발신량이 많으면 소음이 된다 |
| 세션 압축으로 끝내기 | 압축·새 세션은 디테일을 잃는다. 남길 것은 미리 memory에 쓴다 |

## 6. 글이 "어렵다"고 인정하는 것

- **permissions**: 위험이 가장 큰 곳. 자격증명을 에이전트 밖으로 빼는 프록시, 분류기, 사람 승인을 겹쳐야 한다.
- **inbox 구현 디테일**: "The implementation details can get tricky." 빠른 ack, 진실의 원천, 단일 워커, run 중 이벤트 처리 정책이 서로 얽힌다.
- **deferred call의 재개**: run을 끝내고 세션을 호출 중간에 저장한 뒤, 답을 이벤트로 받아 같은 세션을 이어 붙이는 경로.
- **발신량 튜닝**: 정답이 없어 eval이 필요하고, 사람의 주의를 얻는 문제다.
- **context 비용**: 매 run 반복되는 오버헤드. 캐싱과 lean한 프롬프트로만 완화된다.
- **압축의 손실**: 길어진 세션에서 디테일을 잃지 않으려면 memory 규율에 의존해야 한다.

## Pivot에 적용

Pivot은 GLOSSARY 첫 줄에서 스스로를 "always-on agent"라고 부른다. 글의 다섯 요소를 Pivot의 현재 코드에 대보면 **배관은 상당히 서 있고, 권한·타이머·장기 메모리가 비어 있다.**

| 요소 | Pivot의 현재 | 근거 | 격차 |
| --- | --- | --- | --- |
| Event inbox | 있음. 모든 입력이 `receive`를 지나고, 이벤트(Trigger)는 Durable 문서로 커밋되며, 소스별 고유 id로 중복을 걸러 `duplicate`로 표시한다 | `packages/core/src/receive.ts`, `events.ts`(`trigger-received.duplicate`, `disposition`) | 사용자당 inbox 분리는 없다(단일 SQLite·단일 작성자). 대기 이벤트를 한 run으로 합치는 배치도 없다: 트리거는 하나씩 라우팅되고 Main에는 `whenBusy: "followUp"`으로 쌓인다 |
| 진실의 원천·재시도 | 있음. 소스 커서(`source-cursors.ts`)는 Trigger를 기록하는 같은 커밋 안에서 움직여 커서가 코어보다 앞서지 않는다. catch-up 대상은 14일 이내·최근 50개 스레드로 제한된다 | `source-cursors.ts`, `packages/core/test/restart-sources.test.ts`, `packages/e2e/test/recovery/catchup.kill.test.ts` | `agent-messenger`는 놓친 메시지를 재생하지 않으므로 catch-up은 소스가 제공하는 것에 의존한다(로드맵 S2에 명시) |
| 단일 워커 | 있음(티켓 단위). 같은 티켓의 작업은 `rt.lock(ticketId)`로 직렬화된다 | `create-ticket.ts`, `deliver.ts`, `packages/core/test/concurrent-*.test.ts` | "inbox당 활성 워커 하나"처럼 소스 전체를 직렬화하지는 않는다. 동시성은 티켓 경계로 다룬다 |
| Timers | **부분**. 주기 장치는 Watchdog의 폴링뿐이다(tick 기본 60초) | `extensions/watchdog/src/watchdog.ts`, `config.ts` | 에이전트가 스스로 follow-up 마감을 거는 API가 없고, cron/스케줄 원시 요소가 없다. 글의 timer는 "감시"가 아니라 "약속"이다 |
| Memory | **부분**. 티켓마다 Durable 대화가 남고, Main은 압축 시 durable 상태에서 결정적으로 요약을 만든다(모델 요약에 의존하지 않음) | `packages/core/src/compaction.ts`, `packages/core/test/compaction-*.test.ts` | 파일 기반 메모리·인덱스·dreaming이 없다. 티켓별 `claim.json`은 진행 파일이 아니라 **완료 증거**다(`claim-store.ts`). 장기 메모리는 로드맵 3rd |
| Permissions | **약함**. 도구 호출 단위 승인 훅도, 분류기 auto mode도, 서드파티 자격증명 프록시도 없다. 셸에는 allowlist 환경변수만 간다 | `docs/architecture/overview.md`(filtered shell environment), `packages/host/src/proxy.ts`(이건 **포트** 프록시다) | 글의 유일한 강한 요구가 여기다. Pivot은 "무엇을 해도 되는지"를 실행 전에 판단하지 않고, 사후 보고와 사람의 정지에 기댄다 |
| Deferred call 모양 | 있음(모양만). Executor가 질문을 달아 Report하면 Attention/Blocked가 되고, 사람의 답이 들어오면 같은 대화가 이어진다 | `packages/core/src/attention.ts`, `packages/core/test/attention-*.test.ts` | 도구 호출을 **보류**해 세션을 중간 저장하고 승인 뒤 재개하는 경로는 없다. 묻는 단위가 "도구 호출"이 아니라 "Report"다 |
| Outbox | 있음. Receipt를 pending으로 커밋하고, 전송 전에 시도 횟수를 커밋하며, 실패는 오류가 아니라 pending 유지다. 스위퍼가 30초마다 돌고 8회·5초→300초 백오프로 재시도한다 | `packages/core/src/outbox.ts`, `recovery.ts`(`OUTBOX_SWEEP_MS` 등), `packages/core/test/recovery/recovery-outbox.test.ts` | 발신 **량** 조절 정책이 없다. 현재 완화책은 문장 길이 규율(`main-brevity.test.ts`)이지 페이싱이 아니다. 글의 "eval로 균형 찾기"에 해당하는 것은 없다 |
| 관측·헬스 (글에 없는 것) | Pivot이 글보다 **더** 갖고 있다. Watchdog이 연결 끊김(120초), 멈춘 티켓(30분), pending Receipt(15분)를 찾아 알린다. Health board와 `/api/health`도 있다 | `extensions/watchdog/src/detect.ts`, `config.ts`, `packages/core/test/read-health.test.ts` | 글에는 헬스/감시 원시 요소가 없다. Pivot의 이 층은 글 기준으로 과잉이 아니라 보완이다 |
| 재시작·따라잡기 | 있음. supervisor가 포트를 쥐고 세대를 교체하며, 시작 시 열린 티켓을 재구동하고, kill 테스트가 중복 전송 없이 이어지는지 확인한다 | `packages/host/src/proxy.ts`, `packages/core/src/recovery.ts`, `packages/e2e/test/recovery/*.kill.test.ts` | 글의 inbox는 "워커가 죽으면 새 워커가 같은 이벤트를 재시도"로 끝나지만, Pivot은 여기에 더해 교체 중 연결을 붙잡는 프록시를 둔다(다른 문제를 푸는 층) |

### 이미 서는 것 (과장 없이)

- **이벤트가 에이전트를 직접 호출하지 않는다**는 글의 1번 안티패턴을 Pivot은 피한다. 모든 입력이 `receive`를 지나고 dedup·커서·커밋이 한 경로에 있다.
- **run의 종료와 세션 재개**가 글의 주기와 같은 모양이다. Executor Session은 티켓 하나를 돌고 Report로 끝나며, 후속 입력은 같은 대화를 재사용한다.
- **outbox에 해당하는 층이 실제로 있다.** pending·시도 커밋·백오프·재시도가 코드와 테스트로 존재하고, 실패가 사용자 메시지를 잃지 않는다.
- **감시와 재시작**은 글보다 앞서 있다.

### 서지 않는 것 (그대로 말하면)

- **권한**: 실행 전 승인·분류기·자격증명 프록시가 없다. 지금의 안전은 "셸 환경변수 allowlist + 작업 디렉터리 + 사람의 정지/질문"이지, 글의 permission 원시 요소가 아니다.
- **타이머**: 에이전트가 스스로 "내일 이때 확인"을 걸 수 없다. Watchdog의 주기 폴링은 감시이지 스케줄이 아니다.
- **메모리**: 파일 기반 메모리·인덱스·dreaming이 없다. 티켓 사이의 연속성은 대화 기록과 압축 요약이 담당하고, 압축이 버린 디테일을 되살릴 저장소는 없다.
- **발신량**: 페이싱·eval 기반 알림 톤 조정이 없다.

### 다음 사이클이 물을 만한 것 (결정 아님)

1. Executor가 스스로 follow-up 타이머를 거는 최소 API가 필요한가. 필요하다면 inbox와 분리된 타이머 문서 + 스케줄러 pass가 먼저다(글의 순서).
2. 권한을 "도구 호출 보류"로 좁혀 deferred call을 만들 것인가, 아니면 지금의 "Report 질문" 모양을 유지할 것인가.
3. 알림량을 재는 eval을 먼저 만들 것인가(글의 조언), 아니면 발신 상한 같은 단순한 손잡이부터 둘 것인가.
