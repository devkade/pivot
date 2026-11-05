# dsh-superagent 종합 아키텍처 정리

상태: **분석 기록이다. 결정이 아니다.** 2026-11-06. 대상은 `dsh-superagent-prototype` HEAD `8c32a9dc`. 근거는 [code-reading.md](code-reading.md)(소스), [structure-analysis.md](structure-analysis.md)(문서), [tla/README.md](tla/README.md)와 [tla/chart/README.md](tla/chart/README.md)(상태기계)다. 이 문서는 그 셋을 **경계·책임·상태 소유·의존 방향·확장점** 축으로 다시 배치한 것이고, 새로운 소스 읽기는 없다. 글에 대한 평가는 [article-assessment.md](article-assessment.md)에 있다.

## 1. 층과 경계

| 층 | 파일 | 아는 것 | 모르는 것 |
|---|---|---|---|
| **core** | `src/core/*` 약 2,000줄, `src/policy.ts` | Trigger, Thread, Ticket, Assignment, Eval, Decision, Report, Attention, Mandate. 전이 규칙과 보관 규칙 | GitHub, PR, git, 세션, HTTP, 모델. 도메인 어휘가 거의 없다(`Follow.own`, `closed: merged\|closed`가 유일한 예외) |
| **app** | `runtime`, `passes`, `effects`, `outbox`, `notices`, `store`, `sessions`, `assessment`, `resources`, `cards`, `tools`, `prompts`, `settings` | 지속 큐, 모델 접합, Session 관리, 카드/포인터, 패널 표면 | 도메인 규칙(없다). 합성 루트일 뿐이다 |
| **executor** | `dsh.ts` 673줄, `background.ts` | Worker 생명주기, 슬롯, 전달·읽음, 재시작 복구 | 도메인 판단. 구조는 범용, 준비 명령과 환경 변수만 git/gh 전용 |
| **sources** | `github-*` 약 1,000줄, `feishu-*` 약 900줄, `kind/host/registry` | 플랫폼별 Thread·멘션·봇·폴링·채널 멱등 | Ticket이 언제 끝나는지(core가 정한다) |
| **client** | `src/client` 약 3,500줄 | 패널 UI | — (이 분석 범위 밖) |

의존 방향은 한 방향이다: **core는 포트 다섯 개에만 의존하고, app·executor·sources가 그 포트를 구현한다.** 그래서 core를 코딩 없이 읽을 수 있고, 모델도 core의 상태기계만 옮겨서 만들 수 있었다.

| 포트 | 감추는 것 | 구현 |
|---|---|---|
| `Repositories` | 도메인 집합체의 저장·조회 | SQLite Store |
| `Policy` | 규칙, accept mode, 버전, 재검증 | `policy.ts` + 설정 |
| `Assessor` | 의미 판단(LLM) | 메인 Session 도구 |
| `Executor` | Worker 실행 | DSH Session |
| `Outbox` | 외부로 나가는 말 | Effects + Source 채널 |

## 2. 상태 소유권

이 시스템에서 "누가 무엇을 쓰는가"가 곧 안전의 절반이다. 모델의 변이 검사 8건이 전부 이 표의 어느 줄을 지웠을 때 깨진다.

| 상태 | 저장 위치 | 쓰는 주체 | 읽는 주체 | 비고 |
|---|---|---|---|---|
| 도메인 집합체(Ticket·Thread·Trigger·Decision·Report) | SQLite, JSON 블롭 | core 트랜잭션만 | 전부 | 생성 컬럼으로 `ticket.open`, `thread.subscribed`, `outbox.pending` 인덱스 |
| `Thread.subscriptions` ↔ `Ticket.follows` | 위와 같음 | `Intake.receive`, `Tickets.end` | 팬아웃, 소유자 계산 | **쌍으로 유지해야 한다.** 한쪽만 고치면 소유권이 어긋난다 |
| 외부 효과 큐 | `Effects` (kind/key당 한 행) | core(트랜잭션 안에서 enqueue) | 워커 패스 | 재-enqueue는 payload 교체 + `generation` 증가, 큐 위치 유지 |
| 응답 영수증 | `receipts` | `Outbox.send`(enqueue와 같은 트랜잭션) | 재시작 복구 | 영구 보존. 메시지 id가 멱등 키 |
| Session 히스토리 | 하네스 | 하네스 | `inputsRead`가 `promptedId`로 역매핑 | "읽음"의 유일한 정의 |
| Session inbox(steer된 미소비 메시지) | 하네스 | executor가 steer | 하네스 | **시스템 밖.** `InboxWakes` 가정의 대상 |
| `personal`(사람이 Session에 직접 쓴 메시지) 맵 | 프로세스 메모리 | executor | executor | 재시작하면 사라진다. "사람이 시작한 턴" 판정이 어긋날 수 있다 |
| `HealthBoard` | 메모리 | 이름별 단일 작성자 | 패널 | 시간을 재지 않는다 |
| 파생 상태(Ticket 단계, 소유자, 패널 숫자) | 저장 안 함 | — | 계산 | "모든 것이 저장된 Report와 Input에서 도출된다" |

원칙 두 개가 표에서 보인다.
1. **저장 먼저, 수행 나중에.** 외부 효과는 트랜잭션 커밋 뒤에만 나가고, 영수증이 먼저다.
2. **파생은 저장하지 않는다.** 단계·소유자·패널 숫자가 모두 계산값이라 재시작이 상태를 되돌릴 수 없다. 대신 계산 규칙이 바뀌면 과거가 다시 해석된다(그래서 `migration.ts`가 필요하다).

## 3. 확장점: 설정으로 바뀌는 것과 코드여야 하는 것

| 바꿀 수 있다(설정·프롬프트) | 바꿀 수 없다(코드) |
|---|---|
| Policy 규칙, accept mode(`off`/`observe`/`auto`), admission 표, 허용·봇 목록 | **완료 신호**(`bindThread` 계약) |
| 팀 섹션 3개(Communication, Ticket scope, Delivery requirements), 팀 skill | **격리 단위**(worktree) |
| 프롬프트 파트 14개 덮어쓰기 | **Thread의 단위**(이슈·PR 번호) |
| 실행 변수, 준비·차단 명령 | **폴링 수평선**(14일) |
| — | **봇·멘션 판정**(플랫폼 식별자) |

경계는 "모델이 받는 지시"와 "호스트가 강제하는 것"이다. 프롬프트를 다 덮어써도 Gate·Mandate·도구 검사·계정 래퍼는 못 바꾼다. 반대로 **완료 정의와 격리 단위는 프롬프트로 못 바꾸고 Source를 새로 써야 한다** — 비코딩 도메인으로 갈 때 실제 비용이 여기 있다.

## 4. 실패 경계

| 실패 | 흡수되는 곳 | 새는 곳 |
|---|---|---|
| 모델·네트워크 일시 오류 | 3회 백오프 후 재시도 | 소진 시 `failed`(사람 대기) |
| 전송 직후·정산 전 프로세스 죽음 | 영수증 + 재전송(at-least-once) | **채널이 멱등이 아니면 중복 게시** |
| 전달 후 읽히기 전 재시작 | 다시 전달(`dsh.ts:519-536`) | 하네스가 inbox의 미소비 메시지로 턴을 다시 여는가(`InboxWakes`) |
| 채널 장애 | ordered effect, 5~300초 재시도 | 앞이 3회 연속 실패하면 뒤가 먼저 나간다(의도) |
| 대화 소실 | `channelGone` drop + 기록 | 사용자는 결과를 못 본다 |
| Mandate 무효화 | `revalidate` 실패 → `refuse()` → `letGo` | — |
| Eval 마감 | 재큐 2회 → `unavailable` | 패널에서만 보인다(재평가 가능) |
| 정책 변경 | 영향 Ticket에 `policy-changed` Input | Worker가 범위를 넓히면 프롬프트에 의존 |
| 보고 없이 턴 종료 | 호스트가 `waiting` 기록 + relay | — |
| **Worker가 멈춤** | **없음** | Ticket이 `working`에 영원히 남는다 |

마지막 줄이 이 아키텍처의 유일한 구조적 구멍이다. 나머지는 전부 "누가 흡수하는지"가 정해져 있다.

## 5. 상태기계 두 개 (statechart)

검증 모델(3메시지 구성에서 약 4,300만 상태)은 사람이 읽을 수 없어서 두 개로 투영했다. 투영이 검증 모델과 같은지는 `project.py`가 양방향으로 대조한다(그 대조가 모델 오류 3건을 잡았다).

| 차트 | 단계 | 전이 | 보여 주는 것 | 보여 주지 않는 것 |
|---|---|---|---|---|
| [Ticket 하나의 수명주기](tla/chart/ticket-life.svg) | 8 (`none` `working` `idle` `blocked` `failed` `done` `dropped` `stopped`) | 15 | Ticket이 사람에게 보이는 단계. `stopped`는 종결, `done`·`dropped`는 사람의 메시지로 다시 열린다 | 정체(멈춤), PR 리뷰 대기, 여러 Ticket의 상호작용 |
| [요청 메시지 한 건의 여정](tla/chart/message-journey.svg) | 10 (`unsent` `wait` `deciding` `ownwait` `owndel` `ownread` `acked` `ignored` `newticket` `unavail`) | 16 | 메시지가 지금 누구 손에 있는가. 유실 상태가 없다 | 다중 Thread, 봇·CI, 두 Ticket이 동시에 소유하는 경우 |

차트에서 읽어야 할 세 가지.

1. **Ticket의 정체성이 Session의 정체성과 분리되어 있다.** `working → idle → blocked → working`이 세션 교체 없이 일어나고, 채널이 IM에서 GitHub로 바뀌어도 같은 Ticket이다. 이 구조가 글의 Continuous를 구현하는 실제 방식이다.
2. **능동 접수는 상태가 아니라 진입 조건이다.** `none → working`("첫 요청이 접수된다")에는 "사람이 지목했는가"가 없다. Proactive는 이 전이의 **전제조건**에 있고, 차트 밖이다. 즉 차트로는 능동성의 유무를 구별할 수 없다.
3. **9번째 단계가 없다.** 8단계는 사람이 보는 상태를 빠짐없이 나눈 것이고, 그 빠짐없음이 곧 한계다. "살아 있지만 진척이 없다"에 해당하는 단계가 없으므로, 그런 Ticket은 `working`으로 보인다. 글 P7이 지목한 실패 모드가 차트에서 사라지는 이유다.

## 6. 이음매 넷

아키텍처의 강도는 층이 아니라 **이음매**에서 결정된다. 이 시스템은 네 곳에서 성질을 위임한다.

| 이음매 | 이쪽이 보장하는 것 | 저쪽이 보장하는 것 | 새면 어디로 새는가 |
|---|---|---|---|
| 의미(LLM) ↔ 권한(코드) | 형식, 권한, 전이, 보관 | 판단의 진실성 | 라우팅·능동·완료 주장의 품질. **증명 밖** |
| 저장소 ↔ 채널 | at-least-once, 순서, 영수증 | 정확히 한 번 보임 | 새 Source가 멱등을 안 만들면 중복 |
| 시스템 ↔ 하네스 | 전달·읽음·슬롯·재시작 | inbox 재개, 배칭, 압축, 5초 규칙 | `AllAccounted` 전체가 하네스 가정에 달림 |
| 완료(Executor `ready`) ↔ 외부 객체 | 기본 완료 | PR·CI·리뷰 같은 독립 검증 | 외부 검증자가 없으면 `ready`의 진실성은 아무도 모른다 |

이음매 넷 중 셋은 상대가 저장소 밖에 있고, 하나(의미/권한)는 저장소 안이지만 의도적으로 증명하지 않는다. **아키텍처가 깨끗한 이유는 이음매가 적어서가 아니라, 이음매마다 무엇을 위임했는지 적어 두었기 때문이다.**

## 7. Pivot ADR과의 대응 [분석]

| 이 구조의 결정 | Pivot 쪽 | 차이 |
|---|---|---|
| 완료는 Executor의 `ready`가 기본, 외부 객체는 Source가 붙이는 선택적 연결점 | ADR 0001(완료 판정은 Executor 몫) | **연결점의 유무.** Pivot에는 외부 완료 신호를 꽂을 자리가 없다 |
| Router 하나, 판단 하나 | ADR 0002 | 프로토타입은 pass-through로 후속 메시지의 라우팅 권한을 Worker에 넘긴다. 그 대가가 소유권 프로토콜 5장치 + 가드 8개 |
| Ticket ID는 결정적 | ADR 0004 | 같다 |
| Thread 연결은 구조 신호로만(Correlation은 라우팅하지 않음) | ADR 0005 | 같다. 다만 프로토타입의 `Correlation`은 두 Source 모두 길이 1이라 실사용되지 않는 확장점 |
| core가 플러그인 없이 선다 | ADR 0011 | 같다. 포트 5개가 그 경계다 |
| 정체 감지는 시스템 밖 Watchdog | roadmap S7 | 프로토타입에는 없고, 모델이 부재를 확인했다 |

## 8. 이 아키텍처가 답하지 않는 것

- **판단의 품질**(라우팅·능동·완료): 코드 테스트는 LLM을 가짜로 두고, 모델은 LLM을 비결정 선택자로 둔다. 둘 다 의도적으로 답하지 않는다.
- **정체**: 흡수할 주체가 없다.
- **보존**: 오래된 레코드를 지우지 않는다. TTL도 보존 정책도 없다.
- **보안 경계**: Worker는 운영자 OS 사용자로 승인 없이 실행되고, 래퍼는 "보안 경계가 아니다"라고 문서가 명시한다.
- **컴퓨트·상태·환경 분리**: 글의 5절은 구현되어 있지 않다.
