# Batty 구조 re0-memo

대상: https://github.com/jeffton/batty (main, 커밋 히스토리 1개). `package.json` 이름은 `batty2` 0.1.0, 서버 약 3.1만 줄 + 테스트 3.9만 줄 + Vue 클라이언트 약 1.2만 줄(`src` 기준, 테스트 파일 137개). pi 1.5.0 계열에 고정. 목적: Pivot(같은 pi-durable 위, 다른 문제)에 가져올 것과 버릴 것을 다음 사이클이 바로 쓰게 남긴다. 같은 계열 비교 메모는 [pots-pi-durable-bot.md](pots-pi-durable-bot.md).

## 읽은 범위 (증거의 한계)

읽음: README, AGENTS.md, `docs/runtime.md` 전체, `docs/operations.md`(앞 140행 + 검사/배포 절 발췌), `docs/pi-1.5-migration.md`, `docs/codemode-receipts.md`, `docs/remote-instances.md`(앞 90행), `scripts/deploy.sh`, `src/server/runtime.ts`(1~120행), `orchestration-delivery.ts`(1~260행), `orchestration-state.ts` 일부, `lock.ts`, `memory.ts`/`session-tail.ts` 헤더, `package.json`.
읽지 않음: 브라우저 서비스(`browser-service.ts` 2017행)와 클라우드 브라우저 H.264, 클라이언트 전체(Vue, PWA, 오프라인 캐시), `orchestration-workers.ts`, `remote-workers.ts`, `memory-*` 본문, 인증(passkey), 사이트 호스팅, 벤치마크 JSON.
**테스트·배포 스크립트는 실행하지 않았다.** 아래 "동작한다"는 문서·코드 주석 기준이다. 문서에 2026년 날짜와 `gpt-6-luna` 같은 모델명이 나오는데 검증하지 못했다.

## 1. 정체 (사실)

Pots(여러 채널에 상주하는 봇)와 달리 **한 사람이 쓰는 개인 비서·코딩 에이전트 웹앱**이다. 채널 게이트웨이가 없고 UI는 자체 모바일 PWA다. 핵심 개념은 하나: **영구 main 대화 1개**, 나머지(조사, 코딩, cron, 백그라운드)는 main에서 갈라진 worker가 결과를 보고한다. Workspace는 대화가 아니라 "실행 디렉터리+지시문+스킬"이다.

```
Vue PWA (passkey 로그인, SSE 증분 재연결, IndexedDB 오프라인 읽기, push)
   │ HTTP/SSE (Fastify, 단일 owner)
Server (Node, 한 프로세스, runtime.lock)
   Runtime = pi-durable Harness + main Conversation
   Orchestration: subagent(run/queue/resume/steer/stop/await/report/inspect/list), cron
   Memory(OptChat 트리) / session tail / recall(FTS5)
   Tools: read write edit bash, browser(Patchright+설치된 Chrome), web search, codemode(QuickJS)+MCP, artifacts/sites
   Remote: 다른 Batty 설치에 worker를 위임(노드 토큰, 읽기 미러)
   저장: <root>/.batty/runtime.sqlite 하나(+options.json, 비밀, 첨부, remote-mirrors)
```

## 2. 구조·내구성 메커니즘 (사실, 문서·코드 근거)

| 주제 | 방식 | 출처 |
|---|---|---|
| 상태 저장 | pi-durable SQLite 한 파일에 대화, task, submission, OptChat 문서, 검색 색인이 모두 들어감(문서상 약 7.7GiB, 대화 3,982개, task 225,934개) | pi-1.5-migration.md |
| 단일 작성자 | 시작 시 `runtime.lock`을 flock(Windows는 FileShare.None) 홀더 프로세스로 잡음. 커널 수명 락이라 홀더가 죽으면 풀림 | lock.ts |
| 모든 subagent 비동기 | `run/queue/resume`은 Session ID만 반환. `await`는 main에서는 턴을 양보하고 결과를 나중에 전달, worker/cron에서는 직계 자식을 join(중복 보고 없음) | runtime.md |
| 보고 전달 | `batty.delivery` task의 3단계 `order → deliver → report`. `order`는 이전 delivery에 `allSettled` 대기를 걸어 **전달 순서 보장**, `deliver`는 `requestId=batty-deliver:<taskId>`로 멱등 제출 후 completion(join 대기 task, 연속 submission)이 모두 정착할 때까지 기다리고 한 commit으로 "보고 결정+reported에 answer 기록" | orchestration-delivery.ts |
| 중간 보고 | `subagent report`는 도구 호출마다 durable request ID. 재생해도 중복 전달 없음. 첨부 아티팩트는 안정 ref로 스냅샷, 부모가 `attach_artifacts`로 선택 전달 | runtime.md |
| cron | 한 job에 여러 트리거(`at/every/cron`, 각자 durable deadline). 다운타임 중 놓친 것은 **하나의 run으로 합침**. 네트워크 단절 시 admission 대기, 모델 요청은 같은 durable request를 재시도하며 대화 기록에 오류를 쓰지 않음 | runtime.md |
| 모델 스트림 | 5분 무진행 시 업스트림 취소, 부분 출력 보존, 미완성 tool call은 실행하지 않음. 총 턴 시간 제한 없음 | runtime.md |
| 큐 순서 | delivery는 요청 단위가 아니라 부모/자식 줄 단위로 직렬화. `whenBusy:"followUp"` | orchestration-delivery.ts |
| 메모리 | OptChat 요약 트리 접두 + 원본 세션 tail(600,000 context-weighted bytes, 20% 롤오버). 백그라운드에서 요약 후 접두와 tail 경계를 **원자적으로** 교체, 교체 전까지는 이전 접두+전체 원본 유지. 원본은 영구 보존, 검색은 FTS5(`memory_search`)와 확대(`memory_zoom`) | runtime.md |
| 자동 recall | 사용자 입력마다 모델 호출 없이 어휘 검색(현재 단어 24+최근 문맥 8)으로 발췌를 입력 앞에 고정(pin). 예산 압박 시 원본 메시지보다 먼저 발췌 줄을 버림 | runtime.md |
| 원격 | 노드 토큰(SHA-256만 저장)으로 다른 설치에 worker 위임. 세션 ID `remote:NODE:ID`, 명령에 durable request ID, SSE 재개 미러, 멀티파트 파일 전송에 SHA-256 manifest | remote-instances.md |
| 배포 | `git archive HEAD`로 빌드 → 불변 릴리스 디렉터리 → `/opt/batty2/current` 원자 전환 → 헬스+기대 build ID 확인(최대 5분, durable 복구 시간 포함). macOS는 launchd 워커, 실패 시 이전 릴리스 복원, 커널 락으로 중복 활성화 차단, 롤백 후보 2개 보존 | operations.md, deploy.sh |

## 3. 마이그레이션 규율 (이 저장소에서 가장 배울 부분)

- pi 1.4→1.5 업그레이드 문서가 **영구 레코드 형식 변경 목록**(`pi.live` v1→3, `pi.tool` v3, `pi.generation` v2, restart_limit 종결 등)을 명시하고 "실행 파일만 바꿔서 다운그레이드 금지, 업그레이드 전 DB와 해당 릴리스가 필요"라고 못 박는다. SQLite 스키마 버전 2가 같아도 호환 증거가 아님.
- 백업 절차: 읽기 전용 online backup API로 증분 페이지 복사(라이브 DB 파일만 복사하는 것은 무효), 무결성/행 수/체크섬 기록, 롤백 경계(백업 이후 쓰기는 별도 보존) 서술.
- 회귀 증거: `durable-migration.test.ts`가 **실제 SDK가 만든 1.2/1.4 DB 행을 압축 DDL로 내장**하고, 프로세스가 죽은 상태(status 73), 모델 요청 중 크래시, replay-safe 도구 중 크래시를 재현해 1.5에서 한 번만 재개되는지 확인.
- 데이터 정리 도구(`codemode-receipts.py`)는 plan → backup → apply → restore 4단계, 변경 전 행의 SHA256과 대체 행 해시를 백업에 저장, 현재 행이 저장된 대체 행과 **정확히 같을 때만** restore, 청크 기본 1행(WAL 증가 제한), 비종료 task가 하나라도 있으면 그 대화 전체 보호. 읽기 쪽이 "released" 마커를 성공으로 오해하지 않도록 **리더를 먼저 배포**하라는 순서 규칙.

## 4. 운영 보안 (사실)

- 에이전트는 root 셸 접근을 가진다고 문서가 명시("coordination guardrails against accidental interference, not a security boundary"). 대신 브라우저는 별도 계정(`batty-browser`), 보조 그룹 제거, no-new-privileges, AppArmor, Chromium 샌드박스 유지, 격리 실패 시 **서비스 UID로 폴백하지 않고 실패**.
- 로그인 폼 값은 채팅/에이전트 도구/로그를 우회해 1회용 바인딩(세션, 문서, 폼 식별, 페이지 리비전, URL)으로 채움.
- 원격 토큰: 수신 측은 해시만 저장, 발신 측은 평문 `0600` 파일, 연결 URL은 HTTPS 강제(로컬 제외).
- Chrome 업데이트는 서비스 재시작만으로 부족(분리 브라우저가 남음)하다는 사실을 운영 문서와 스크립트(`restart-browsers.sh`)로 처리.

## 5. 교훈 (다음 사이클이 쓸 것)

### 5.1 가져올 가치가 있는 것
1. **전달 순서를 task 그래프로 표현**: `order` 단계에서 이전 delivery에 `allSettled` 대기. 큐/락을 직접 만들지 않고 durable task 의존으로 순서를 보장한다. Pivot의 Ticket 기간 간 deliver/Resume 순서 문제와 직접 비교할 대상.
2. **결정과 기록을 한 commit에**: "보고할지 결정"과 "reported에 answer 추가"를 같은 commit에 넣어 재시작 시 재결정으로 중복 보고가 나지 않게 함(Pots의 Reporter와 같은 패턴이 독립적으로 나왔다 → 이 패턴은 pi-durable 위에서 반복 등장하는 관용구로 취급할 근거).
3. **업그레이드 호환 문서 + 실제 SDK가 만든 fixture 행**. 합성 데이터가 아니라 "구버전이 실제로 쓴 행"을 쓰는 점이 핵심.
4. **불변 릴리스 + 원자 전환 + 기대 build ID 헬스체크 + 실패 시 복원**. Pivot의 `scripts/deploy.sh`와 `verify-environments` 대조 대상.
5. **데이터 변경 도구의 안전 규약**: 변경 전 이미지, 해시, "정확히 일치할 때만 되돌림", 청크 크기 노브, 리더 선배포.
6. **격리 실패 시 폴백 금지**(권한 낮은 계정으로 못 띄우면 실패). "안전하지 않으면 안 한다"를 명시적 실패로.
7. **메모리 경계 원자 교체**: 준비 완료 전에는 옛 접두+원본 유지, 완료 후에만 경계 이동. 요약이 느려도 요청이 깨지지 않음.

### 5.2 안티패턴과 잡는 게이트
| 안티패턴 | 증거 | 다음 사이클 게이트 |
|---|---|---|
| **단일 SQLite에 모든 것(7.7GiB, task 22만 개)** | 마이그레이션 문서가 백업 한 벌에 8.3GB, 코드모드 receipt 정리에 별도 도구가 필요했고(약 6.6GB 후보) 파일은 줄지 않음 | 보존/정리 정책을 설계 시점에 정한다. "terminal task의 결과를 언제 줄이는가"가 없으면 이후에 마이그레이션 도구가 필요해진다 |
| **문서가 코드와 어긋날 위험이 큰 거대 산문 문서** | runtime.md 한 문단이 수백 단어 규칙을 담음. 운영 문서에 Node 요구가 "26.13.0+"(operations)와 "24.15.0+"(migration)로 서로 다름 | 요구사항 수치는 한 곳(SSOT)에서만 쓰고 나머지는 링크. 테스트나 스크립트가 읽는 값으로 |
| **사용자 한 명에 묶인 설정/경로 하드코딩** | `/home/roy/github/batty`, `/var/lib/batty2`, `se.roybot.batty`, 개인 도메인이 운영 문서에 그대로 | 운영 문서는 템플릿과 실제 설치 값을 분리 |
| **전권 root 에이전트를 "가드레일"로만 제한** | 문서가 직접 보안 경계가 아니라고 인정 | 인정은 좋다. 같은 수준의 한 줄 인정이 Pivot 문서에도 있어야 하고, 경계로 주장하는 것은 별도 격리(예: 브라우저 계정)가 구현된 것에 한정 |
| **거대 파일** | `browser-service.ts` 2017행, `orchestration-workers.ts` 866행, `remote-workers.ts` 840행, `memory.ts` 1072행 | 책임 단위 분리 기준을 정하고, 파일이 800행을 넘으면 리뷰 사유로 |
| **플랫폼 분기 기능의 비대칭** | 클라우드 브라우저 H.264는 Linux 전용, AGENTS.md가 "macOS/Windows에 추가 금지, 사용자가 요청하기 전까지"로 명시 | 의도적 비대칭은 에이전트 지침에 금지로 남기는 방식이 유효(에이전트가 자의로 포팅하는 것을 막음) |

### 5.3 Pivot과의 비교 어휘
- Batty: 영구 대화 1개 + worker(비동기, 보고) + cron. 작업 추적 단위(Ticket 같은 것)와 기간 수명주기(stop/report/Resume/Recovery)는 읽은 범위에서 보이지 않는다. 대신 assignment 개념(`assignment ID`, `latestReport`, `reported`)이 있다.
- 병렬 작업 보고의 "정확히 한 번"은 Batty와 Pots가 모두 `requestId` + commit 내 결정으로 푼다. Pivot의 보고/Receipt 경로가 이 두 구현과 다르다면 이유를 ADR에 남길 것.
- Pivot의 TLA+ 모델은 Batty에 없다(읽은 범위). Batty는 모델 대신 **실제 구버전 fixture와 크래시 재현 테스트**로 증명한다. 두 접근은 상호 보완.
- 사용자 모델: Batty는 owner 1명(passkey). Pivot의 다중 Thread/Router와 직접 비교는 부적절.

## 6. 미확인 / 다음에 할 것 (우선순위)
1. `orchestration-workers.ts`와 `orchestration-lifecycle.ts`를 읽어 `stop`/`resume` 경합(보고 도중 stop)이 Pivot의 stop 경합과 어떻게 다른지 확인.
2. `durable-migration.test.ts`의 fixture 생성 방식을 읽고, Pivot이 pi 업그레이드 때 같은 형태의 "실제 구버전 DB 행" fixture를 갖출 수 있는지 설계.
3. `deploy-lib.sh`와 `deploy.test.sh`의 가짜 시스템 명령 방식을 `verify-environments`의 가짜 launchctl과 대조.
4. `pnpm test:all`과 deploy 테스트를 실제 실행해 문서 주장 검증(WebKit 컨테이너 필요).

## 7. 검증 체크
- 모든 "사실" 행은 읽은 파일을 근거로 달았다. 실행으로 검증한 것은 없다.
- 평가는 근거 파일과 함께 썼고, 개별 사례(예: Node 버전 불일치)는 계열(요구사항 SSOT)로 올려 게이트를 붙였다.
- 읽지 않은 영역(브라우저, 클라이언트, 인증)은 평가하지 않았다.
