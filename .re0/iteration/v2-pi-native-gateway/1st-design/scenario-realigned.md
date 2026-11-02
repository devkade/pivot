# 1st 시나리오 재정렬 (Dori 사용 증거 반영)

상태: **일부 확정, 나머지는 제안(미승인).** 근거는 [Dori 사용 증거](../dori-usage-evidence.md).

## 확정된 결정 (사용자)
1. **위임 시점에 완료 신호를 정한다 (1st).**
2. **Conversation 단위는 Lead 하나다 (Dori 방식).** 이유: 주제 간 연결과 전체 맥락 파악이 필요한 chief-of-staff 구조에서 더 낫다.
3. **`/cancel` command는 Lead에 대한 취소다** (사용자 정정). Lead의 현재 run을 멈춘다(Esc와 같음). **Lane 취소는 Lead가 통제한다**: 사용자가 대화로 말하면 Lead가 판단해 Lane을 취소하는 도구를 부른다. (아래 "취소 command")
4. **동시 작업을 허용한다.** 작업은 jobId로 구분되고 서로 독립이다. 동시 작업 수 상한의 기본값은 정책값으로 두며 미정이다. (S8)
5. **구조는 B(Durable 최대 활용)로 간다.** 단 [비교 메모](../1st-design/compare-A-vs-durable-max.md)의 실험 3개가 B의 전제를 깨면 A로 돌아간다. B는 원래 한 번에 하나의 작업을 가정했으므로 `hand_off`의 "한 작업" 검사를 빼고 `job_status`가 목록을 돌려주도록 바뀐다.
6. **완료 주장은 항상 검증한다.** 신호 확인을 통과해야 `done`이다. (미통과 시 보완 횟수 한도 같은 정책은 미결)
11. **Lead 대기열 입력은 기본 steer.** 실험 5: 도구 실행 중이면 진행 중 run에 합류해 한 답으로 이어지고, 도구 없이 답을 쓰는 중이면 그 답 뒤에 따로 답한다.
8. **진척 합치기 간격 = 넛지 간격(15분, Dori 설정값).** 작업마다 Lead에 쓰는 진척 줄은 15분당 최대 한 줄.
9. **검증 실패 후 보완 요청은 Lead가 판단한다.** 결정적 검사기가 신호별 결과(무엇이 왜 실패했는지, 읽은 값)를 Lead에 제공하고, Lead 모델이 보완 지시를 쓸지 사용자에게 물을지 정한다. 자동 반복은 하지 않는다.
10. **동시 작업 수 상한은 구현만 하고 기본은 무제한.**
7. **보고는 두 방식을 함께 쓴다.** 밀어 넣기(push): Lead가 fan-out했거나 진행하는 하위 lane이 행동이 필요한 사건을 Lead에게 보고한다. 끌어오기(pull): Lead가 전체 구조를 확인할 때 상태를 읽는다(`job_status` 또는 registry 읽기). 아래 "보고 구조".

나머지(동시 작업 수 기본값, 명령 신호 허용 범위, 보고를 Lead가 아는 방식, 첫 표면)는 제안이며 미결이다. [re0 memo](../re0-memo.md)의 기존 1st 합의(초안 작성 대표 요청)는 이 문서에서 수정하지 않았다. 승인되면 memo를 고친다.

## 확정: 위임 시 완료 신호 (1st)

- 위임(handoff)에 목표·제약·산출물과 함께 **완료 신호 목록**이 들어간다. 신호가 불명확하면 Lead는 위임 전에 사용자와 먼저 구체화한다(사용자가 완성된 기준을 쓸 필요는 없음).
- Lane의 "완료"는 **완료 주장**이다. 주장이 오면 Lead 쪽이 신호를 실제로 읽어 확인하고 모두 통과해야 `done`이다.
- 증거 기준(Dori): 신호는 파일 존재 156건, 명령 stdout 패턴 9건. 이 둘이 사실상 전부다. 1st 신호 종류도 **파일 조건**(존재, 비어 있지 않음, 패턴 포함 줄 수)과 **명령 결과 패턴**으로 시작하고 나머지는 플러그인으로 더한다.
- 설계상 쟁점: 신호를 **누가 실행하는가**. Lead 모델은 작업 도구가 없으므로(원칙) 확인은 모델이 아니라 **Gateway 코드(결정적 검사기)**가 한다. 명령 신호는 외부 프로세스를 실행하므로 1st의 "외부 행동으로 확대하지 않음"과 충돌할 수 있다. 1st는 파일 신호만 core에 두고 명령 신호는 허용 목록이 있는 플러그인으로 두는 안을 제안한다. 미결.

## 시나리오 (증거 기반 제안)

각 장면은 사용자에게 보이는 행동만 쓴다. 내부 구조는 설계 스케치가 따로 다룬다.

**S1. 맡기기 (조사 전형)**
"논문 세 편 읽고 정리해줘" → Lead가 목표·제약(읽기 전용 등)·산출물 경로·완료 신호를 정리해 되묻거나 확인하고 위임한다. 한 줄짜리 메시지에서 시작해도 된다(증거: 메시지 길이 중앙값 27자).

**S2. 맡긴 동안 다른 대화와 상태 확인**
잡담은 즉시 응답. "어디까지 했어?"는 사실에 근거해 답한다(진행·질문 대기·막힘·확인 불가 구분, 근거 없는 완료율 금지). 증거: 상태 확인이 메시지의 약 15%.

**S3. Lane의 보고와 질문**
milestone / blocker / question / done 네 종류. 질문은 즉답을 요구하지 않고, 답 없이 가능한 부분은 계속, 불가능하면 blocked. (증거: Dori 보고 태그와 일치.)

**S4. 방향 수정 (자주 일어남)**
"아니 A 말고 B로" → 해당 작업에 반영, 변경된 목표와 완료 신호를 Lane에 함께 전달. 이미 만든 산출물은 남을 수 있다. 증거: 방향 수정 의도 약 10%, 취소의 30배 이상.

**S5. 완료 주장 → 신호 확인**
- 통과: 먼저 짧게 "끝났어요", 그 다음 결과 전달.
- 미통과: Lead가 부족한 점을 Lane에 돌려 보완시키고 사용자에게는 "검증 중"임을 숨기지 않는다. (증거: not-done 4건, 반박 3건, 완료 주장 139건 중 63건만 verified-done, 나머지는 Lead가 직접 닫음 → 확인 절차가 항상 형식적이진 않다는 뜻이며 생략 정책은 미정.)

**S6. 취소 (드묾)**
두 가지다. ① `/cancel`: Lead가 지금 하던 생각·답을 멈춘다(작업은 그대로). ② 작업 취소: 사용자가 말하면 Lead가 판단해 해당 작업을 멈춘다(`cancel_job`). 작업은 더 실행되지 않고 기존 산출물은 남을 수 있다. 증거: 취소·중단 의도 3건.

**S7. 재시작**
미완료 작업과 질문 대기는 유지, 취소된 작업은 부활하지 않음, 복구를 알림. 증거: Lead 교체와 재시작이 실제로 발생하고 runbook이 있다.

**S8. 동시 작업과 fan-out (미결)**
같은 요청이 lane 여러 개로 갈라지고 동시에 최대 11개가 돈다. memo의 1st는 한 번에 하나다. 제안: 구조는 jobId 키로 이미 여러 개를 허용하므로 1st에서 **동시 작업 수 상한을 정책값으로 두고**(기본값은 사용자가 정함), lane끼리 독립(한 lane의 질문이 다른 lane을 멈추지 않음)은 전제로 유지한다. 사용자 결정 필요.

## Conversation의 단위 (질문: 무엇이 conversation 하나인가)

### Durable에서 conversation이란
- 한 conversation = 대화 기록(entry 목록) + 상태 문서(에이전트 설정, 실행 중 상태, 대기열 inbox, 사용량) + 소유자. 모델은 마지막 reset 이후 entry만 본다.
- **한 번에 run 하나.** 실행 중에 오는 입력은 inbox에 쌓이고, steer는 진행 중 작업에 끼어들고 follow-up은 답변이 끝난 뒤 다음 run을 시작한다. 따라서 conversation 하나는 그 시간 동안 한 가지 생각만 한다.
- 각 conversation은 자기만의 모델·확장·작업 디렉터리·프롬프트 캐시 세션을 가진다. 만드는 법: root(프로세스마다 하나), 소유자 없는 conversation, fork(부모 entry까지 이어받고 독립), task가 소유한 conversation(subagent, lane).
- conversation에는 **사용자 정의 메타데이터 칸이 없다**(`ConversationRecord`는 id, parent, owner만). 바깥 식별자(예: Discord 스레드 ID)와의 연결은 우리가 따로 기록해야 한다.

### Dori가 실제로 한 것
Lead 세션 하나(OMO)가 모든 스레드의 메시지를 배치로 받는다. 스레드 ID는 라우팅과 답장 대상일 뿐 Lead의 대화 맥락은 하나다. lane마다 스레드가 붙고 결과는 원본 스레드로 간다. Lead 교체 시 맥락을 넘기는 runbook이 있다.

### 선택지
| 안 | 모양 | 장점 | 비용 |
| --- | --- | --- | --- |
| 1. Lead 하나 (Dori 방식) | conversation 하나가 모든 주제를 처리 | 단순, 주제 간 연결이 자연스러움 | 한 번에 한 생각: lane 보고 여러 개와 사용자 메시지가 같은 inbox 줄을 섬. 맥락이 계속 커져 reset·compaction·교체 필요 |
| 2. 주제 스레드마다 conversation | 스레드 ID → conversation 매핑(소유자 없는 conversation), 그 conversation 안에서 lane 위임 | 주제별로 병렬 응답, 맥락 격리, lane은 자기 주제의 Lead에게 보고, 증거(19개 장기 스레드, 한 스레드에 lane 42개)와 모양이 맞음 | 스레드 ID ↔ conversation 매핑을 저장해야 함(Durable에 메타데이터 칸이 없음 → 작은 문서 하나, 정당한 자체 상태), 주제 간 질문("지금 전부 어떻게 돼?")에 답할 곳이 없음 |
| 3. 둘 다 | 주 conversation 하나 + 주제 conversation(fork로 성격·기억 상속) | 위 둘의 장점 | 개념이 늘어남. 1st에는 과함 |

**결정: 안 1 (Lead 하나).** 이전 제안은 안 2였으나 사용자가 chief-of-staff의 전체 맥락과 주제 간 연결을 이유로 안 1을 택했다. 이 이유는 타당하다: 안 2의 약점("주제를 가로지르는 질문에 답할 곳이 없다")이 CoS의 핵심 역할과 정면으로 부딪힌다. 스레드 ID ↔ conversation 매핑 문서도 필요 없어진다. 대신 아래 결과를 설계해야 한다.

### Lead 하나의 결과 (설계해야 할 것)
1. **직렬화.** Lead는 한 번에 run 하나다. 사용자 메시지, lane 보고, 알림이 같은 inbox 줄을 선다. 그래서 응답성이 걸린다(Dori의 첫 lane "Make Dori answer owner messages quickly"). 대응: ① 취소 같은 제어는 Lead를 거치지 않는 command, ② 상태 질문은 결정적 `/jobs` command(플러그인 후보)로 Lead가 바빠도 즉시 응답, ③ 보고는 모델을 깨우지 않는 write entry로 쓰고 필요할 때만 Lead가 읽음.
2. **보고가 Lead 맥락에 들어가야 CoS가 전체를 안다.** 모델을 깨우지 않는 write(`kind`/`data`만)는 모델에게 보이지 않는다. Lead가 모든 작업을 알려면 (a) 보고를 모델이 보는 entry로 쓰고(다음 경계에서 배치됨, 순서·tool 호출 중 삽입 위험은 미검증), 또는 (b) `job_status` tool로 읽게 한다(상태 section은 문서만 읽고 entry나 task를 못 읽는 제약). 선택은 설계 스케치 단계에서 정한다.
3. **맥락 증가.** 하나의 transcript가 계속 커진다. Durable의 compaction(맥락 초과 시 자동 요약)과 reset(인수 노트로 새 맥락)이 Dori의 "Lead 교체 runbook"에 해당한다. 정책(언제 compaction하고 언제 reset하는가)은 미정.
4. **답장 대상 스레드.** 스레드 ID는 라우팅 키일 뿐이다. 작업은 origin `{surface, thread}`를 갖고, 보고와 결과는 그 스레드로 간다. Lead의 일반 응답은 그 응답이 답하는 입력의 스레드로 간다. `Outbound`에 대상(`to`)이 필요하다.
5. **작업 키.** Dori의 lane에는 사람이 읽는 키(예: `adl-merge-1029`)가 있다. command가 쓰므로 작업에 짧은 사람용 키를 붙이고, 모호하면 command가 활성 작업 목록을 돌려준다.

## 취소 command (확정 방향, 정정됨)

처음 기록한 "`/cancel <작업 키>`로 Lane을 직접 취소"는 사용자 정정으로 바뀌었다.

| | 누가 | 무엇을 | 방법 |
| --- | --- | --- | --- |
| `/cancel` | 사용자 command, 모델 안 거침 | **Lead의 현재 run** | `root.abort()` |
| Lane 취소 | Lead 모델이 판단 | 특정 job과 그 Lane·Subagent | Lead 도구 `cancel_job` → `abortTask(job)` + Lane 묘비 |

- **실험 4로 확인 (faux, MemoryStorage):** Lead에 `root.abort()`를 하면 Lead의 진행 중 run은 `unanswered(aborted)`, **Lead inbox에 줄 서 있던 사용자 입력도 함께 철회**(`unanswered(aborted)`)되고, background job은 그대로 살아 있다(`sleeping`, abort mark 없음). 즉 Lead 취소가 Lane을 건드리지 않는 구조가 Durable의 background 경계로 그대로 성립한다.
- `/cancel`의 결과 기록: Lead transcript에 write entry(모델을 깨우지 않음)로 "사용자가 Lead를 멈춤"을 남긴다. 철회된 사용자 입력이 있었다면 그 사실도 남기고 사용자에게 템플릿으로 알린다(철회된 메시지는 다시 보내야 함).
- Lane 취소는 대화체("벤치 작업 그만해")로 요청하고 Lead가 `cancel_job`을 부른다. Lead가 바쁘면 그 요청은 Lead 줄에 선다. 급하면 사용자가 `/cancel`로 Lead를 먼저 멈추고 다시 말한다.
- 다시 생기는 위험: Lead가 `cancel_job`을 안 부르면 Lane이 안 멈춘다(모델 의존). 완화: Lead 규칙("취소 요청이면 반드시 도구 호출, 모호하면 되묻기"), `job_status`에 취소 여부 표시.
- 실험 2의 규칙(job 종료 시 Lane 묘비)은 `cancel_job`에 그대로 적용된다.
- core command는 `/cancel` 하나. 나머지 command(`/jobs` 등)는 플러그인.

## 설계 스케치에 생기는 변화 (승인되면 `sketch.ts`와 그림 갱신)

- `Brief`에 `done: DoneSignal[]` 추가. `DoneSignal = { kind:"file", path, check } | { kind:"command", argv, stdout } | 플러그인 종류`.
- Up 메시지 `result`는 **`claim`**으로 의미가 바뀐다. 폴드 단계에 `claimed → verifying → done | not_done`이 생긴다(memo 2nd의 검증 흐름 일부를 1st로 가져옴).
- Lead 쪽에 결정적 `SignalChecker`(Gateway 코드)가 생긴다. 모델이 판정하지 않는다. 검사 결과가 receipt처럼 기록된다.
- `hand_off` 도구 인자: `{ title, goal, constraints, output, done[] }`. 불완전하면 위임 전에 되묻기.
- `revise_work`는 목표와 완료 신호를 함께 갱신해 Lane에 전달.
- Lead의 도구: `hand_off`, `revise_work`, `answer_question`, `cancel_job`, `job_status`. `/cancel` command는 Lead 자신의 run만 멈춘다.
- `Surface`는 `command` 분해를 core가 하므로 계약이 늘지 않는다. `Outbound`에 `to`(스레드)를, 작업에 `origin`과 사람용 `key`를 추가.
- 보고 종류: milestone / blocker / question / done-claim (현재 progress / stalled / ask / result와 대응).
- 침묵 기준 기본값 후보: 넛지 15분, 보고 20분(Dori 설정과 완료 시간 분포).
- 2nd로 남는 것: 반복 실패 정책, 검증기준의 사용자와의 협상 방식, 자동 보완 횟수 한도.

## 열린 결정

0. (결정됨) 완료 신호 1st, Lead 하나, `/cancel`은 Lead 취소, Lane 취소는 Lead의 `cancel_job`.

1. 신호 확인을 누가 실행하나(결정적 Gateway 코드 제안)와 명령 신호의 허용 범위.
2. 동시 작업 수(S8). 기본 상한.
3. (결정됨) conversation 단위 = Lead 하나. 남은 질문: 보고를 모델이 보는 entry로 쓸지 `job_status`로 읽게 할지, compaction/reset 정책.
4. (결정됨) 완료 주장은 항상 검증. 남은 질문: 미통과 시 누가 보완 요청을 보내는가(결정적 반복 vs Lead 모델)와 횟수 한도.
5. 1st의 입출력 표면: Discord 스레드가 증거상 실사용이므로 첫 표면 후보.

## 보고 구조 (push + pull)

상태: 방향은 사용자가 확정, 세부는 제안.

```text
Subagent ──(tool 결과, foreground)──▶ Lane ──(job task가 Lead에 옮김)──▶ Lead
                                                         ▲
                                 Lead ──job_status()──────┘  (전체 구조를 읽음)
```

- **push는 한 단계씩 올라간다.** Subagent는 자기 Lane에게만 보고한다(tool 결과). Lane의 보고는 job task가 Lead transcript로 옮긴다. Subagent가 Lead에게 직접 말하지 않는다(재귀 위임과 Lead 접촉을 구조로 막음).
- **push 대상은 "진척과 상태에 관한 모든 의미 있는 사건"이다 (수정: 사용자 지시).** 중간 진척(milestone), 진행 확인 결과, 질문, blocked, 완료 주장, 검증 결과, 실패 모두 Lead가 사용자에게 제공할 수 있어야 한다. 처음 제안은 일반 milestone을 Lead에 push하지 않는 것이었으나 사용자가 "진척을 제공할 수 있어야 한다"고 정정했다.
  - 맥락 비용은 **합치기(coalesce)**로 관리한다: 작업마다 Lead에 쓰는 진척 줄은 최소 간격(정책값)당 최대 한 줄이고 최신 milestone만 담는다. 나머지 상세는 Lane transcript에 남고 pull로 읽는다. 각 줄에 시각을 넣고 현재 상태는 `job_status`로 확인하라는 규칙을 둔다(낡은 줄로 단정하지 않게).
  - push하지 않는 것은 **진척과 무관한 기계적 사건**뿐이다: 수신 상태 변화, 전달 성공·실패, 운영·텔레메트리 이벤트, 중복 제거, Subagent 내부 호출.
- **`job_status`는 상태 라벨만이 아니라 진척 내용을 돌려준다:** phase, 최근 진척 N개(시각 포함), 지금 하는 일(Lane의 마지막 활동), 활성 Subagent와 각자의 마지막 활동, 열린 질문, 경과 시간, 완료 신호 검증 상태, 마지막 활동 후 경과. 근거 없는 완료율은 두지 않는다.
- **pull은 `job_status`가 registry 역할을 한다.** 호출 시점의 Durable 기록(job task 입력의 키·제목·origin·완료 신호, task 상태, abort mark, Lane의 열린 질문, 소유 트리의 subagent)에서 계산한다. 별도 registry 문서를 만들지 않는다.
- **registry 문서를 따로 두는 안은 보류.** 시스템 프롬프트 section과 hook은 문서만 읽을 수 있고 task나 entry는 못 읽는다(타입으로 확인). 항상 보이는 상태 section을 원하면 파생 문서가 필요하다. Lead가 `job_status` 호출을 자주 빼먹는다고 확인될 때만 추가한다.
- **fan-out:** 같은 요청에서 나온 작업들에 선택적 `group` 라벨을 붙여 Lead가 "4개 중 3개 완료"로 요약할 수 있게 한다(Dori의 "lane 1/2/3/4" 패턴).
- **참고(증거):** Dori는 lane 기록 파일(key, title, thread, brief, done, status, history)을 registry로 쓰고 Lead가 CLI로 조회한다.
