# dsh-superagent-prototype 코드 직접 읽기

상태: **분석 기록이다. 결정이 아니다.** 2026-11-05. 글과 프로토타입 문서를 분해한 [structure-analysis.md](structure-analysis.md)에 이어, **소스 코드와 테스트를 직접 읽은** 결과를 정리한다. 기존 [code-analysis.md](code-analysis.md)(커밋 `6337fc82` 기준)와 겹치는 부분은 있으나 이 문서는 이번 클론(`8c32a9dc`, GitHub main) 기준으로 새로 읽었다.

## 0. 방법과 검증 수준

- Source: the dsh-superagent prototype checkout (HEAD `8c32a9dc`, 2026-10-31). Approximately 15,200 lines in `src` (including about 3,500 in the UI `client`) and 7,000 in `tests`.
- 읽기 방식: 영역을 여섯으로 나눠 읽기 전용 에이전트 여섯이 병렬로 읽었다(핵심 도메인, Executor와 Session, 앱 접합부와 모델 인터페이스, Source 계층, 테스트와 운영 스크립트, 쿡북·프롬프트·커스터마이징). 보고는 모두 파일:줄 인용을 달게 했다.
- 제가 직접 소스에서 재확인한 것은 **✔**로 표시한다. 표시가 없는 것은 읽기 에이전트의 보고이며, 신뢰도를 함께 적었다.
- 읽지 않은 것: `src/client`(UI), `src/app/migration.ts`, `docs/006`의 대부분, 의존하는 DSH 하네스 코드(프리셋, steer, inbox, 압축 등). 하네스 동작에 기대는 부분은 "하네스 쪽"으로 표시한다.

## 1. 코드의 모양

| 층 | 파일 | 성격 |
|---|---|---|
| 도메인 core | `src/core/*` (engine, intake, evals, tickets, assignments, replies, stage, model, ports, part, memory 등 약 2,000줄), `src/policy.ts` | **완전히 범용.** GitHub, PR, git이 거의 등장하지 않는다. 의존은 포트(`Repositories`, `Policy`, `Assessor`, `Executor`, `Outbox`)로만 한다. |
| 앱 접합부 | `src/app/*` (runtime, passes, effects, outbox, notices, store, sessions, assessment, resources, cards, tools, prompts, settings) | 지속 큐, 모델 인터페이스, Session 관리. 대부분 범용. |
| Executor | `src/executor/dsh.ts`(673줄), `background.ts` | Worker 생명주기. 구조는 범용, 준비 명령과 환경 변수는 git/gh 전용. |
| Source | `src/sources/*` (github 계열 약 1,000줄, feishu 계열 약 900줄), `kind.ts`, `host.ts`, `registry.ts` | 계약은 도메인 중립, 구현 둘은 각각 GitHub와 Feishu에 묶임. |
| 기타 | `client`(UI), `migration`, `locales` | 이 분석 범위 밖. |

[분석] **core는 코딩 도메인을 모른다.** 코딩 결합은 core 바깥의 세 곳(Source, Executor, 정책의 기본 규칙)에 모여 있다. `core`에서 PR 어휘에 가장 가까운 것은 `Follow`의 `own`, `closed: 'merged'|'closed'`(`model.ts:259-263`)와 정책의 기본 규칙 두 개("Copy fixes", "Visual fixes", `policy.ts:60-62`)뿐이다.

## 2. 설계 패턴 일곱

### 2.1 LLM은 제안하고 코드가 결정한다
- 평가자(LLM)는 `AssessmentOutcome`만 돌려줄 수 있고(`ports.ts:40-46`), 권한과 관련된 판단은 코드가 다시 검증한다.
  - `assessmentOutcome`(`policy.ts:40-57`)은 `rule_assessments`가 활성 규칙 전부를 정확히 한 번씩 다뤘는지 강제하고, 어긋나면 throw한다.
  - `directionAllowed`(`policy.ts:26-29`)는 `implementation_requested === true`, `target_basis !== 'undetermined'`, `!requires_design_decision`의 논리곱만 본다.
  - `intent_evidence`가 없으면 accept를 거부하고, 매칭 규칙이 하나도 없어도 거부한다.
  - strength가 `inferred`인데 mode가 `auto`가 아니면 accept를 `ignore` + `would_accept:true`로 강제 변환한다.
  - `Evals.decideEval`(`evals.ts:278-305`)은 평가가 시작될 때의 정책 버전이 현재와 다르면 무조건 `unavailable`로 무효화한다.
  - stop은 `strength !== 'explicit'`이면 거부한다(`evals.ts:298-299`).
- 코드가 검증하지 못하는 것: 불리언들이 **사실인지**, 인용한 근거가 **실재하는지**(길이 1~700자만 검사, `assessment.ts:27`), 규칙 매칭 판단이 옳은지, `scope`와 `title`의 내용.
- [분석] 이 패턴이 시스템의 중심 설계 원리다. 의미 판단은 LLM이, 그 판단을 **어떤 권한으로 바꿔 줄지**는 코드가 정한다. 단 코드가 막는 것은 형식과 권한이고, 판단의 진실성은 막지 못한다.

### 2.2 후속 메시지의 소유권 프로토콜 (pass-through의 실체)
글은 pass-through를 "코드가 후속 이벤트를 Worker에게 직접 전달"하는 최적화로 소개한다. 코드에서는 별도의 **소유권 프로토콜**이다.
- 구독은 `Thread.subscriptions: string[]`과 역참조 `Ticket.follows`의 쌍으로 저장된다(`model.ts:164, 259-263`). `Intake.receive`(`intake.ts:19-62`)가 Trigger를 구독한 Ticket에 `TicketInput`으로 팬아웃한다(`intake.ts:39`). 봇과 CI는 끝난 Ticket을 깨우지 못한다(`intake.ts:37`).
- 사람의 후속 메시지의 소유자는 `followupOwners`(`model.ts:75-85`)가 정한다. 소유자가 있으면 Eval 큐에 넣지 않는다(`intake.ts:58`).
- **메인 Session은 소유된 메시지를 stop 외에는 다룰 수 없다**: `leftToWorkers`(`part.ts:31-34`)가 `Evals.decide`(`evals.ts:146`)와 `Tickets.attachable`(`tickets.ts:117`)에서 호출되어 `UserError('workerDecides')`를 던진다. 즉 "메인은 follow_up에서 stop만 할 수 있다"는 프롬프트 규칙이 **코드로도 강제**된다.
- Executor는 `handBack`(`part.ts:41-47`)으로 한 번만 되돌릴 수 있다(`Evals.handback`이 두 번째를 `handedBack`으로 거부, `evals.ts:183-187`). 소유자가 더 없으면 Eval로 간다.
- Ticket이 끝날 때 `Tickets.end`(`tickets.ts:345-368`)가 마지막으로 읽은 시점(`readUntil`)을 구해, 읽지 않았거나 확인·답변하지 않은 메시지를 `letGo`(`tickets.ts:325-343`)로 풀어 Eval에 돌려보낸다.
- **"읽음"의 정의**: Worker Session 히스토리에 실제로 들어간 시점이다. `session/event`의 `user/message` 중 출처가 `dsh-superagent`인 것만 `promptedId`로 역매핑해 `engine.inputsRead`를 부른다(`dsh.ts:546-553`). step이 claim했다가 취소·실패로 히스토리에 못 들어가면 읽음이 아니다. 재시작 시에는 옛 복사본을 `agent.inbox.remove`로 지워 "복사본이 하나만" 남게 한다(`dsh.ts:455-457`).
- 재개: `Tickets.wake`(`tickets.ts:252-275`)는 Mandate를 `policy.revalidate`로 다시 검증하고, 실패하면 `refuse()`가 Eval도 Decision도 없이 조용히 놓는다.
- 회귀 흔적: `tests/followups.spec.ts:224` 주석 — "이전 버전은 후속 메시지를 Ticket에 전달하면서 **동시에 Eval 큐에도 넣고 메인 Session에는 알리지 않았다**."
- [분석] pass-through는 "Router를 우회한다"가 아니라 **라우팅 권한을 Worker로 옮기고 그 이양을 안전하게 만드는 프로토콜**(소유자 판정, handback, 미읽음 해제, 읽음의 정의, 재시작 시 복사본 하나 보장)이 따라붙는다. 글의 ablation은 이 프로토콜의 복잡도와 오류 가능성을 재지 않았다.

### 2.3 지속 큐 (outbox 패턴)
- `Store`는 단일 SQLite(`node:sqlite`)이고 `Runtime`이 `proper-lockfile`로 상태 디렉터리를 잠근 뒤에만 연다(`runtime.ts:93-96`). 도메인 집합체는 JSON 블롭이고, 생성 컬럼으로 `ticket.open`, `thread.subscribed`, `outbox.pending` 같은 파생 인덱스를 만든다(`store.ts:29-37`). `atomic`은 중첩 SAVEPOINT이고 `afterCommit` 콜백은 롤백 시 버려진다(`store.ts:135-152`).
- `Effects`: kind/key당 한 행. 같은 대기 중인 행에 다시 enqueue하면 payload만 교체하고 `generation`을 올리며 큐 위치는 유지한다(`effects.ts:63-68`). 실행 중이던 시도가 더 새로운 payload를 지우지 않도록 `seq`와 `generation`을 함께 맞춘다(`effects.ts:132-134`).
- `relay`와 `notice`는 `ordered: true`: 한 번에 하나만 실행하고, 앞 행이 실패하면 뒤 행이 막힌다(`effects.ts:71, 118-124`). `notice`는 같은 `name`이면 대기 중인 것을 최신으로 교체한다(`notices.ts:11-12`).
- 응답(reply)은 `receipts` 테이블에 먼저 기록하고 enqueue한다. 영수증은 **영구 보존**되어 메시지 id가 멱등이다(`store.ts:258` 주석, `outbox.ts:26-29`).
- 전송 직후 영수증 정산 전에 죽으면 재시작 후 다시 보낸다(at-least-once, `outbox.ts:47-50`). 단 채널 계층이 멱등이다: GitHub는 HTML 마커 `<!-- dsh-superagent:id -->`로 기존 댓글을 먼저 찾고(`github-channel.ts:31-33`), Feishu는 `--idempotency-key`를 쓴다(`feishu-channel.ts:19-27`). 읽기 에이전트 하나는 이 채널 멱등을 보지 못해 중복 전송 위험을 높게 평가했으나, Source 계층 보고와 합치면 위험이 닫힌다.
- 오래된 레코드를 **삭제하지 않는다**(Trigger, Decision, 영수증, 완료된 effect 행만 삭제). 보존 정책이나 TTL이 없다.

### 2.4 전이중은 코드가 아니라 설정과 하네스에서 온다
- "5초 뒤 포그라운드 명령을 백그라운드로"는 코드가 아니라 `cordis.patch.yml`의 프리셋 설정이다(`bash-sandbox`, `tool-jobs`의 `timeoutMs: 5000`).
- 코드가 하는 것:
  - `noWait` 가드(`sessions.ts:76-86`): 메인 Session의 `sleep`, 30초 초과 timeout, `job_output` 5초 초과 대기를 거부하고 "보고·후속·새 후보는 저절로 온다, 기다리지 말고 턴을 끝내라"를 돌려준다.
  - 전달 방식: 메인에게는 `agent.steer()`(`delivery.ts:80`, relay), 알림은 깨우지 않고 `agent.inject()`(notice). Worker 입력도 실행 중에는 steer, 깨울 때만 슬롯을 하나 더 예약한다(`dsh.ts:293-325`).
  - 슬롯: `WorkerSlots`(`dsh.ts:224-238`)는 사람이 깨우는 wake에 한해 `max + 1`까지 허용한다. ✔ 빈 슬롯은 새 launch보다 wake가 먼저 가져간다. 백그라운드 작업은 턴 뒤 30분(`BACKGROUND_LIMIT_MS`)이고, 넘기면 셸 job은 kill하고 subagent는 계속 두며 `waiting`을 보고한다.
- [분석] 글의 "비동기 start/stop ReAct 루프"는 이 프로토타입에서 **하네스의 기능을 켜고 프리셋을 맞추는 것**이다. 한 턴 중 도착한 여러 알림을 하나의 LLM 호출로 합치는 배칭(글 2.1, 7.2)은 이 코드에 없다. relay는 한 행씩 `steer`로 들어간다. 합치는 일이 있다면 하네스가 다음 step에서 inbox를 소비할 때다(docs 007도 그렇게 적는다. 하네스 쪽이라 확인하지 못했다). 코드가 스스로 배칭하는 곳은 **Eval에서 Thread별로** Trigger를 한 배치로 묶는 것(`evals.ts:71-114`)이다.

### 2.5 모델 인터페이스: 카드, 읽기 포인터, 한 홉 회상
- 모든 카드는 미리보기와 `read: <resource-path>` 포인터를 함께 준다(`cards.ts`). `textPage`는 UTF-16 코드 유닛으로 자르고 `next_offset`을 돌려준다(`cards.ts:88-91`). 한도: 보고 요약 600자, 배정 1,500자(`dsh.ts:124`, `notices.ts:110`), 평가 창은 Trigger 4,000자, 가까운 두 메시지 1,200자, 나머지 400자, 창 밖 stub 50자(`assessment.ts:46, 190-205`).
- "Inline & Spill", "Chain of Recall"이라는 이름은 **코드와 문서 어디에도 없다**(저장소 전체 검색). 글의 개념이 카드와 `orchestrator_read` 리소스로 구현되어 있을 뿐이다.
- 참조 그래프는 id로 이어진다: `trigger_id → disposition.fanout → ticket_id`, `ticket → origin.triggerId`, `decision ↔ triggerIds`, `trigger_thread` 테이블. `orchestrator_read`는 **한 호출에 한 홉**만 펼친다(예: `trigger/<id>`는 `replied_to`와 앞뒤 이웃, `resources.ts:230-245`). 더 깊이 가려면 id로 다시 부른다. 자동 연쇄 확장은 없다.
- **메인 Session의 컨텍스트 압축 로직이 `src`에 없다**(✔ `compact`는 카드의 "compact"라는 단어와 UI 라우팅에만 나온다). 프롬프트가 "압축 뒤에는 Ticket 요약을 확인해 중복 작업을 막으라"(`dispatch.md:44`)고 할 뿐이고, 압축은 하네스 책임이다. 컨텍스트 팽창은 포인터 방식으로 **예방**한다.
- 프롬프트 크기가 테스트로 관리된다: `tests/model-surface.spec.ts:40`이 역할별 글자 수 예산(orchestrator 59,000자, worker 40,500자)을 넘지 않는지 검사한다. 즉 메인 Session의 시스템 프롬프트가 5만 자 규모다.

### 2.6 주의력 보호: 코드가 강제하는 것과 프롬프트에만 있는 것
| 규칙 | 분류 | 근거 |
|---|---|---|
| IM 100단어 상한(링크 라벨과 URL 포함) | **코드** | ✔ `src/infra/text.ts:3,13-14`가 throw |
| 라우팅 노트 30단어 | **코드** | `tools/main.ts:17-18` |
| 질문은 한 번에 하나 | **코드(구조)** | Ticket에 `attention?: Attention` 단일 필드(`model.ts:287`) |
| 응답 목적(purpose) 게이트 | **코드** | ✔ `core/replies.ts:64-88`: `result`는 ready, `attention`은 저장된 질문과 일치, `answer`는 사람의 질문이고 Worker의 허가 필요 |
| ack는 같은 trigger에 한 번 | **코드** | `core/replies.ts:50-56`의 멱등 키. 언제 부를지는 프롬프트 |
| 소유된 후속 메시지는 메인이 못 가로챔 | **코드** | `workerDecides`(2.2) |
| 명시 요청만 stop | **코드** | `evals.ts:298-299` |
| 설정 저장 도구는 환경·계정 CLI를 못 바꿈 | **코드** | ✔ `settings.ts:45,51` (패널 출처만) |
| "메인은 코드를 읽지 않는다" | 프롬프트 | 프리셋에 `bash`, `read`가 있음(`sessions.ts:263`) |
| "비슷한 주제는 새 요청, attach 금지" | 프롬프트 | `attachable()`은 소유권·stop·Mandate만 검사(`tickets.ts:106-113`), 참조 여부는 안 봄 |
| "요청을 조용히 버리지 않는다" | 프롬프트 | handback·ack 호출을 강제하는 코드가 없다. 단 Ticket 종료 시 미해결 메시지는 Eval로 풀려나는 안전망이 코드에 있다 |
| "`ready` = 검토된 구현 + 체크 통과" | 프롬프트 | 코드는 상태 전이만 검증(`result`가 ready일 때만 전송) |
| "불확실하면 조용히 무시" | 프롬프트 | 모델 판단 |
| 자동 리뷰 3라운드 상한 | 프롬프트 | 카운터 코드 없음 |
| 팀 섹션 편집으로 바꿀 수 있는 범위 | — | 프롬프트 파트 14개 전부 덮어쓰기 가능하되, Gate·Mandate·도구 검사·계정 래퍼는 못 바꾼다(`docs/004`, `prompts.ts:14-26`) |

[분석] 주의력과 관련된 보장 중 **전송 계층에서 강제되는 것**(길이, 목적, 중복, 소유권)은 믿을 수 있고, **내용과 시점의 판단**(무엇이 알릴 만한가, 무엇이 같은 일인가)은 프롬프트에만 있다.

### 2.7 "끝"의 정의는 Source가 꽂는 선택 지점이다
- 쿡북 `docs/008`은 사실상 레시피가 하나다("Add a Source", `##` 제목 하나, ✔). 비코딩 업무로 가는 공식 경로가 "새 Source 플러그인을 코드로 쓰는 것"뿐이라는 뜻이다. 쿡북의 말: "Thread를 Ticket 완료에 묶는 것은 Source의 Thread 생명주기가 작업이 끝났는지를 결정할 때만, GitHub PR처럼 `ctx.tickets.bindThread`를 쓰라"(`008:412-413`), "언제 Ticket이 끝나는지는 여전히 Engine이 결정한다"(`:414`).
- PR 바인딩의 구현: 브랜치 마지막 세그먼트가 Ticket의 짧은 이름과 문자열로 일치하면 소유(`github-pull.ts:23-24`), 또는 Executor가 `orchestrator_report progress pr_number`로 명시. 열림·병합·닫힘은 폴링으로 재조정하고(`observePull`), Source는 **사실만 보고**하며 끝낼지는 core가 정한다(`ctx.tickets.threadClosed`).
- [분석] 완료 판정에는 두 층이 있다. 기본은 Executor의 `ready` 보고. 그 위에 **Source가 외부 객체의 상태 기계로 완료 신호를 덧붙일 수 있는 선택적 연결점**(`bindThread`)이 있다. PR 없는 `ready`는 그대로 완료다(`docs/003`). 이 구조는 Pivot의 ADR 0001(완료 판정은 Executor 몫)과 같은 기본값을 갖되, 외부 신호를 꽂을 자리를 Source 계약에 둔 점이 다르다.

## 3. 글·문서와 코드의 차이

| 주제 | 글·문서 | 코드 |
|---|---|---|
| Router 배칭 | 한 턴 중 쌓인 Trigger를 다음 LLM 호출에 합쳐 주입(글 2.1) | relay는 한 행씩 `steer`. Thread별 Eval 배치만 코드. 합치기가 있다면 하네스 쪽 |
| Chain of Recall | 참조 그래프를 따라 여러 hop 회상(글 3.3) | id 그래프는 있으나 `orchestrator_read` 한 호출에 한 홉. 이름은 코드에 없음 |
| 컨텍스트 압축 | 글은 Router 맥락 성장을 문제로 지적 | `src`에 구현 없음. 포인터로 예방하고 압축은 하네스 |
| Watchdog | 모델이 진척과 표류를 판단하는 독립 세션(글 6) | **어디에도 없다.** 아래 4절 |
| 컴퓨트·상태·환경 분리 | 클라우드 컨테이너 + DB + BYOM(글 5) | 단일 프로세스 + SQLite + 운영자 OS 사용자. README도 일부 미구현을 인정 |
| Correlation | 도메인의 핵심 개념(docs 001) | Source 두 구현 모두 `threads`가 항상 길이 1이라 **실사용되지 않는 확장점**(✔ `github-trigger.ts:69,85,100,104`, `feishu-trigger.ts:37`). `intake.ts:37`이 다중 Thread를 처리할 준비는 되어 있다 |
| 후속 stop | "Eval 없이" 처리(docs 002) | 실제로는 `directEval`이라는 **gate만 하는 일회용 Evaluation 객체**를 만들어 Decision을 남긴다(`evals.ts:243-255`). 문서에 이 이름이 없다 |
| 능동 평가 | 세 사실을 독립 확인(admission 프롬프트) | 프롬프트가 정의하고 모델이 수행하며, 코드는 그 결과 필드의 논리곱만 문으로 강제(2.1) |

## 4. Watchdog과 정체 감지: 두 번 독립 확인된 부재

코드 전체에서 `stall|stuck|idle timeout|no progress|heartbeat|deadline|watchdog`를 찾았다. "진행이 멈췄는지"를 보는 것은 세 가지뿐이다.
1. **Eval 마감**(`evals.ts`, 기본 120초): 후보가 메인에 전달된 뒤 시간 안에 Decision이 없으면 최대 두 번 재큐하고 `unavailable`로 기록. 라우팅 판단에 대한 데드라인이다.
2. **백그라운드 30분 한도**: 셸 job만 kill, subagent는 계속 둔다(`dsh.ts:662`). 작업 리소스에 대한 것이다.
3. **외부 시간별 점검 프롬프트**(`docs/006`): `status` 종료 코드를 보는 프로세스 liveness. `scripts/dsh-superagent`의 `part_errors`는 health `error` 항목만 모으고 Ticket은 보지 않는다.

`HealthBoard`는 이름별 단일 작성자 규칙만 강제하는 단순 레지스트리이고 시간을 재지 않는다. 패널의 `person` 목록과 `problems`는 Ticket 단계가 `person`인 것(사람 입력이 필요한 상태)과 명시적 오류만 보여 준다.
- [분석] **한 Ticket이 `working`에 영원히 머물러도 알리는 장치가 없다.** 글의 Watchdog(P7: 프로세스는 살아 있는데 진척이 없는 이상)은 이 구현에서 해결되지 않았다. 구조적으로 빠져 있는 문제다.

## 5. 테스트가 말해 주는 것

**계약(테스트가 고정한 보장)**
- 후속 메시지: 열린 Ticket에 도달한 후속은 Worker가 소유하고 메인은 카드만 받는다(`followups.spec.ts:14`). 두 Ticket이 동시에 받은 메시지는 handback하지 않은 쪽이 가진다(`core-engine.spec.ts:854`).
- 읽음: step이 claim했지만 히스토리에 못 들어간 메시지는 읽지 않은 것이다(`runtime-concurrency.spec.ts:630` 이후 11개 테스트, `core-engine.spec.ts:1554`).
- 슬롯: 사람 메시지는 한도를 넘어 하나 더 깨운다(`runtime-concurrency.spec.ts:868`).
- 재시작: 중단된 Assignment는 복구 메모와 함께 재시작, 대기·blocked 상태는 유지(`runtime.spec.ts:523, 801`).
- 순서: 실패한 ack 뒤의 result는 ack 이후에 가고, 다른 Ticket의 메시지는 막히지 않는다(`runtime.spec.ts:1165-1196`).
- stop과 재개: 사람의 명시 지시만 stop하고, 어떤 사람의 메시지든 끝난 Ticket을 되살린다(Mandate가 유지되는 한)(`core-engine.spec.ts:289-346`).

**테스트되지 않는 것**
- LLM Session은 전부 가짜다(`tests/fixtures/host.ts`). 도구 호출은 테스트가 손으로 지정한다. 따라서 라우팅 정확도, 평가의 정밀도와 재현율, 완료 보고의 진실성, Worker 결과의 품질은 **저장소 어디에도 평가가 없다**. `assessment.spec.ts`도 도구 노출과 창 로딩만 본다.
- `model-surface.spec.ts`는 정확성이 아니라 **표면 드리프트**를 본다: 도구 이름·설명·스키마·프롬프트가 문서 용어와 일치하는지, 금지 문구(`BANNED` 정규식 넷)를 쓰지 않는지, 글자 수 예산. 이 금지 문구들은 과거에 프롬프트에 섞여 들어가 모델이 잘못 행동했던 설명의 재발 방지로 읽힌다.
- 정체 감지: 위 4절.

**실제로 겪은 실패의 흔적**
- 후속 메시지의 이중 라우팅(Worker 전달 + Eval 큐잉 + 메인에 무통지)(`followups.spec.ts:224` 주석).
- Ticket을 시작시킨 Trigger가 Eval에 남는 문제(`core-engine.spec.ts:1320` 주석).
- 모델·네트워크의 일시 오류 한 번에 Ticket 전체가 실패하던 과잉 전파: 이를 3회 백오프로 고침(`runtime-concurrency.spec.ts:191`).
- 이유(reason)를 자유 텍스트에서 코드로 바꾸는 리팩터와 읽기 시점 변환 마이그레이션(`migration.spec.ts:437`).

## 6. 약점 (신뢰도 표기)

| 지점 | 근거 | 신뢰도 |
|---|---|---|
| 평가자가 보고하는 불리언의 진실성을 코드가 검증하지 못함 | `policy.ts:26-28`, `assessment.ts:27` | 높음 |
| 오래된 레코드의 영구 보존(성장 한도 없음) | `store.ts:258` 주석, 삭제 코드 부재 | 높음 |
| 정체한 Ticket을 알리는 장치 부재 | 4절 | 높음(독립 두 번 확인) |
| Router 순수성과 "비슷한 주제는 붙이지 않는다"가 프롬프트 전용 | `sessions.ts:263`, `tickets.ts:106-113` | 높음 |
| GitHub 알림 읽기: 스위치를 켜기 전의 활동은 영구히 읽지 않음. Source가 오래 꺼졌다 켜지면 폴링 수평선으로 중간 구간을 조용히 건너뜀 | `github.ts` 주석, `Math.max(…, horizon)` | 높음 |
| 리뷰 봇이 일반 계정이면 사람으로 취급됨(주석이 자인), 신뢰 경계가 프롬프트에 위임 | `github-trigger.ts:44-47` | 높음 |
| `personal`(사람이 Session에 직접 쓴 메시지) 맵이 메모리에만 있어 재시작 중 "사람이 시작한 턴" 판정이 어긋날 수 있음 | `dsh.ts:216` | 높음(코드 근거), 영향은 미확인 |
| 보고와 배달의 시각 비교 하나(`deliveredAt >= report.at`)에 의존하는 경합 | `dsh.ts:386`, `assignments.ts:81` | 중간 |
| PR 바인딩이 브랜치 마지막 세그먼트의 문자열 일치. 같은 이름의 브랜치로 오탐 가능 | `github-pull.ts:23` | 중간 |
| 평가 배치에서 가장 강한 Trigger 하나가 Mandate의 actor/basis를 정함. 나머지 Trigger의 근거는 Decision.reason에만 남음 | `evals.ts:18,99-102` | 중간 |
| 신뢰 모델과 자격증명 문제는 열려 있음 | 글 8.4, docs 007 | 높음 |
| 규칙 매칭이 어긋나면 `Error`(not `UserError`)를 던져 트랜잭션 롤백 가능성 | `policy.ts:44` | 낮음(호출 경로 미확인) |

## 7. 비코딩 업무로 옮길 때

- **그대로 쓸 수 있는 것**: 도메인 모델과 core 전체, 소유권 프로토콜, 지속 큐 패턴, 카드와 읽기 포인터, 주의력 보호의 전송 계층 강제, Source 계약(`scope`, `channel`, `threadContext`, `find`, `repliesTo`, `policy`, `health`).
- **새로 정해야 하는 것**(Source 구현자가 답해야 하는 질문):
  1. **Thread의 단위**: GitHub는 이슈·PR 번호, Feishu는 토픽 루트. 이메일은 스레드 헤더, 캘린더는 이벤트 인스턴스, 문서는 코멘트 anchor가 될 수 있다.
  2. **"PR에 해당하는 것"**: 에이전트가 만들고, 사람이나 다른 시스템이 독립적으로 승인·거부하는 **상태 기계를 가진 객체**(예: 보내기 전 메일 초안, 제안 모드의 편집)가 있으면 완료 판정과 재개가 성립한다. 없으면 `ready` 단독 종료가 기본 경로다.
  3. **폴링 수평선**: 과거로 14일이라는 가정은 미래 이벤트를 기다리는 도메인(캘린더)에서 뒤집어야 한다.
  4. **봇 판정**과 **주소 지정(mention/direct)**은 플랫폼별 식별자에 묶여 있다.
- 커스터마이징 표면(Policy 규칙, accept mode, admission 표, 허용·봇 목록, 팀 섹션 세 개, 프롬프트 파트 14개 덮어쓰기, 팀 skill, 실행 변수·준비 명령·차단 명령)으로는 **프롬프트와 정책**을 바꿀 수 있지만, 완료 신호와 격리 단위는 바꿀 수 없다. 이는 코드 작업이다.
- 코딩에 강결합된 것: PR이 완료를 정의함, git worktree가 격리 단위, CI와 리뷰 라운드가 검증자, `DSH_SUPERAGENT_GITHUB_*` 변수, `gh` CLI 전제.

## 8. Pivot 설계에 주는 시사 (분석)

- [사실] 코드는 후속 메시지의 pass-through를 **소유권 프로토콜**로 구현한다(2.2). ADR 0002가 "Router 하나, 판단 하나"를 택해 피한 비용이 바로 이 프로토콜이다. ADR 0002가 근거로 든 ablation 수치(결정 +30%, 토큰 +37%)는 이 프로토콜의 복잡도와 정확도를 반영하지 않는다.
- [사실] 이 시스템에서 코드가 가장 단단히 강제하는 것은 "LLM이 낸 것을 권한으로 바꿔 줄지"와 "사람에게 가는 말의 형식·목적·중복"이다. 가장 느슨한 것은 "무엇이 같은 일인가"와 "정체한 일을 알아채기"다.
- [분석] Pivot이 이미 같은 방향으로 간 곳: core가 plugin 없이 선다(ADR 0011), 완료 판정은 Executor 몫(ADR 0001), 결정적 Ticket ID(ADR 0004), 구조 신호로만 Thread 연결(ADR 0005). 이 코드가 보여 주는 달라지는 곳: 외부 완료 신호를 꽂을 **Source 쪽 연결점**이 없다, 정체 감지는 roadmap의 Watchdog(S7)이 맡는다(이 프로토타입에는 없음), 평가 하네스(`packages/e2e/eval/`)는 이 프로토타입에 없는 것을 이미 갖췄다.
- [분석] 문제의식 후보로 돌려 보면: 이 프로토타입에서 **측정되지 않고 테스트되지 않은 채 구조가 의존하는 것**(라우팅 정확도, 평가 정밀도, 완료 보고의 진실성, 정체 감지)이 곧 벤치마크가 채워야 할 자리다.

## 9. 상태기계 검증

이 문서의 소유권 프로토콜, Eval, 재개, 크래시, 응답 경로를 TLA+로 옮겨 모든 순서를 검사했다. 결과와 반례는 [tla/README.md](tla/README.md)에 있다. 요약: 모든 가드가 있을 때 안전 약속(메시지 유실 없음, 이중 라우팅 없음, stop 불가역)은 성립하고, 가드를 하나씩 빼면 각각 깨진다. 활성 쪽에서는 정체 감지 부재(2절 4)가 모델에서도 확인되고, idle Worker가 읽지 않은 steer 메시지를 쥐는 경우는 하네스 동작에 달린 미해결 항목으로 남았다.

## 10. 아직 확인하지 못한 것

- 하네스 쪽 동작: `steer`가 한 step에서 여러 메시지를 합치는지, 프리셋의 5초 규칙이 실제 얼마나 일관되게 적용되는지, 세션 압축의 방식과 시점.
- `send_message`, `list_agents`, `interrupt_agent`가 자식 subagent만 다루는지(구조상 그렇게 보이나 하네스 코드를 보지 못했다).
- 실행 시의 실제 동작. 이 세션에서는 테스트도 빌드도 돌리지 않았다.
- UI(`client`)와 마이그레이션 코드.
