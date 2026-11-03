> **이 문서는 더 이상 용어집이 아니다(2026-11-02).** 현재 용어는 저장소 루트의 [GLOSSARY.md](../../../GLOSSARY.md)가 정본이다. 이 문서는 2026-11-02의 용어 통일 결정 기록이자 옛 문서(lane, Lead, Verification 등)를 읽는 번역표로 남긴다. 이후의 결정(Verification 폐기, 연결 종류, plugin 범위)은 이 문서에 반영하지 않았다.

# 용어 통일: DeepSeek superagent 용어로

상태: **용어 결정.** 사용자의 "전체 통일하자"(2026-11-02)에 따른 용어집이다. 설계 결정이나 구현 승인이 아니다. 기준은 프로토타입 문서 용어집(`docs/001-domain.md`, 커밋 `6337fc82`)이고, 코드와 프롬프트가 쓰는 별칭을 함께 적는다. 근거 분석은 [코드 분석 노트](../../research/agent-systems/deepseek-super-agent/code-analysis.md)(특히 2·3·5·14절)다.

**이 결정은 2026-10-11의 용어 결정("운영 agent가 아닌 lane agent", "gateway가 lead agent")을 대체한다.** 이후 문서는 아래 용어를 쓴다.

## 이름: Pivot

제품 이름을 **Ragna에서 Pivot으로 바꾼다**(사용자 결정, 2026-11-02). **pi + bot**을 합친 말로, 누구나 바꿀 수 있는 bot이라는 뜻이다. pivot은 기준점을 축으로 어느 방향으로든 바뀔 수 있다는 의미도 가진다. 옛 문서의 "Ragna"는 Pivot으로 읽는다. 저장소도 같은 날 디렉터리 이름을 `pivot`으로 바꾸고 새 remote(`github.com/devkade/pivot`)에서 기록을 새로 시작했다. `.re0/` 기록에 남은 `ragna-mode-experimental` 경로는 당시 경로이며 고치지 않는다.

## 원칙

1. DeepSeek 쪽에 대응이 있는 용어는 그 이름으로 통일한다.
2. 대응이 없는 우리 용어는 그대로 둔다(5절).
3. 한 용어는 한 뜻이다. 특히 **Eval은 완료 확인이 아니다**(7절).
4. 우리가 아직 메커니즘을 채택하지 않은 용어는 **예약어**로 표시한다(4절). 용어만으로 기능을 약속하지 않는다.
5. 기존 문서와 사용자 원문 인용은 고치지 않는다. 6절의 번역표로 읽는다.
6. 코드 식별자(`orchestrator`/`worker` 같은 별칭 사용 여부)는 구현 시 정한다.

## 1. 층, 역할, 단위

글의 두 층은 **논리적 책임 구분**이다. 한 층이 세션 하나일 필요는 없고 Router layer의 일부 로직은 LLM이 필요 없다(글 2절). 필터링과 구독 후속 이벤트 전달이 그런 코드다(글 3.1·3.2절).

| 층 (글) | 용어 | 포함하는 것 |
| --- | --- | --- |
| Router layer | **Gateway** | 메신저 Source·Channel 어댓터, 2단 필터, Subscription fan-out, Thread·Ticket 장부, 내구성 큐와 outbox, Health board, 그리고 그 위의 LLM 세션인 **Main Session** |
| Worker layer | Executor Sessions | Ticket별 격리 세션과 Subagent |
| Watchdog | Watchdog | L1은 Gateway 내부 task, L0와 L2는 Gateway 밖 |
| Super-agent (전체) | **Pivot** | 위 전부와 상태·실행 환경 |

논리 층이지 프로세스 경계가 아니다. 같은 Pi Durable Harness가 Executor Session도 호스팅할 수 있다([durable-structure.md](durable-structure.md) 열린 결정 3).

| 새 용어 | 코드·프롬프트 별칭 | 뜻 | 이전 우리 용어 |
| --- | --- | --- | --- |
| **Main Session** | `orchestrator` | 사람과의 모든 접점, 후보 결정과 라우팅, 보고 전달을 맡는 장수 세션. 기술 판단과 구현을 하지 않는다. | Lead, lead agent, CoS의 대화 (옛 "Gateway = lead"에서 LLM 세션 부분) |
| **Executor Session** | `worker` | Ticket 하나를 실행하는 격리된 세션 | lane supervisor, lane agent |
| **Ticket** | — | 권한(Mandate)을 받은 일의 단위. 상태는 실행기와 별개로 자기가 가진다. | lane (일의 단위로서) |
| **Assignment** | — | Ticket과 Executor 한 번의 결합. 시도, 재시도, 교체마다 새로 생기고 Ticket과 독립적으로 끝난다. | lane의 실행 한 번(시도) |
| **Executor** | — | Assignment를 실행하는 포트(세션 + 작업 디렉터리) | lane 실행 계층 |
| **Subagent** | worker subagent | Executor Session이 쓰는 하위 에이전트. 자기 Executor Session에만 보고한다. | subagent (그대로) |

**Gateway는 Router layer의 구현이다.** 메신저 입력을 받고 일을 라우팅하고 다시 사용자에게 답하며 상태를 감시하는 쪽(사용자가 2026-10-11에 "Gateway가 monitoring을 소유"라고 한 역할)이 글의 Router layer에 해당한다. 그 안의 LLM 세션이 **Main Session**이고, 이전 문서의 "Gateway = lead"에서 "lead"는 Main Session을 뜯한다. Main Session은 Gateway의 **일부**이고, 둘은 같지 않다.

**lane은 더 이상 쓰지 않는다.** 옛 문서의 lane은 문맥에 따라 일은 Ticket, 시도는 Assignment, 세션은 Executor Session으로 읽는다. 재시도 때 Ticket은 그대로이고 Assignment만 교체된다.

## 2. 이벤트와 흐름

| 새 용어 | 뜻 | 이전 우리 용어 |
| --- | --- | --- |
| **Source** | 이벤트 스트림의 읽기 쪽. kind(재사용 구현)와 instance(설정 하나). 읽기 위치(커서)와 자기 봇 신원을 가진다. | agent-messenger 입력 어댑터 |
| **Trigger** | Source가 만든 불변 이벤트 하나 | 입력, 메시지, 이벤트 |
| **Thread** | 시간순 Trigger 묶음. 한 번에 Eval 하나가 도는 단위이자 라우팅 키. | 스레드(라우팅 키) |
| **Subscription** | Ticket과 Thread의 다대다 관계. Thread가 가진다. | 구독 테이블 |
| **Fan-out** | 구독된 Thread의 후속 Trigger를 라우터 turn 없이 Ticket에 컨텍스트로 전달하는 것 | pass-through (글의 표현), 후속 직결 |
| **Channel** | Thread의 쓰기 쪽(확인, 답, 결과, 알림) | outbox, Lead reply tool |
| **Attention** | Ticket에 걸린, 사람의 답을 기다리는 질문 | 비동기 질문, 답변 대기 |

## 3. 상태와 보고

Executor가 Main Session에 올리는 **Report**의 상태는 `progress`, `waiting`, `ready`, `blocked`, `failed`, `dropped`다.

| 이전 우리 표현 | 새 용어 | 주의 |
| --- | --- | --- |
| 진행 | `progress` | |
| 질문, 답변 대기 | **Attention** (Ticket 단계 `person/answer`) | Report `waiting`이 아니다. `waiting`은 "질문 없이 turn을 끝내고 다음 Trigger를 기다리는 상태"다. |
| 막힘, blocked | `blocked` | 사람이 행동해야 진행된다. 답변 대기와 같지 않다(기존 합의 유지). |
| 완료 주장 | `ready` | 실행기의 **주장**이다. |
| 완료 | Ticket 결과 `completed` | 워커의 `ready` 보고가 Ticket을 끝낸다(superagent 방식). Pivot은 판정하지 않는다. 완료 확인은 worker의 몫이다(사용자 결정, 2026-11-02). |
| 실패 | `failed` | |
| 사람의 취소 | Ticket 결과 `stopped` | |
| 사람이 할 일 없이 닫힘 | `dropped` | 취소가 아니다. 사람의 이후 메시지로 되살아난다. |

Ticket 결과(`ended.outcome`)는 `completed`, `merged`, `closed`, `dropped`, `stopped`다. 사용자에게 보이는 단계 표(`person/*`, `working`, `idle`)는 프로토타입의 `ticketStage` 방식(첫 일치 행, 상호 배타)을 모델로 삼는다.

## 4. 예약어 (이름만 확정, 메커니즘 미채택)

1st에서는 쓰지 않는다. 채택할 때 **이 뜻 그대로** 쓴다.

| 용어 | 프로토타입에서의 뜻 |
| --- | --- |
| **Eval** | Trigger 배치를 Decision으로 바꾸는 **입장 심사**("새 일을 시작해도 되는가"). 결과 검증이 아니다. |
| **Gate** | Eval의 결정적 첫 층: 누가 일을 시작할 수 있고 어느 강도인가 |
| **Assessment** | Eval에서 모델이 하는 판단 |
| **Decision** | Eval의 결과: accept, stop, ignore, unavailable |
| **Mandate** | accept가 주는 권한: 정책 버전, 범위, 강도, 근거. 불변이며 사람의 stop만 철회한다. |
| **Policy** | 일을 시작할 수 있는 조건의 버전 있는 규칙 |
| **Strength** | `explicit` 또는 `inferred` |
| **Scope** | Mandate가 허용하는 일의 범위 |
| **Input** | Ticket에 전달되는 컨텍스트(팬아웃된 Trigger, 정책 변경, 재개, 텍스트) |
| **Disposition** | Trigger가 걸러졌는지, 평가됐는지, 팬아웃됐는지의 기록 |

## 5. 우리 고유 용어 (통일 대상 아님)

| 용어 | 이유 |
| --- | --- |
| **Pivot** | 제품·에이전트 전체의 이름. 글의 Super-agent에 해당(위 층 표). 옛 이름 Ragna(아래 이름 절). |
| ~~**Verification, verifier**~~ (완료 검증) | **폐기(사용자 결정, 2026-11-02).** 완료 확인은 worker의 몫이고 Pivot은 고려하지 않는다. 프로토타입과 같다. 옛 문서의 Verification은 "worker의 자체 확인"으로 읽는다. |
| **Watchdog** | 이름은 글과 같다. 그 구성 중 "관측면(health surface)"은 프로토타입의 **Health board**(항목마다 쓰는 부품이 하나)로 이름을 맞춘다. 감시 정책과 조치 권한은 그대로. |
| **CoS, 전문 봇, 운영 봇** | 다중 봇 구상의 용어. 프로토타입에 대응 없음. |
| **reporter, anchor, outbox task** | Pi Durable 구현 용어. |
| **Pi Durable, Pi Chord, telemetry** | 패키지 이름. |

## 6. 옛 문서를 읽는 법

| 옛 문서의 말 | 이제 이렇게 읽는다 |
| --- | --- |
| Lead가 위임하고 검증한다 | Main Session이 Ticket을 만들고 Executor를 붙인다. 완료 확인은 Executor가 스스로 하고 `ready`를 보고한다. Main Session은 판정 없이 결과를 전달한다 |
| lane supervisor가 맡은 일 전체를 책임진다 | Executor Session이 Ticket 하나를 책임진다 |
| lane을 취소/재시도한다 | Ticket을 stop하거나, 새 Assignment로 재시도한다 |
| lane이 막혔다 | Ticket의 최신 Report가 `blocked` |
| 구독 테이블, pass-through | Subscription fan-out |
| 관측면 | Health board |
| Gateway가 lead agent | Gateway는 Router layer의 구현이고, 그 안의 LLM 세션이 Main Session. 옛 문장의 "lead"는 Main Session |

## 7. 충돌과 주의

1. **Eval은 완료 확인이 아니다.** Eval은 일을 **시작**하기 전의 입장 심사다. 완료 확인은 `ready` 전에 worker가 스스로 한다. 문서와 코드에서 둘을 섞지 않는다.
2. **Pivot은 완료를 판정하지 않는다**(사용자 결정, 2026-11-02, 앞선 "별도 구성요소 Verification" 결정을 대체). 프로토타입과 같이 완료 확인은 worker의 몫이고, Main Session은 `ready` 보고를 전달한다.
3. **Ticket과 Assignment를 분리하는 이유**는 재시도, 교체, 재개를 단순하게 하기 위해서다. 상태를 어느 쪽이 가지는지(Ticket이 자기 상태를 가지고 Assignment는 실행기 쪽 상태)를 구현에서 지킨다.
4. **예약어를 도입할 때**는 해당 메커니즘의 규칙도 함께 채택해야 한다. 예를 들어 Mandate는 불변이고 되살림 때 재검증된다는 규칙 없이 이름만 쓰지 않는다.
