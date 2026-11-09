# ~/.dori 구조 re0-memo

대상: 사용자의 로컬 Dori 설치(`~/.dori`)와 그 위의 두 구현. 사용 통계(작업 유형, 시간 분포, 메시지 의도)는 이미 [v2의 dori-usage-evidence.md](../iteration/v2-pi-native-gateway/dori-usage-evidence.md)에 있어 반복하지 않는다. 이 메모는 **구조**(무엇이 어디에 있고 어떻게 맞물리는가)를 기록한다. 메시지 원문, 토큰, 채널·사용자 ID는 옮기지 않았다.

## 읽은 범위 (증거의 한계)

읽음: `~/.dori` 최상위 목록과 `config.json`, `roles.json`, `bot.ts`, `inbox.ts`, `relay.ts`, `discord-inbound.ts`, `discord-reply.ts`, `supervisor.ts`, `prompts/lead.md`·`duty.md`, `state/`의 supervisor.json·discord-startup.md·discord-session-handoff.md·last-handoff.json, `lanes/`의 상태 집계, `dori-mode` 스킬 SKILL.md, `~/src/github.com/sisyphuslabs/dori-superagent`(README, `src/store.ts`, `harness.ts`, `loop.ts` 앞부분, `prompts/lane-footer.md`, `docs/hourly-loop.md`).
읽지 않음: `dori-mode/scripts` 본문과 references(sessions, done-protocol 등), `telemetry.ts`, `herdr.ts`, lane 안의 omo 세션 대화, `research/`·`runs/`·`briefs/`의 내용, `dori-superagent/test`.
실행한 것: 없다. 파일을 읽기만 했다. "동작한다"는 문서·코드·파일 상태 기준이다.

## 1. 한눈에: `~/.dori`에는 두 세대가 겹쳐 있다

| | 세대 1: dori-mode (스킬 + 스크립트) | 세대 2: dori-superagent (harness) |
|---|---|---|
| 정체 | 에이전트에게 읽히는 운영 계약(`SKILL.md`)과 `dori` CLI(bun) | 약 1,650줄 TypeScript 하나(`cli.ts`, `harness.ts`, `store.ts`, `loop.ts`, `herdr.ts`, `telemetry.ts`) |
| 레지스트리 | `state/lanes/*.json` 165건. 상태 `working / done-claimed / verified-done / not-done / closed` | `lanes/*.json` 60건(2026-11-02~11-09). 상태 `working / waiting / ready / done / lost`; 읽은 시점 done 55, lost 5 |
| 완료 | lane이 `claim-done`을 증거와 함께 내고, lead가 5분 안에 `object-done`으로 반박하지 않으면 자동 종료 | lane이 증거 링크 필수의 `ready`를 내고, lead가 증거를 직접 확인한 뒤 `done`으로 닫음 |
| 감시 | `dori watch`(5분 자동 종료), `dead-panes`, `guard`(부하·메모리·디스크), `freshness` | `duty` 루프(60초). 큐 flush, 10/20분 nudge, 40분 에스컬레이션, 사라진 pane은 `lost` |
| 머지 | 머지 규칙은 스킬 본문 | `review`로 영수증(`receipts/`)을 남기고 `merge`는 그 head SHA의 CLEAR + 체크 green일 때만 |
| 반복 작업 | 없음 | hourly loop(backlog에서 다음 항목을 시작) |
| 사람과의 접점 | Discord(agent-messenger) | 같음. Gateway 리스너는 `~/.dori/discord-inbound.ts`가 따로 담당 |

2026-11-02에 세대 1에서 2로 "cutover"를 했다(`archive/cutover-20261102`, `archive/dori-mode-backup-20261102`: 옛 plist, 백업 config, 커밋 안 된 diff). `~/.dori`의 Discord 스크립트들(`discord-inbound.ts`, `inbox.ts`, `relay.ts`)은 세대와 무관하게 남아 있고, harness의 lead 프롬프트(`prompts/lead.md`)가 그 스크립트의 응답 규칙을 직접 가리킨다.

관찰한 불일치(읽은 시점, 원인은 모른다): `config.json`의 `leadPane`(`w4H:p41`)과 `roles.json`의 `lead`(`w4V:p1`)가 서로 다르다. lead pane의 출처가 두 곳이다. `backlog/`, `receipts/`, `loop/runs/`는 읽은 시점에 비어 있었다(세대 2의 backlog·merge 게이트·hourly loop를 이 설치에서는 아직 쓰지 않았거나 지웠다는 뜻일 수 있으나, 어느 쪽인지 확인하지 못했다).

## 2. 디렉터리 지도 (사실)

```
~/.dori/
  config.json            세대 1 설정: stateDir, laneWorkspace, leadPane, agentCommand(omo), 모델, nudge/post/close 분, guard 임계, hooks(threadReply 등)
  roles.json             세대 2: lead·duty pane ID
  prompts/lead.md duty.md   세대 2의 역할 프롬프트(omo의 시스템 프롬프트에 덧붙임)
  lanes/<key>.json       세대 2 lane 레코드(상태, pane, brief 경로, cwd, log, final)
  briefs/<key>.md        lane에 준 작업 지시서 + lane 규칙 footer (131개)
  inbox/<pane>.jsonl     pane으로 보낼 메시지 큐(pane이 바쁘면 쌓임)
  receipts/ backlog/ loop/runs/   머지 영수증, 작업 백로그, hourly loop 기록(읽은 시점 비어 있음)
  runs/ research/        lane이 남긴 산출물·초안·조사 결과 (각 80여 개 항목)
  state/                 세대 1 상태: lanes/ 165건, discord-inbox.json, 배치별 *.reply 파일, alerts.log, supervisor.json,
                         startup·handoff 런북, 이전 설정 백업, deferred-work.md 등 1,100여 파일
  discord-inbound.ts discord-reply.ts inbox.ts relay.ts bot.ts backfill.ts   Discord Gateway 쪽 스크립트
  supervisor.ts          alerts.log로 단위 프로세스를 감시·재시작
  tools/ src/ archive/ .omo/   보조 도구, 옛 스킬 소스 복사본, 보관, omo 작업 메모
```

`state/`가 1,117개 파일인 것은 대부분 Discord 배치마다 만드는 `discord-inbox.json.<batch>.reply` 파일이다(아래 3.2). 보존·정리 규칙은 읽은 범위에서 없다.

## 3. 구성 요소의 동작 (코드 근거)

### 3.1 에이전트는 터미널 세션이고, 소통은 pane에 글을 넣는 것이다
- 역할은 세 가지다. lead는 사람과 말하는 유일한 세션, lane은 작업 하나당 omo 세션 하나(herdr 탭 하나), duty는 감시.
- 메시지 전달: `send()`가 큐(`inbox/<pane>.jsonl`)에 쓰고 pane이 읽을 수 있는 상태(`idle/done/shell`)일 때만 `herdr`로 넣는다. 바쁜 에이전트는 절대 끊지 않고 쌓인 것을 한 번에 배치로 전달한다. pane이 사라지면 큐에 남기고 거부한다.
- lane은 brief 파일을 읽고 시작한다. `startLane()`이 brief에 lane 규칙 footer(`prompts/lane-footer.md`)를 덧붙이고, 키 형식(`^[a-z][a-z0-9-]{1,40}$`)을 검사하고, 이미 열린 키를 거부한다. lane 규칙은 8개이며 "사람에게 직접 말하지 않는다, 증거 없이 ready하지 않는다, 자기 pane을 닫지 않는다"를 포함한다.

### 3.2 Discord 수신은 파일 기반 inbox + 읽어서 확인하는 답장이다
- `discord-inbound.ts`가 agent-messenger의 `DiscordBotListener`로 받는다. owner 한 명과 한 길드·채널(과 그 스레드)의 메시지만 `Inbox`에 넣고 눈 이모지로 수신을 표시한다(코드에 소유자·서버·채널 ID가 상수로 박혀 있다. 여기에는 옮기지 않는다).
- `Inbox`는 `discord-inbox.json` 하나에 전부를 담고, 쓸 때마다 `.tmp`에 쓴 뒤 `rename`한다(원자적). 메시지 ID로 중복을 거른다. 한 채널의 마지막 메시지 후 2초가 지났거나 첫 메시지 후 10초가 지나면 한 배치가 되어 lead로 간다.
- 재연결 시 backfill: 마지막 끊김 시각 2분 전(없으면 시작 30분 전)부터, 최대 6시간 전까지의 빠진 owner 메시지를 채운다. 재시작 시 답이 없는 배치는 `INBOUND_RECOVERY`로 다시 보내되 6시간이 넘은 것은 버린다.
- `discord-reply.ts`가 답장의 정확성을 확인한다. 배치의 마지막 소스 메시지를 참조하는 봇의 기존 답장이 있으면 **새로 보내지 않고 그것을 쓴다**. 보낸 뒤 `getMessage`로 다시 읽어 채널과 참조가 맞는지 검증하고, 그제서야 `.reply` 파일에 답장 ID를 기록한다. 이미 답이 있으면 옛 본문을 돌려줘서 lead가 중복 전송을 알아챈다.
- 즉 "보내기 전에 플랫폼에서 찾기"(Pots의 `findSent`, Pivot의 Receipt와 같은 문제)를 **소스 메시지 참조**를 키로 풀었다. 키는 하나의 배치이지 메시지마다가 아니다.

### 3.3 프로세스 관리는 supervisor와 런북이다
- `supervisor.ts`는 `state/supervisor.json`의 단위 목록(watch, dead, guard, freshness 등)을 띄우고, 종료하면 5초 후 다시 띄우며, 출력 중 정규식에 맞는 줄만 `alerts.log`에 남긴다. pid로 싱글턴을 지킨다. `discord-startup.md`는 알려진 구멍을 적어둔다: supervisor를 `kill -9` 하면 자식이 고아가 되고 launchd가 두 번째 묶음을 띄운다.
- 두 LaunchAgent(`dev.dori.listener`, `dev.dori.supervisor`)가 프로세스를 맡는다. 읽은 시점 `~/Library/LaunchAgents`에는 `dev.dori.listener.plist`만 남아 있다(supervisor plist는 `archive/cutover`로 옮겨졌다).
- lead가 바뀌는 일은 실제로 있고 별도 런북이 있다(`discord-session-handoff.md`). 핵심 규칙: **"takeover ready"는 교체 세션의 신원·입력 준비·실제 수신 구독·바인딩 일치·Gateway 건강·답이 없는 배치 처리가 전부 읽어서 확인된 상태**이고, 명령 종료 코드나 로그 한 줄은 증거가 아니다. 자연 이벤트로 끝까지 받아본 뒤에야 "수신 확인"이라고 말한다.

### 3.4 완료와 병합은 lead의 검증이다
- harness의 lead 프롬프트: "완료(완료 버킷)는 lane의 말이 아니라 실제 파일이나 실행 출력으로 확인한 뒤에만". `ready`는 증거 링크가 없으면 거부한다.
- `merge`는 현재 head SHA의 CLEAR 영수증이 있고 체크가 전부 green일 때만 한다. 체크 목록이 비어 있는 것은 green이 아니다. `--match-head-commit`으로 squash 병합한다.
- 리뷰는 새 비대화형 세션이 PR head SHA에 고정해서 하고, 마지막 `VERDICT:` 줄로 CLEAR/BLOCK을 판정해 영수증으로 저장한다.

### 3.5 반복 작업: hourly loop (`docs/hourly-loop.md`, `loop.ts`)
한 시간에 한 번 깨어나 순서대로 한다: 게이트(정지 파일, 잠금) → 동기화(lane이 끝난 항목은 done, lane이 사라지면 attempt+1, 2번 실패하면 결정 요청) → 감사(3시간 보고 없는 lane, 2시간 넘게 ready인 lane 등 읽기 전용 점검) → 당김(빈 슬롯=`max-lanes`(3)−열린 lane, 실행당 최대 `max-starts`(2), 부하·메모리가 나쁘면 시작 안 함) → 질문(결정이 필요한 항목을 lead를 통해 한 번 묻고 6시간 뒤 한 번 상기) → 기록(`loop/runs`에 최근 168개만 유지).
안전: 부작용은 lane 시작, lead에게 메시지, 자기 파일뿐이다. 병합, push, pane 닫기, 열린 lane 레코드 수정은 하지 않는다. 정지 파일이 킬 스위치이고, 하드 링크로 만든 잠금과 rename으로 인수하는 규칙으로 루프가 하나만 돈다.

### 3.6 개인화와 산출물
- 성격/지시: `prompts/lead.md`(역할, Discord 응답 규칙, 존댓말, 보고 3버킷 미작업/작업/완료)와 스킬 SKILL.md의 "Writing to the owner"(이모지 금지, 사용자의 말투에 맞춤, 짧게 여러 메시지로 나눔). 파일 하나가 아니라 **역할 프롬프트 + 스킬 본문**이다. 이름은 처음에 사용자에게 묻고 메모리에서 읽는다고 스킬에 적혀 있다.
- 작업 공간: lane마다 `cwd`가 있고(brief와 함께 lane 레코드에 저장), 에이전트가 자유롭게 산출물을 두는 곳이 `~/.dori/runs/`, `research/`, `briefs/`다(`deferred-work.md`가 "초안은 `~/.dori/runs/` 아래"라고 규칙으로 적는다). 즉 Dori에는 Pots의 `workspace/` 같은 단일 폴더는 없고, **홈 아래에 용도별 산출물 폴더가 여럿 있다**.

## 4. 교훈

### 4.1 가져올 가치가 있는 것
1. **답장을 읽어서 확인하고 그제서야 기록**(`discord-reply.ts`): 보내기 결과 대신 `getMessage`로 다시 읽어 채널과 참조를 검증한 뒤 상태를 바꾼다. Pivot의 Receipt 확인 단계와 대조할 것.
2. **"takeover ready"의 정의**: 한 줄 신호가 아니라 읽어서 확인한 조건의 집합. Pivot Recovery 뒤 "복구됐다"의 판정 기준에 쓸 수 있다.
3. **busy-safe 전달**: 바쁜 세션은 끊지 않고 큐에 쌓아 한 번에 배치로 준다. Pivot의 `whenBusy: "followUp"`과 같은 발상이지만 Dori는 pane 상태를 직접 읽는다.
4. **hourly loop의 admission 규칙**: 동시 상한, 실행당 시작 상한, 부하·메모리 게이트, 실패 두 번이면 사람에게 결정 요청, 정지 파일 킬 스위치, 하드 링크 잠금. `.scratch/cron` 이슈의 질문 3·4·5와 직접 대응한다.
5. **머지 게이트의 "빈 체크 목록은 green이 아니다"**: 없는 증거를 통과로 치지 않는 규칙은 Pivot의 seal/검증 조건에도 일반화된다.

### 4.2 안티패턴과 게이트
| 안티패턴 | 증거 | 게이트 |
|---|---|---|
| **상태가 파일 여러 곳에 흩어지고 서로 어긋난다** | `config.json`의 `leadPane`과 `roles.json`의 `lead`가 다름. 세대 1과 2의 레지스트리(`state/lanes` 165, `lanes` 60)가 공존 | 한 사실에 한 저장소(SSOT). Pivot은 SQLite 하나지만 `config.json`·`auth.json`·환경 변수 사이에 같은 값을 두지 말 것 |
| **프로세스 수명을 사람이 따르는 런북에 의존** | startup·handoff 런북이 길고 단계가 많음. `kill -9`가 고아를 만든다는 알려진 구멍 | 재시작·교체를 코드의 복구 경로로 만들고, 런북은 그 경로를 검증하는 체크리스트로만 둔다(Pivot의 Recovery 방향) |
| **inbox 전체를 한 JSON에 쓰고 매번 통째로 다시 씀** | `Inbox.save()`가 전 배열을 직렬화+rename. 메시지 1,000여 건에 파일 1,100여 개 | 추측: 건수가 늘면 쓰기 비용과 파일 수가 늘어난다. 보존·압축 정책이 없으면 크기에 상한이 없음 |
| **하드코딩된 식별자** | 리스너 코드에 owner·길드·채널 ID가 상수, 봇 ID는 환경 변수 기본값 | 식별자는 설정, 비밀은 자격 저장소(`bot.ts`는 이미 자격 저장소를 쓴다) |
| **검증 없는 "동작 중" 선언** | 이를 막으려고 런북이 "종료 코드·로그 한 줄·반응은 증거가 아니다"라고 반복 | 이 규칙 자체는 좋다. Pivot의 verify-pivot 스킬이 같은 정신 |

### 4.3 한 가지 중요한 대비: 누가 완료를 판정하는가
Dori의 lead는 lane의 증거를 **직접 확인하고** 닫으며(세대 1: lead의 반박 창 5분, 세대 2: 증거 확인 후 `done`), 머지는 lead가 쥔다. Pivot의 ADR 0001은 반대로 "완료는 Executor의 일이고 Main은 판정하지 않는다"이다. 이 차이는 선택이다. 한쪽이 틀렸다는 근거를 이 메모는 갖고 있지 않다. 다만 이전 기록(`dori-usage-evidence.md`)에 verified-done 63건과 lead의 반박 3건이 있다. 같은 기간 done-claimed는 139건이었다. "lead가 직접 확인하는 비용 대비 효과"를 따져볼 데이터 하나이고, 이 숫자만으로 결론을 내릴 수는 없다.

## 5. 미확인 / 다음에 할 것
1. `dori-mode/references/done-protocol.md`와 `sessions.md`를 읽어 세대 1의 5분 규칙과 반박 흐름을 정확히 적는다.
2. 두 설정(`config.json` vs `roles.json`)이 실제로 어느 쪽을 쓰는지 `dori status` 같은 명령으로 확인한다.
3. 비어 있는 backlog·receipts·loop가 "아직 안 씀"인지 "지움"인지 `archive/cutover` 기록이나 사용자에게 확인한다.
4. `telemetry.ts`(opt-out 카운터; `telemetry-off` 파일이 있다)가 무엇을 모으는지 읽는다.
