# HazAT/ultimate 구조 re0-memo

대상: https://github.com/HazAT/ultimate (main 클론). README 스스로 "영감으로 공유하는 개인 프로젝트이며, 마이그레이션 경로 없이 근본적인 것도 바꾼다"고 밝힌다. pi-durable 위에서 만든, **프로젝트마다 특화하는 코딩 에이전트 웹 UI**다. 메신저 봇이 아니다. Pivot의 같은 pi-durable 계열 비교 대상으로 읽었다.

## 읽은 범위 (증거의 한계)

읽음: README 전체, AGENTS.md(앞 150행), docs/{durability, settings, worktrees, subagents, running}.md 발췌, docs/extensions/core-tier.md, `agents/{ultimate, coordinator, worker, watcher}.md` 앞부분, `extensions/{automations, workspaces, dream, watchdog}/README.md` 앞부분, `.ultimate/settings.json`, 디렉터리 구조.
읽지 않음: `server/`와 `bin/`의 코드 본문(supervisor 구현 포함), 각 extension의 `server.ts`/`web.tsx`, `lineage`·`conversations`·`messages`·`goal` README, `test/`, `docs/pi-upstream.md`, `extensions/claude-code`(비공식 provider), 웹 UI 전체. 코드 규모(트리 전체 약 14.8만 줄이라는 `wc` 출력이 있었으나 xargs 분할로 마지막 묶음 합계일 수 있어 신뢰하지 않는다).
실행한 것: 없다. 문서와 에이전트 정의를 읽었다. "동작한다"는 문서 기준이다.

## 1. 정체와 구조 (사실)

```
bin/            supervisor: 공개 포트와 단일 인스턴스 락을 쥐고, 코어 자식 프로세스를 세대(generation)별로 띄움
server/ shared/  코어 배관: harness, 저장, API, Vite 연결 (바꾸면 `restart` 도구)
extensions/<name>/  기능의 단위. 각각 server.ts(에이전트: 프롬프트·도구·훅) / web.tsx(UI) / api.ts(다른 확장에 주는 계약)
agents/         서브에이전트 정의(frontmatter가 있는 Markdown)
skills/ lib/ web/   스킬, 순수 헬퍼, 웹 코어
```

- **모든 것이 extension.** 확장 약 50개(activity, automations, browser, codemode, conversations, dream, lineage, messages, subagents, watchdog, workspaces …). 코어 티어(약 15개)는 항상 켜져 있고 서로만 한 방향으로 의존한다. `lint`의 `core-tier-deps`와 `pnpm deps`(순환 검사), e2e의 `disable-each`(확장을 하나씩 끄고 부팅)가 경계를 강제한다. Pivot의 `check:deps`와 같은 정신이다.
- **발견 순서와 신뢰.** 클론의 기본 → `~/.ultimate/` → `<project>/.ultimate/`. 프로젝트 폴더의 확장은 코드를 실행하므로 **사용자가 한 번 선택하기 전에는 꺼져 있다.** 결정은 pi의 `ProjectTrustStore`(`~/.ultimate/trust.json`)에 프로젝트 경로별로 저장된다.
- **상태.** 프로젝트마다 별도 프로세스와 홈 `~/.ultimate/projects/<name>-<hash>/`(`state.sqlite`, `trace.sqlite`, `worktrees/`, `lander/`, `web/`, `chapters/`). 한 인스턴스가 다른 인스턴스를 읽고(`ultimate.projects()`, `ultimate.tell`) 로컬은 loopback, 원격은 Tailscale로 닿는다.
- **자기 수정.** 계층별 재로딩: `web.tsx`는 약 2초 후 번들 교체, `server.ts`는 저장 즉시 재설치(실행 중 도구 호출은 옛 코드로 끝남), `server/`·`shared/`는 `restart`로 새 프로세스를 옆에서 부팅해 타입 검사까지 통과해야 넘어가고 실패하면 옛 프로세스가 계속 돈다. 자식이 3번 부팅 실패하면 supervisor가 진단 화면을 띄우고 변경이 생길 때까지 재시도한다. `bin/`은 사람이 `pnpm start`로만 바꾼다.

## 2. 일을 조직하는 방식: 대화 트리의 숲 (문서)

- **root**는 턴을 돌리지 않고 프로젝트 메모리(결정·사실·교훈, slug별)와 읽기 전용 "tally"(branch 의도, 대화 요약, landing)를 가진다. 프로젝트마다 root 하나.
- **@ultimate**는 사용자의 상주 에이전트(`resident: true`). 사용자와 말하고 branch를 시작하고 조종한다. 첫 사이드바 행.
- **branch**는 기능·수정·실험이고, 그것을 돌리는 에이전트가 **coordinator**다. branch는 서브에이전트가 아니다. branch는 기본적으로 자기 git worktree(`<home>/worktrees/<conversationId>`)에서 일한다.
- **worker/reviewer/watcher/scout/designer** 등은 coordinator가 쓰는 서브에이전트다. worker는 `isolate: worktree`, `denyTools: [instance]`, 한 커밋과 정형 보고(상태 DONE/PARTIAL/BLOCKED, 기준별 증거, 커밋 SHA, "Divergence"=작업 지시와 어떻게 달라졌나)로 끝낸다.
- **lander**는 main으로 가는 유일한 길이고 **코드이며 모델이 아니다.** 설정된 체크(`pnpm check`, `pnpm test`, `pnpm test:e2e`)를 병합 결과에 돌리고 실패한 체크는 한 번 더, 그 뒤 fast-forward하고 `lander.push`로 push한다. 충돌이나 두 번 실패는 제출자에게 깨우는 보고로 돌아간다. 커밋은 `Ultimate-Conversation` 트레일러로 만든 대화를 가리킨다.
- **판단의 소유.** coordinator.md: "실행과 정찰은 위임하되 판단은 위임하지 않는다." 위임 조건은 한정된 일, 독립, 검증 가능, 이득이 있을 때 넷이 모두 참일 때다. 큰 기능은 먼저 평가(복잡도, 코드 증감, 재사용, 권장안, 대안, 위험, 번호 붙은 결정+"My picks")를 내고 사용자의 go 뒤에 짓는다.
- **질문의 경로.** branch의 결정은 @ultimate에게 가고, @ultimate가 의견을 붙인 뒤 사용자에게 카드로 묻는다. "hands-off goal"일 때는 @ultimate가 사용자 대신 결정하고 이유를 기록한다.

## 3. 내구성 (문서)

- 대화·도구 호출·서브에이전트·문서는 보이기 전에 SQLite에 커밋된다. 도구가 `replay: "safe"`로 선언되면 크래시 후 다시 실행하고, 아니면 모델에게 "interrupted"를 알린다. **`replay: 'safe'` 선언마다 이유 주석이 필요하고 lint(`ultimate/replay-safe-reason`)가 강제한다.**
- 내구 이벤트: 변경과 함께 커밋되고, reactor의 커서는 핸들러의 쓰기와 같은 트랜잭션이라 그 쓰기는 정확히 한 번이다. 트랜잭션 밖 효과는 최소 한 번이라 반복을 견뎌야 한다고 명시한다.
- watchdog: 실패한 실행을 소유자나 @ultimate에게 알리고, 30분(답을 기다리는 중이면 2시간) 멈춘 열린 branch를 알린다. 일시적 provider 오류와 불완전 응답은 60초 뒤 한 번 이어서 시도한다. 실패마다 root 영수증과 백그라운드 task를 원자적으로 만들고 재시도는 고정 request ID를 쓴다. 열 때 저장된 high-water mark 이후의 놓친 실패를 스캔하되 끝나지 않은 일을 넘어서지 않는다.

## 4. 반복·예약 작업: automations (README)

트리거는 자동화마다 정확히 하나다: **스케줄**(`cron "…" 타임존`, `at`, `in`, `every`), **이벤트**(`event: {name, where?}`), **컨텍스트**(대화의 컨텍스트가 임계값을 넘을 때, 재무장 히스테리시스와 쿨다운), **스크립트**(`watcher` 에이전트가 실행 파일 `run`을 쓰고 stdout의 `FIRE …`로 발화, 세 번 연속 실패하면 escalate).
- 밀린 발화는 재시작 후 **한 번** 실행되고, 겹치는 prompt 실행은 skipped로 기록된다.
- 액션은 `prompt`(발화마다 새 대화) 또는 `subscribers`(기존 대화를 `automations.fired` 입력으로 깨움). 둘 다 없으면 생성자가 구독자가 된다.
- **한 시간에 일곱 번째 발화는 자동화를 일시 중지**한다. `create`는 `key`로 멱등. 최근 50개 실행만 보관.
- 스크립트는 토큰을 설정과 수리에만 쓰고 기다리는 동안은 쓰지 않는다. 프로젝트 자동화의 `run`은 `<project>/.ultimate/automations/<slug>/`에 커밋된다.

## 5. 메모리와 dream (문서)

- 메모리는 root 문서에 slug별로 저장된다. @ultimate가 `remember`(add/update/delete 한 묶음)로 고치고, branch는 root의 메모리 색인과 최근 landing으로 시작한다. 프롬프트나 액션이 이미 보여주는 것(에이전트 목록, 설정, 포트 등)은 기억하지 말라고 에이전트 정의가 못 박는다.
- 온보딩에서 사용자의 프로젝트 설명은 **지시문으로 원문 그대로 메모리에 저장**된다.
- **dream**: @ultimate가 인계문을 쓰고 한 dream branch가 6개 `dream-pass` 서브에이전트를 돌려 메모리를 정리한다. 컨텍스트 자동화 두 개로 시작(컨텍스트 70% 넘으면 compaction 전에, 50%에서 8시간 쉬면). 결정은 사용자가 카드로 승인하고 승인된 것만 `remember`/branch가 된다. compaction은 "chapter" 단위로 새 컨텍스트를 연다(인계문 최대 12,000자).

## 6. 성격·지시문·스킬·workspace (문서)

- **성격/지시문.** SOUL 파일은 없다. `agents/ultimate.md`(frontmatter: name, resident, family, tools 목록 + 본문 프롬프트)가 상주 에이전트의 정체이고, 사용자의 `~/.ultimate/AGENTS.md`(또는 CLAUDE.md)가 프로젝트의 AGENTS.md 앞에 붙는다. 정의는 `agents/` → `~/.ultimate/agents/` → `<project>/.ultimate/agents/` 순으로 이름이 같으면 뒤가 이기고, `addTools`가 있는 overlay는 앞의 정의를 확장한다. 에이전트가 설정·agents·skills·스크립트를 **스스로 쓰는 것이 의도된 사용법**이다("Ultimate changes itself").
- **스킬.** 위치: 클론 `skills/`, 프로젝트 `.pi/skills/`, `~/.ultimate/skills/`, 그리고 프로젝트가 신뢰된 뒤 `.agents/skills/`와 `.ultimate/skills/`. 같은 이름은 뒤가 이긴다. **각 에이전트의 시스템 프롬프트에 프로젝트 컨텍스트 뒤에 이름·설명·경로 목록**이 들어가고 작업이 맞으면 `SKILL.md`를 읽는다. `disable-model-invocation: true`면 목록에서 뺀다. 사용자는 `/skill:name`으로 직접 실행한다(본문이 pi의 `<skill>` 블록으로 요청 앞에 붙는다). Info 탭이 스킬의 범위·덮어쓰기·로드 경고를 보여준다. **pi의 `~/.pi/agent/skills`와 공유 `~/.agents/skills`는 읽지 않는다**("다른 에이전트의 것"이므로 `~/.ultimate/skills/`에 링크하라).
- **workspace.** 두 층이다. (1) 프로젝트 폴더 자체가 에이전트의 작업 디렉터리이고 그 안의 `.ultimate/`가 에이전트가 쓰는 설정·확장·스킬의 자리다(저장소에 커밋됨). (2) 상태와 branch별 격리 checkout은 `~/.ultimate/projects/<name>-<hash>/` 아래. 격리는 git 저장소와 첫 커밋이 있어야 하고, 위치와 생성 방식은 `isolates.worktree.{path,add,remove}`로 바꿀 수 있다.

## 7. 개발 규율 (AGENTS.md)

- 규칙은 코드가 아니라 프롬프트·에이전트 정의에 두고, 코드 검사는 **안전과 불가능한 상태**(데이터 손실, 보안)에만 둔다. lint는 사용자가 명시적으로 요구한 것만 강제한다.
- 그래도 lint 규칙이 많다: 빈 catch에는 이유 주석(`no-silent-catch`), 테스트에 실시간 대기·로컬 폴링·타임아웃 금지(`no-real-wait-in-fast-tests`, `no-test-timeout`, `no-local-test-polling`), `replay-safe-reason`, 폐기된 UI 이름 금지. 외부 사정 때문에 있는 코드는 출처(이슈·PR·대화)와 "없으면 무엇이 깨지나"를 주석으로 단다.
- 빠른 테스트는 pi의 faux provider로 모델 응답을 스크립트하고 `pnpm test`가 약 60초. 프로세스를 띄우는 테스트는 `test/e2e`로만. "플래키 테스트는 건너뛰지 말고 원인을 고치거나 지운다".
- "하위 호환 shim과 추측성 폴백 금지, 앞으로 가고 호출자를 갱신한다." `@earendil-works/*`는 정확한 버전으로 고정("Pi Durable is experimental").
- 모든 사용자에게 보이는 결과는 **설계된 카드**로 보이고 마크다운 덤프가 아니다.

## 8. 교훈

### 8.1 가져올 가치가 있는 것
1. **프로젝트 신뢰 모델**(`ProjectTrustStore`): 코드를 실행하는 자원(확장, 스킬, 스크립트)은 사용자가 한 번 선택하기 전에 꺼져 있다. Pivot의 `.scratch/skills`가 "어떤 경로를 읽는가"를 정할 때 쓸 선례다.
2. **스킬 노출 규칙**: 이름·설명·경로 목록만 프롬프트에 두고 본문은 읽을 때 불러온다, `disable-model-invocation`로 목록에서 뺀다, 겹치면 뒤가 이긴다, 범위·덮어쓰기·경고를 UI가 보여준다, 다른 도구의 스킬 폴더는 읽지 않고 링크로 가져온다.
3. **규칙을 lint로**: `replay-safe`마다 이유 주석, 빈 catch 이유 주석, 테스트의 실시간 대기 금지. Pivot의 `check:deps`가 경계만 강제한다면 "재생 안전 선언에 이유", "빈 catch" 같은 규칙으로 확장할 수 있다.
4. **자동화 안전 장치**: 겹침은 skipped로 기록, 밀린 발화는 한 번, **한 시간에 7번째면 일시 중지**, 멱등 `key`, 스크립트는 3번 연속 실패하면 escalate. `.scratch/cron`의 질문 4·5에 직접 쓸 수 있고 Dori의 hourly loop와 같은 방향의 규칙이다.
5. **판단과 게이트의 분리**: 판단은 coordinator, 병합은 모델 없는 코드(lander). Pivot의 ADR 0001(완료는 Executor의 일)과 "시스템이 끝났다고 말하는 것"의 책임을 나누는 또 하나의 방식.
6. **정형 보고의 "Divergence" 항목**: 작업 지시와 결과가 어떻게 달랐는지 "None" 포함해 항상 적는다. Pivot의 Report 상태(progress/ready/blocked…)에 대조할 만하다.
7. **`restart`의 새 프로세스 옆 부팅 + 타입 검사 + 실패 시 롤백**: Pivot의 `deploy.sh`와 대조.

### 8.2 안티패턴과 게이트
| 안티패턴 | 증거 | 게이트 |
|---|---|---|
| **마이그레이션을 약속하지 않는 코어** | README: "마이그레이션 경로 없이 근본적인 것도 바꾼다". 대신 `pnpm reset`(상태를 지우지 않고 백업으로 옮김)이 있다 | 개인용이라 허용되는 선택이다. Pivot은 영구 상태를 쓰므로 Batty식 "형식 변경 목록과 fixture"가 필요하다는 이전 결론을 유지 |
| **전부가 extension이라 구조 파악 비용이 크다** | 약 50개 확장, 서버·웹·API 세 facet | 순환·방향 검사가 있어 통제되고 있지만 새 사람에게는 크다. Pivot은 플러그인 종류를 4개 안팎으로 유지 |
| **에이전트가 자신의 코드를 수정** | "Ultimate changes itself", `server/`는 `restart`로 교체 | 타입 검사와 롤백이 있어도 모델이 프롬프트·가드를 바꿀 수 있다. Pivot의 ADR 0013이 코어 지시문 교체를 금지한 것과 반대 선택. 자기 수정을 허용하려면 "바꿀 수 없는 층"을 명시할 것 |
| **`~/.pi/agent` 공유와 별도 `~/.ultimate`의 이중 구성** | 자격은 pi와 공유, 스킬·AGENTS는 따로 | 같은 값을 두 곳에 둘 수 있다. 어느 쪽이 SSOT인지를 문서가 정해두고 있다(스킬은 링크로 가져옴) |

### 8.3 Pivot과의 직접 대응 (같은 계열 개념)
| Ultimate | Pivot |
|---|---|
| @ultimate(상주, 사용자와 대화, branch 시작) | Main Session |
| branch의 coordinator + worker 서브에이전트 | Executor Session + Subagent |
| lander(코드 전용 게이트) | Executor의 self-check와 seal |
| watchdog(30분 idle, 실패 보고, 1회 자동 재시도) | Watchdog 플러그인 |
| automations(스케줄·이벤트·스크립트) | 없음(타이머 Trigger만) |
| root의 메모리와 dream | 없음(3rd 마일스톤) |
| 확장과 코어 티어 | 플러그인 SDK와 core |

## 9. 미확인 / 다음에 할 것
1. `bin/ultimate.ts`와 `server/lock.ts`를 읽고 supervisor의 세대 교체와 롤백이 실제로 어떤 단계로 이뤄지는지 적는다.
2. `lineage`와 `messages` README로 branch의 note/notify와 "resuming catch-up" 규칙을 확인한다.
3. 컨텍스트 자동화의 히스테리시스(재무장 `above - 10`)가 Pivot의 compaction(S8)에 쓸 만한지 본다.
4. `test/e2e/disable-each`와 faux provider 사용을 보고 Pivot의 테스트 보강안을 만든다.
