# Pivot · Pots · Batty · Dori · Ultimate 비교

개별 메모: [pots](pots-pi-durable-bot.md), [batty](batty.md), [dori](dori.md), [ultimate](ultimate.md). Pivot 쪽은 GLOSSARY, 아키텍처 개요, 로드맵, ADR 제목을 읽은 것이다. 각 구현의 읽은 범위와 한계는 개별 메모를 따른다. 이 표는 그 메모들의 합이고 새로 실행해 확인한 것은 없다.

## 한 줄씩

- **Pivot.** 메신저의 요청을 Ticket으로 만들고 Ticket마다 격리된 Executor Session이 처리해 같은 스레드로 보고한다. durable 위의 코어 + 플러그인.
- **Pots.** 여러 채널에 상주하는 자율 동료 봇. 장기 대화 하나, 게이트웨이.
- **Batty.** 한 사람의 개인 비서 웹앱. 영구 main 대화 하나에서 worker가 갈라짐.
- **Dori.** 사용자 본인의 운영 하네스. 터미널 에이전트 세션(omo)을 herdr pane에서 돌리고 lead가 조율. **durable이 아니다.**
- **Ultimate.** 프로젝트마다 특화하는 코딩 에이전트 웹 UI. 자기 코드를 스스로 고친다. 대화 트리(root, branch), 코드뿐인 lander. durable 위. **메신저 채널이 없다.**

## 구조 비교

| 축 | Pivot | Pots | Batty | Dori | Ultimate |
|---|---|---|---|---|---|
| 에이전트의 실체 | pi-durable 대화 | pi-durable 대화 | pi-durable 대화 | 터미널 세션(omo)과 herdr pane | pi-durable 대화 |
| 상태 저장 | SQLite(pi-durable) | SQLite(봇당) | SQLite(7.7GiB) | JSON 파일 여러 개 | SQLite(프로젝트당, `state.sqlite`+`trace.sqlite`) |
| 사람과의 접점 | 메신저 → Router | 모든 채널 이벤트 | 웹앱 | Discord → 파일 inbox → lead pane | 웹 UI(+ push, voice) |
| 일의 단위 | Ticket(Assignment, 기간 수명주기) | 없음 | 없음 | lane(키, brief, pane) | **branch**(대화, 전용 worktree) |
| 일 맡기기 | Main → create_ticket → Executor | task 도구 → child | subagent → worker | lead → `dori start` → lane | @ultimate → branch → coordinator → worker |
| 완료 판정 | Executor가 스스로(ADR 0001) | 에이전트 | 에이전트 | lead가 증거를 직접 확인 | coordinator가 판단, **병합은 모델 없는 lander** |
| 정확히 한 번 | 고정 ID + Receipt | send_id 상태기계 + findSent | requestId + 한 commit | 소스 메시지 참조로 기존 답장 탐색 + 읽어서 확인 | 이벤트 커서와 핸들러 쓰기가 한 트랜잭션, `replay: safe` 이유 주석(lint) |
| 복구 | durable 재개 + Recovery | durable 재개 + 백필 | durable 재개 + 마이그레이션 문서 | 런북과 사람 | durable 재개 + 세대 교체/롤백, 실패 3회면 진단 화면 |
| 형식 검증 | TLA+ + SIGKILL 계층 | TLA+ + 크래시 마커 | 구버전 fixture + 크래시 재현 | 없음 | 없음(읽은 범위). faux provider 빠른 테스트 + e2e + `disable-each` |
| 경계 강제 | `check:deps` | 없음 | 없음 | 없음 | lint(`core-tier-deps`, `replay-safe-reason`, `no-silent-catch` 등) + `pnpm deps` |
| 반복 작업 | Watchdog 타이머 Trigger만 | 타이머 wake + routine | cron(트리거 여러 개, 놓친 것은 합침) | hourly loop + backlog | **automations**(스케줄/이벤트/컨텍스트 임계/스크립트), 1시간 7번째 발화면 중지 |
| 침묵 감시 | Watchdog | fallback wake | 5분 모델 스트림 워치독 | duty(10/20/40분) | watchdog(30분 idle, 실패 보고, 60초 뒤 1회 재시도) |
| 메모리 | 없음 | 파일 메모리 + 백그라운드 패스 | OptChat 트리 + FTS5 | 에이전트 메모리(스킬 본문) | root 메모리(`remember`) + **dream** |
| 성격 | SOUL.md 등 운영자 레이어(ADR 0013) | 봇 폴더 AGENTS.md, 봇이 작성 | 전역+workspace AGENTS.md, 사람이 작성 | `prompts/lead.md` + 스킬 본문 | `agents/ultimate.md` + `~/.ultimate/AGENTS.md` + 프로젝트 AGENTS.md, **에이전트가 자기 설정을 씀** |
| 스킬 | 없음(이슈로 추가 예정) | pi 로더(비공개 함수), pi 폴더 공유 | pi 공개 `loadSkills`, 경로 지정 | omo 쪽 스킬 | 자체 로더, **프로젝트 신뢰 후 로드**, pi·공유 폴더는 읽지 않음 |
| 에이전트의 자유 폴더 | 없음. Ticket별 `work/<id>` | `<bot>/workspace/` | assistant workspace | 용도별 폴더 여럿 | 프로젝트 폴더 + 그 안의 `.ultimate/`(커밋), branch별 worktree는 홈 아래 |
| 권한 모델 | 필터된 Executor 셸 | 전권 | root 셸, 브라우저만 격리 | 사용자 권한 | 사용자 권한, 프로젝트 자원은 신뢰 선택 전 비활성, 루프백만 바인딩 |
| 자기 수정 | 불가(코어 지시문 교체 금지) | 봇이 자기 정의를 고침 | 불가 | 불가 | **가능**(`server/`는 새 프로세스 옆 부팅, 타입 검사, 롤백) |
| 하위 호환 | durable 형식 유지 | 읽은 범위에서 불명 | 마이그레이션 문서와 fixture | 해당 없음 | "마이그레이션 경로 없이 바꾼다" |

## 읽을 수 있는 것

1. **세 계열.** (a) 메신저 상주형: Pivot, Pots, Dori. (b) 개인 웹앱형: Batty, Ultimate. (c) 계층은 달라도 모두 "상주 대화 하나가 사람과 말하고 일은 갈라진 세션이 한다"는 같은 모양이다. 이름만 다르다(Router/Main, @ultimate, lead, 장기 대화).
2. **완료의 책임은 네 갈래로 나뉜다.** 모델이 작업자(Executor, Pivot)에게, 상위 조율자(lead, Dori)에게, coordinator + 코드 게이트(Ultimate)에게, 또는 에이전트 판단(Pots, Batty). Ultimate는 판단과 병합 권한을 분리한 유일한 예다.
3. **규칙을 어디에 두는가.** Ultimate는 "행동 규칙은 프롬프트에, 코드 검사는 안전과 불가능한 상태에만"이라고 하면서도 lint 규칙이 많다. Pivot은 ADR 0013과 고정 문구 해시 테스트로 프롬프트를 고정한다. 둘 다 "에이전트가 바꿀 수 없는 층"을 어디까지로 하느냐의 선택이다.
4. **스킬에서 신뢰가 나온다.** 스킬은 코드를 실행시키는 입력이다. Ultimate는 신뢰 선택 전에 로드하지 않고, Pots는 pi의 폴더를 그대로 공유하며, Batty는 경로를 직접 지정한다. Pivot의 `.scratch/skills` 결정에서 "어떤 경로를 언제 신뢰하는가"가 핵심이다.
5. **반복 작업의 선례가 셋이다.** Pots(routine), Batty(cron), Dori(hourly loop), Ultimate(automations). 공통 규칙: 겹침은 건너뜀, 밀린 것은 한 번, 폭주는 자동 중지(Ultimate 7번째, Dori 상한), 같은 키로 멱등 생성.
6. **에이전트의 자유 폴더는 네 가지 형태다.** 단일 폴더(Pots), 사용자가 고른 하나(Batty), 용도별 여럿(Dori), 프로젝트 폴더 자체와 그 안의 `.ultimate/`(Ultimate). Ultimate는 "에이전트가 쓰는 설정이 프로젝트와 함께 커밋된다"는 점이 독특하다.

## Pivot에 가져올 것 (우선순위)

1. **스킬: 신뢰 모델과 노출 규칙**을 `.scratch/skills`에 반영(Ultimate). 목록만 프롬프트에, 신뢰 전 비활성, 다른 도구의 폴더는 읽지 않음.
2. **자동화 안전 장치 묶음**을 `.scratch/cron`에 반영: 겹침 skipped, 밀린 것 한 번, 시간당 상한으로 자동 중지, 멱등 key, 3번 연속 실패면 escalate(Ultimate, Dori, Batty, Pots의 공통).
3. **lint로 올릴 규칙**: `replay: safe`마다 이유 주석, 빈 catch 이유 주석 등을 `check:deps` 옆에 추가할 수 있는지 검토.
4. **정형 보고의 Divergence 항목**을 Report/ready 형식 논의에 인용.
5. 이전 결론 유지: 업그레이드 fixture(Batty), 크래시 마커(Pots), 읽어서 확인한 뒤 기록(Dori).

가져오지 않을 것: 에이전트의 자기 코드 수정(Ultimate), 마이그레이션 없는 코어 변경(Ultimate), pane 주입과 JSON 파일 상태(Dori). Pivot의 durable·운영자 레이어 설계와 반대다.

## 이슈에 반영할 곳
- `.scratch/skills/spec.md`: Ultimate 열(신뢰 모델, 노출 규칙).
- `.scratch/cron/spec.md`: Dori와 Ultimate 열(안전 장치).
- `.scratch/personality/spec.md`: Dori와 Ultimate 열.
- `.scratch/workspace/spec.md`: Dori와 Ultimate 열.
