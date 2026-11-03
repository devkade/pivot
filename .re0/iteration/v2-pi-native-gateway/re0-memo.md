> **Current design lives in [`docs/`](../../../docs/) and [`GLOSSARY.md`](../../../GLOSSARY.md)** (architecture overview, ADRs, roadmap), written in English. This memo is the decision log with the user's original words and dates; superseded decisions stay here with strikethrough.

# Pi 패키지 중심 Minimal Gateway: re0 memo

상태: **도메인 스토리텔링 인터뷰**로 1st 마일스톤의 사용 경험과 2nd의 lead–lane 핵심 역할·협업 흐름을 합의했다. 이후 [Dori 사용 증거](dori-usage-evidence.md)와 설계 비교·faux 실험을 거쳐 [1st 합의 수정안](memo-amendment-1st.md)을 승인해 1st를 다시 정했다(Lead–Lane 구조, 동시 작업, 위임 시 완료 신호와 검증을 1st로 당김). 구현·런타임 검증·최종 아키텍처 승인 기록이 아니다.

인터뷰 방식: 실제 대화를 참고해 사용자와 동료가 누구에게 무엇을 말하고, 어떤 행동·보고·결정을 이어가는지 구체적인 장면으로 제안하고 사용자 확인을 받았다. 기능 목록이나 API부터 정하는 인터뷰가 아니라, 정상 흐름과 질문·차단·취소·재시작 장면을 함께 따라가는 도메인 스토리텔링이었다. 아래의 합의는 사용자에게 보이는 행동에 관한 것이며 구현 구조를 확정한 것은 아니다.

## 현재 목표와 확정 요구

사용자가 요청한 것은 기존 Gateway 설계를 그대로 복원하는 일이 아니라, Pi 패키지를 적극 활용하는 minimal gateway system을 인터뷰로 다듬는 일이다. 이 문서는 이번 대화에서 확정한 방향의 기준이며, [v1 설계](../v1-gateway-harness/gateway-design.md)와 [회고](../v1-gateway-harness/re0-memo.md)는 도메인 요구·실패 사례·과거 실험 근거로 읽는다. v1의 구현 경계와 운영 선택을 이번 설계의 확정 사항으로 자동 승계하지 않는다.

- **Pi 패키지 중심:** `chord`, `durable`, `telemetry`는 반드시 활용한다. 이 셋은 허용 목록의 전부가 아니다. 다른 Pi 패키지도 필요한 책임에 맞춰 적극 활용한다.
- **Pi 철학을 따른다:** 설계 판단의 기준은 언제나 Pi의 철학이다. 작은 core를 두고, 기능은 플러그인(extension)으로 확장하며, 실제로 필요해진 책임만 추가한다. 다른 시스템의 구조를 참고하더라도 구현 형태는 이 원칙으로 다시 걸러낸다.
- **초기부터 플러그인 구조:** 플러그인은 후속 기능이 아니라 최소 Gateway 아키텍처의 필수 조건이다. 새 기능은 core를 키우기보다 플러그인으로 더하는 것을 기본으로 한다.
- **Minimal:** 작업 해석은 작은 core와 플러그인 구성, Pi 기능 재사용으로 자체 구현을 줄이는 것이다. 참고 시스템이 가진 기능이라는 이유만으로 core에 넣지 않는다. 구체적인 core/plugin 경계는 아직 정하지 않았으며 추가 검토 후 확정한다.
- **Pi 코드 품질 차용:** Pi의 코드 구조·컨벤션을 조사하고 따를 기준을 정한다. 단순 포맷 통일만을 뜻하지 않으며, 아직 기준 조사나 준수 검증을 마친 것은 아니다.
- **인터뷰 우선:** 먼저 맥락과 요구를 맞추고 설계를 다듬는다. 이번 기록은 코드 작성·서비스 설치·외부 메시지 전송 승인이 아니다.
- **후속 로드맵:** 프로필 분리와 구체적인 복수 에이전트 실행·운용 방식은 미정이다. 2nd의 독립 lane 위임 합의가 특정 프로세스 배치나 범용 프레임워크 채택을 뜻하지 않는다.

## 확정된 사용 이야기와 마일스톤

### 결정: 완료 확인과 Ticket 종료 (사용자, 2026-11-02)

사용자: "a. worker 몫으로. pivot 은 이를 고려하지 않는다. … dsh superagent 의 방식을 따르자 일단." 이 결정은 아래 "결정: 검증은 Router의 몫이 아니다"의 별도 구성요소 Verification, 1st "완료 검증"의 결정적 검사기, 1st "보완", 1.3의 Verification 연결, 2nd의 "Verification 확장", 열린 결정 (4)(5)를 **대체**한다. 옛 문장은 기록으로 남기고 이 결정으로 읽는다. 근거는 [superagent 코드 분석](../../research/agent-systems/deepseek-super-agent/code-analysis.md) 3·5.1·9.2·16절이다.

- **Pivot은 완료를 판정하지 않는다.** Router(Gateway, Main Session)에도, 별도 구성요소에도 판정이 없다. core에서 `verified` 명령, `verify` task, Verifier 포트가 빠진다.
- **완료 확인은 worker의 몫이다.** Executor가 스스로 검토한 뒤에 `ready`를 보고한다. 미완성 초안은 `blocked`(남은 일을 적는다), 사람이 할 일이 없는 끝은 `dropped`다(superagent `prompts/work.md`의 규칙). 확인 방법(완료 신호 대조, 검토 subagent, `onYield` 훅 등)은 Executor plugin과 worker 프롬프트가 정하고 Pivot은 모른다.
- **Ticket 종료(superagent 방식):** 워커의 `ready` 보고는 Ticket을 `completed`로, `dropped` 보고는 `dropped`로 끝낸다. 사람의 stop은 `stopped`다. `failed`·`blocked`는 Ticket을 끝내지 않고 사람을 기다리는 단계(`person/failed`, `person/blocked`)로 두며 retry 대상이다. superagent의 "따르는 PR이 열려 있으면 리뷰 대기(`person/review`), 모두 닫히면 `merged`·`closed`"는 GitHub Source가 생길 때의 규칙이라 1st에는 해당하지 않는다.
- **끝난 Ticket(superagent 방식):** 구독을 유지한다. 그 Thread에 사람의 메시지가 오면 새 Assignment로 되살린다. 사람이 stop한 Ticket은 되살리지 않는다. superagent의 Mandate 재검증은 Mandate가 예약어이므로 1st에서는 하지 않는다.
- **결과 전달:** Main Session은 `ready` 보고를 판정 없이 Ticket의 원래 대화에서 사용자에게 전달한다. 근거(`evidence`)가 있으면 함께 보인다.
- **사라지는 쟁점:** 검증 기준의 위치(4)와 미통과 후속 처리(5)는 Pivot의 쟁점이 아니다. 완료 신호는 위임 내용의 일부로 Executor에 전달될 뿐 Pivot이 읽지 않는다.

### 결정: 1st 구조의 열린 항목 (사용자, 2026-11-02)

사용자 답(음성 입력 정리): 후속 메시지는 "엑스큐터가 메인 세션에게 보고를 하는 체계가 갖춰지면 엑스큐터에게만 전달하는 방식도 괜찮을 것 같고", 기다림은 "레치가 좋을 거 같고", 끝난 대화는 "끝날 때 추천하는 대로", "상태 위치 확인했다", "스트럭처는 다시 그려도 돼". Ticket id와 제안 승인은 설명을 다시 요청했다(미결).

- **후속 메시지 라우팅: (a) Executor만.** 같은 Thread의 후속 메시지는 core가 Executor에만 전달하고 Main Session을 깨우지 않는다. **조건:** Executor가 Main Session에 보고하는 체계가 있어야 한다. 후속 메시지로 목표·범위·산출물이 바뀌면 Executor가 `report(progress)`에 바뀐 내용을 적고, core가 relay로 Main Session에 알린다. 이 보고 규칙은 Executor plugin의 worker 프롬프트와 `report` 도구 계약에 둔다. 아래 열린 결정 (1)과 "1st는 (b)" 제안을 대체한다.
- **Ticket task의 기다림: latch.** Ticket task는 자식 latch task를 `waiting`으로 기다린다. `report`가 결과를 task 문서에 쓰고 latch를 abort하면 Ticket task가 깨어나 끝난다(exp10에서 확인).
- **끝난 Ticket의 대화 재실행 막기: 입구 하나 + 끝날 때 봉인.** Executor 대화에 입력을 넣는 것은 core의 delivery task뿐이다. Ticket이 끝나면 Executor 대화를 `configure(model: null)`로 봉인하고, 되살릴 때 다시 켠다. 앞선 실험(`1st-design/architect-grounding.md` R2, F5)에 따르면 봉인은 재시작 뒤에도 유지되고 봉인 뒤 입력은 `unanswered(no_model)`로 끝나지만, **이미 도는 run은 멈추지 않는다.** 그래서 run이 끝난 뒤(또는 대화를 abort한 뒤) 봉인한다.
- **상태 위치: 아래 "상태 위치 후보"와 S0 실험 결과의 고친 후보로 확정.** 바뀌지 않는 Ticket 정보는 Ticket task의 input, 결과는 outcome, 열린 동안의 정보는 task 문서, 열린 목록은 `scanTasks`, Trigger·Thread·Receipt·Source 커서는 Pivot 문서. 이전 B안("별도 상태 원장 없음")과 처음 설계 제안의 6종 문서를 대체한다. 결정 (c)는 해소.
- **Ticket task는 Ticket이 열려 있는 동안 산다.** `failed`·`blocked`에서도 끝나지 않는다(열린 목록을 `scanTasks`로 구하므로). retry는 같은 task 안에서 새 Assignment를 붙인다. Ticket이 `completed`·`dropped`·`stopped`로 끝나면 task도 끝나고, 되살리기는 새 Ticket task를 만든다.
- **미결:** Ticket id(첫 task id 또는 별도 결정적 id), 제안 절의 승인(plugin 정의, 3구분, core 두 겹, slice 구성).

### 결정: plugin은 같은 저장소의 별도 package로 시작하고 나중에 뗀다 (사용자, 2026-11-02)

사용자: "그러면 그렇게하고 나중에 떼는 식으로 가자." 사용자는 plugin이 codebase 밖에 있는 것이 좋다고 봤다. 1st는 interface가 가장 많이 바뀌는 시기라 저장소를 바로 나누지 않고, 밖에 있는 것처럼 격리한다. Pi도 기본 구현(`CodingTools`, CLI builtin extension)은 같은 저장소에 두고 제3자 package만 밖에서 로드한다.

```
pivot/
├─ packages/core/        Pivot core (Durable 직접 사용, 진입점 8개)
├─ packages/plugin-sdk/  plugin이 볼 수 있는 유일한 것: interface 타입, definePivotPlugin, 계약 테스트
└─ plugins/              각각 독립 package: messenger(agent-messenger 고정 의존), executor-durable, watchdog
```

- **규칙:** `plugins/*`는 `plugin-sdk`만 import한다(core 직접 import 금지, 의존 검사로 강제). host 패키지(pi-durable, chord, pi-ai, pi-telemetry)는 `peerDependencies`. 가짜 adapter는 core 테스트 안에 둔다.
- **로드 방식:** core는 `~/.pivot/` 설정의 plugin 목록(경로나 npm 이름)으로 plugin을 Chord facet으로 로드한다. 저장소 안의 plugin도 밖의 plugin과 같은 방식으로 붙는다.
- **떼는 시점:** interface가 안정되면 `plugins/*`를 별도 저장소나 npm package로 옮긴다. 로드 방식이 같아서 core는 바뀌지 않는다. 시점은 정하지 않았다.

### 결정: core interface와 상태 디렉터리 (사용자, 2026-11-02)

사용자: "1 로 가도 될 듯. ~/.pivot/ 로 두기."

- **core interface는 진입점 8개다.** `receive(trigger)`, `createTicket(trigger, n, brief)`, `deliver(ticketId, input)`, `reply(threadKey, text)`, `report(ticketId, state, summary, evidence?)`, `stop(ticketId)`, `retry(ticketId)`, `read(...)`(단계, 후보, Thread, Ticket 조회). 모든 인자와 결과는 용어집의 말로 쓰고, 멱등성(같은 trigger의 `createTicket`은 같은 Ticket)과 오류 방식(끝난 Ticket에 `deliver`는 Resume, 멈춘 Ticket은 거절)을 interface의 약속으로 둔다. Design It Twice 비교는 하지 않는다.
- **상태 디렉터리는 `~/.pivot/`다.** 이름은 가칭이다(사용자: "exe 는 ~/.pivot/agent 로 두고 pivot 관련은 ~/.pivot/bot 으로 가칭하자").
  - `~/.pivot/bot/`: Pivot 자체의 상태. `auth.json`(0600), `pivot.sqlite`(Durable), `telemetry.sqlite`, `logs/`, plugin 설정.
  - `~/.pivot/agent/`: Executor의 작업 디렉터리. Ticket마다 그 아래에 작업 공간을 둔다. Executor 셸의 HOME·작업 위치도 여기를 가리킨다.
- **백업은 1st에 두지 않는다**(사용자: "개발단계라 없음으로 해도 될 듯"). Recovery는 같은 파일에서 이어 가는 것이고, 파일 자체를 잃는 경우(디스크 고장, 업데이트 버그, 전원 끊김으로 마지막 commit 손실)는 받아들인다. 운영으로 넘어갈 때 업데이트 직전 사본(`VACUUM INTO`)부터 다시 본다.

### 결정: Store 포트를 없앤다 (사용자 "store 내용도 말한대로 ㄱㄱ", 2026-11-02)

codebase-design 기준(adapter가 하나뿐인 seam은 가설 seam이고, 지워도 복잡함이 다시 나타나지 않으면 통과용 층이다)으로 다시 봤다. 앞서 정한 "Pi Durable을 Store 포트 뒤에 감춘다"와 제안 절의 "포트: Store(Pi Durable `Storage` 위 얇은 층)"를 **대체한다.**

- **Pivot core가 Durable을 직접 쓴다.** 바뀌는 저장 backend(메모리, SQLite)는 Durable의 `Storage` interface가 이미 갈라 준다. 테스트는 `MemoryStorage`, 운영은 SQLite다. 이것은 core 안쪽의 **내부 seam**이고 core interface에 드러나지 않는다.
- **Durable 변경 위험은 core interface가 막는다.** core의 interface는 용어집의 말(ticketId, threadKey, Report 상태)만 쓰고 Durable 용어(task id, latch, requestId, 문서 구조)를 밖으로 내보내지 않는다. Durable API가 바뀌면 고칠 곳은 core 구현 안으로 모인다.
- **처음 감추려던 이유의 정리.** "commit을 직접 열 수 있는지 모른다"는 실험으로 확인되어 사라졌다. "실험 단계 API라 바뀔 수 있다"는 위 규칙으로 다룬다. 결정적 ticketId가 Durable id에 의존하지 않는 것은 그대로 맞다.
- **주입되는 것.** Durable에 시작할 때 넘기는 것(Storage, 시계, 모델, 실행 환경, telemetry)은 Pi의 방식대로 Harness 옵션으로 넘긴다. Pivot이 따로 포트를 감싸지 않는다.
- **진짜 seam(adapter 둘 이상):** Messenger(Discord, Slack, 가짜), Executor(Durable 대화, 가짜, 2nd 외부 하네스), 모델(pi-ai: opencodex, anthropic, faux), telemetry(pi-telemetry), credential(pi-ai `CredentialStore`). Watchdog은 Source seam을 재사용한다.

### 결정: Telemetry, Chord 시점, 개발용 모델 (사용자, 2026-11-02)

사용자: "1. 제안. 2. ㅇㅇ. 3 -> 나 잘거니까 opencodex proxy 사용해서 개발하면 될 듯."

- **Telemetry(제안대로).** Pivot 전체가 `pi-telemetry`의 `TelemetryContext` 하나를 공유하고 `Harness.open({ telemetry })`로 Durable span과 같은 trace에 남긴다. backend는 `chord/telemetry-sqlite`(별도 SQLite 파일, 기본 7일 보존). Pivot span은 `pi-telemetry` 타입 schema로 정의한다: `pivot.receive`, `pivot.route`, `pivot.deliver`, `pivot.ticket`, `pivot.outbox.send`, `pivot.plugin.reload`와 metric(Main turn 길이, 열린 Ticket 수, 메신저 연결, 전송 실패). Disposition(업무 기록), Health board(현재 값), Telemetry(진단 이력)를 구분한다. S1a부터 붙인다.
- **Chord 시점.** plugin 등록 구조는 S1a부터 Chord(host, facet, registry, `durableRegistry`) 위에 짓고, hot reload 확인은 S1b에서 한다.
- **개발할 때 모델은 opencodex 프록시를 쓴다.** `opencodex` provider(`http://127.0.0.1:10100/v1`, OpenAI completions 호환)의 `anthropic2/claude-sonnet-5-5`, 사고 수준 medium. 운영 provider는 나중에 정한다. 사용자는 "지금 개발하라는건 아니고"라고 정정했다. 구현은 아직 시작하지 않는다.
- **확인한 사실:** Discord 봇 "Pivot"의 자격은 유효하다(`agent-discordbot auth status`). Slack 자격은 아직 없다. opencodex 프록시는 이 PC에서 응답한다.
- **미결(제안):** ~~상태 디렉터리~~(아래 "core interface와 상태 디렉터리"로 `~/.pivot/` 결정), 백업은 1st에 두지 않음. 실제 채널로 보내는 시험은 사용자 확인 뒤에 한다.

### 결정: 비밀 값은 Pivot 전용 auth.json과 Executor 셸 환경 필터 (사용자 "그래", 2026-11-02)

위 "결정: 서버와 배포"의 미결 "비밀 값 보관 방법과 Executor 격리 수준"을 닫는다. 근거는 Pi 문서(`providers.md`, `security.md`)와 pi-durable 1.4.0 코드(`dist/tools/bash.js`, `dist/env/node.js`의 `getShellEnv`)다.

- **보관: Pivot 전용 `auth.json`(권한 0600).** 형식은 Pi의 `~/.pi/agent/auth.json`과 같다(`type`, `key`, `env`, OAuth). 모델 키는 pi-ai에 파일 기반 `CredentialStore`로 넣고, Discord·Slack 토큰은 messenger plugin이 같은 파일에서 읽는다. 키를 프로세스 환경 변수에 두지 않는다. Pi의 `auth.json`과 공유하지 않는다(Pi에서 로그아웃해도 Pivot이 멈추지 않게). 나중에 값 자리를 `"!security find-generic-password ..."`로 바꾸면 macOS 키체인으로 옮길 수 있다.
- **Executor 셸 환경 필터.** Durable의 bash 도구는 기본으로 Pivot 프로세스의 환경 변수를 전부 물려준다(`inheritEnv: true`). Executor plugin은 `createBashTool({ prepare })`에서 `inheritEnv = false`로 상속을 끊고 허용한 변수(PATH, HOME, LANG, TMPDIR, 그 Ticket에 필요한 키)만 넘긴다. S1a에 들어간다.
- **받아들이는 위험.** Executor 셸은 Pivot과 같은 OS 계정이라 `auth.json` 파일을 직접 읽을 수 있다. 지금 Pi의 bash 도구와 같은 수준이다. 막으려면 Executor 도구를 별도 OS 계정이나 컨테이너에서 돌려야 하며, 이는 나중 후보다.
- **남은 미결:** 저장소 파일·로그 위치와 백업.

### 결정: Chord는 plugin 등록과 hot reload에 직접 쓴다 (사용자 "1로 하자", 2026-11-02)

확정 요구 "`chord`, `durable`, `telemetry`는 반드시 활용"에서 Chord의 직접 사용처를 정한다. 아래 "Chord 활용: 간접 사용과 직접 사용을 구분한다"의 열린 결정을 닫는다.

- **지금까지의 Chord 사용은 간접이었다.** Durable 호출의 `Context`, SQLite 어댑터(`chord/sqlite`), Durable 문서의 변경 추적과 `taskGraph()`·`viewState()`의 관측 가능한 상태.
- **직접 사용: Pivot plugin을 Chord facet으로 올리고 Chord 레지스트리에 등록한다.** plugin 코드를 프로세스를 끄지 않고 바꿔 끼운다(hot reload). plugin이 담은 Durable 확장도 Chord 레지스트리로 기여한다(`durableRegistry`). 이미 도는 Durable 단계는 옛 코드로 끝나고 다음 단계부터 새 코드를 쓴다.
- **배포가 둘로 나뉜다.** core는 git pull 후 재시작(Recovery가 잇는다). plugin은 Chord hot reload로 재시작 없이 바꾼다. "core는 고정하고 plugin 수정으로 동작", "plugin은 Pi 방식", "24/7" 결정과 맞물린다.
- **비용:** Pivot을 Chord host와 facet 구조로 짠다. plugin 코드는 Chord 계약(`defineFacet`, `defineRegistry`)을 따른다.
- **나중 후보:** Executor 도구를 Chord 자식 host 프로세스로 분리(장애 격리), 상태를 Chord 상태로 패널에 노출.
- **slice 배치(제안, 미결):** plugin 등록 구조는 S1a부터 Chord 위에 짓는다. hot reload 자체의 확인은 S1b(Slack plugin을 재시작 없이 붙이기)가 자연스럽다.

### 결정: 산출물 참조 키 미룸, 기본 모델 (사용자, 2026-11-02)

- **산출물 참조 키는 미룬다.** 사용자: "plugin 관련이라 뭐 상관없을 것 같은데 미루자." messenger plugin과 Executor Report 계약에 붙는 기능이라 core를 바꾸지 않고 나중에 더할 수 있다. 1st에서 다른 스레드의 산출물 언급은 Main Session이 S8의 읽기 도구로 찾는다.
- **Main Session과 Executor의 기본 모델은 둘 다 Claude Sonnet, 사고 수준 medium이다.** 사용자: "기본 모델은 claude-sonnet-medium 으로 하자 둘다." pi-ai 모델로는 `anthropic/claude-sonnet-5-5`(이 PC의 `pi --list-models`에서 가장 새 Sonnet, 1M 맥락)에 `thinkingLevel: "medium"`로 읽었다. 정확한 모델 id와 provider(anthropic 직접 또는 opencodex 프록시)는 확인이 남았다. Pivot은 대화마다 `configure({ model, thinkingLevel })`로 정하므로 나중에 역할별로 바꿀 수 있다.

### 결정: 서버와 배포 (사용자 "mac, git pull, 재시작", 2026-11-02)

- **서버는 상시 켜 둔 Mac이다.** 죽은 Pivot을 다시 띄우는 것(24/7 기본 1)은 launchd가 맡는다. 잠자기·자동 업데이트로 멈추지 않게 하는 설정이 필요하다.
- **배포는 git pull 후 빌드하고 재시작한다.** 재시작마다 Recovery가 돌므로 S2가 업데이트 시나리오를 겸한다. 업데이트 중 온 메시지는 S2의 이력 따라잡기로 처리한다.
- **미결:** ~~비밀 값 보관 방법과, Executor를 비밀 값에서 어느 수준까지 떼어 놓을지~~(아래 "비밀 값" 결정으로 해소)(대화별 실행 환경에서 메신저 토큰 빼기, 별도 사용자로 실행 등). Executor는 셸을 쓰고 Pivot 프로세스와 같은 권한으로 돌기 때문에, 막지 않으면 메신저 토큰과 API 키를 읽을 수 있다. 저장소 파일·로그 위치와 백업도 정하지 않았다.

### 결정: G1·G2 닫음, S9 보류 (사용자, 2026-11-02)

사용자: "3 ㅇㅇ, 2 없음. 1. 일단 쌓아둠."

- **G1(Executor가 후속 메시지에 바로 짧게 답하기)은 닫는다.** 1st는 모든 입력이 Router를 거치므로 Main Session이 답한다.
- **G2(handback)는 1st에 없다.** Router가 잘못 전달했을 때 Executor가 돌려보내는 도구를 두지 않는다. 잘못 전달된 입력은 Executor가 자기 Report로 알리고 사람이 바로잡는다.
- **S9(보존 정책)는 보류 목록에 쌓아 둔다.** 1st slice 순서에서 빼고 대기시킨다. 보존 정책은 core를 고치지 않고 plugin으로 붙는 구조라는 결정과 S0의 저장소 수준 방법 확인은 그대로 둔다.

### 결정: 1st는 모든 입력이 Router를 거친다 (사용자, 2026-11-02)

사용자: "일단 1st 에서는 executor 로 바로 넘기기보다 모든 입력을 router 를 거치도록 하고 router 가 세션 찾아서 연결해주는 구조로 가자." 위 "결정: 1st 구조의 열린 항목"의 **후속 메시지 라우팅 (a)(Executor만)를 대체한다.** Fan-out(Main Session을 거치지 않는 직결)은 1st에서 쓰지 않고 이후 단계의 선택지로 남긴다.

- **흐름:** 모든 Trigger는 Router로 간다. Router가 그 메시지가 어느 Ticket의 일인지 찾아 해당 Executor Session에 전달하거나, 새 Ticket을 만들거나, 직접 답한다. Executor Session은 Router가 넘긴 입력만 받는다.
- **누가 찾는가(사용자 "그러자", 2026-11-02 확정):** Router의 결정적인 부분이 Thread의 Subscription(Start Thread, Attached Thread)에서 후보 Ticket을 찾아 카드에 붙이고, Main Session이 그것을 보고 전달(`deliver`), 새 Ticket, 직접 답 중 하나를 고른다. 구조 신호는 후보를 좁히는 데 쓰고, 마지막 판단은 Main Session이 한다. 후보가 하나뿐이어도 결정적인 부분이 바로 연결하지 않는다.
- **근거와 대가:** 글의 실험(reading-notes 8.1)에서 pass-through를 뺀 Super-agent는 작업 완료 시간이 거의 같았다(p50 12.6분 대 12.4분, p95 15.5분 대 15.7분). 대신 Router 결정이 약 30% 늘고 캐시 읽기 토큰이 약 37% 늘었다(23.2M → 31.8M). 1st는 이 비용을 받고 단순한 경로(입구 하나, 판단 하나)를 택한다. 24/7 요구와 겹치는 부담: Main Session의 turn과 맥락이 더 빨리 자라므로 S8의 compaction과 읽기 도구가 더 중요해진다.
- **바뀌는 것:** S4의 core는 "Fan-out"이 아니라 "Router가 Ticket을 찾아 전달"이다. G1(Executor가 바로 짧게 답하기)은 Main Session이 모든 입력을 보므로 기본 경로에서 필요가 줄어든다. G2(handback)는 Router가 잘못 전달했을 때 Executor가 돌려보내는 장치로 여전히 열려 있다. Executor의 "바뀌면 보고한다" 규칙은 Main Session이 전달할 때 이미 알므로 약해진다. 끝난 Ticket의 Resume도 Router(Main Session)가 판단한다.

### 결정: 1st slice 구성 (사용자 "승인", 2026-11-02)

1st 구현 순서를 아래 수직 slice로 정한다. 마일스톤 경계(1st 항목)는 바꾸지 않고 쌓는 순서만 정한다. 각 slice는 사용자 이야기, core에 더하는 것, plugin에 더하는 것, 확인할 것을 가진다. 그 slice가 요구하지 않은 것은 core에 넣지 않는다. 아래 "제안: core·plugin 경계와 1st 수직 slice"의 S0~S8 표와 위 "1st 내부 구현 순서"(1.0~1.3)를 대체한다.

| slice | 끝나면 보이는 것 | core | plugin | 확인 |
| --- | --- | --- | --- | --- |
| S0 | (실험) 남은 전제 확인 | core interface 모양(아래 "Store 포트 없앰" 결정) | | turn 중 입력 배칭, 저장소 오류 뒤 다시 열기, core 명령을 Durable 확장 도구로 내놓기, agent-messenger 빈 곳을 plugin이 메우기, 보존 정책의 저장소 수준 방법 |
| S1a | Discord 채널에서 맡긴 일 하나가 끝나 결과를 받음 | `receive`(중복 제거, Thread, Disposition), `createTicket`(결정적 ticketId, Ticket task, latch, Start Thread, 확인 메시지), `report(ready)` → 봉인 → Completed, `reply`와 영수증, core 도구 Durable 확장, Main Session turn 막힘 가드 | messenger(Discord: 수신, 답장, Ticket 스레드 열기, 요청 앞 메시지 읽기, Health 항목), Executor(Durable 대화, 완료 자체 확인), 테스트용 가짜 Source·Executor | 가짜 plugin으로 core 테스트 통과, 같은 메시지로 `create_ticket` 두 번 불러도 Ticket 하나 |
| S1b | 같은 일을 Slack 채널에서 맡김 | **없음이 목표** | messenger(Slack) | core 변경 없이 붙음 |
| S2 | 서버에서 Pivot이 죽었다 살아나도 일과 메시지가 이어짐 | 끊긴 Assignment 이어 돌리기, 영수증 대조 | messenger 이력 따라잡기, 프로세스 관리자 설정 | 강제 종료 반복에도 메시지 중복 없음, 봉인 유지 |
| S3 | 두 일을 동시에 맡김 | 거의 없음 | | 한 Ticket의 abort가 다른 Ticket으로 번지지 않음 |
| S4 | 덧붙인 지시 반영, 끝난 일 Resume, 링크로 다른 곳에서 이어 말하기 | Router가 후보 Ticket을 찾아 Main Session이 전달(`deliver`), Resume, Attached Thread | messenger 참조 추출 | Fan-out과 handback은 1st에 없다(아래 결정) |
| S5 | 질문을 남기고 다른 일을 계속함 | Attention, Blocked, Idle, 사람에게 보이는 단계 표 | | 세 상태가 구분되어 보임 |
| S6 | 일을 멈추거나 다시 시킴 | `stop`(task abort + 대화 abort + 봉인), `retry`(새 Assignment) | | Resume한 Ticket도 stop으로 확실히 멈춤 |
| S7 | 조용히 멈춘 일, 끊긴 연결을 먼저 알림 | **없음이 목표** | timer Source, Watchdog | core 변경 없이 붙음 |
| (S9, 보류) | 오래된 기록을 정리해도 Resume될 일은 남음 | 지울 대상·불변식·실행 명령을 한 번 정함 | 보존 정책 | 정책을 바꿔도 core 그대로. 아래 "G1·G2 닫음, S9 보류"로 1st 순서에서 뺌 |
| S8 | "지금 상태 어때?", "아까 그 일"에 답함 | 단계 표 읽기, Main Session 읽기 도구, relay 카드의 ID | Health board 읽기 | 오래 돌아도 맥락이 compaction으로 유지됨 |

- **순서:** S0 → S1a → S1b → S2 → S3 → S4 → S5 → S6 → S7 → S8. S9는 보류(아래 결정). S9(보존 정책)는 S7과 같은 "plugin만으로 붙기" 검사라 S7 바로 뒤에 둔다는 제안을 승인에 포함해 읽었다. S9를 1st 안에 둘지는 사용자 확인이 남았다.
- **원래 순서와의 대응:** 1.0은 S0, 1.1은 S1a·S1b·S2, 1.2는 S3~S6, 1.3은 S7·S8. 1.3의 Verification은 Executor 안으로 들어가 따로 없다.
- **테스트 세 층(사용자 "그렇게 하자", 2026-11-02).** ① 동작 테스트: pi-ai faux provider로 Main Session과 Executor Session의 응답을 대본으로 정하고, core interface 바깥에서 보이는 결과(보낸 메시지, Ticket 단계, Disposition)를 확인한다. 결정적이라 매 변경마다 돈다. adapter는 같은 계약 테스트를 모든 adapter(Discord, Slack, 가짜)에 돌린다. ② 모델 평가: opencodex 실제 모델로 정해 둔 장면 묶음을 돌려 판단의 정확도를 잰다(결과가 매번 다르므로 비율로 본다). ③ 실제 채널 확인: Discord·Slack 시험 채널, 사용자 확인 뒤에만.

| slice | ① 동작 | ② 모델 평가 | ③ 실제 채널 |
| --- | --- | --- | --- |
| S0 | 실험 코드(faux) | | |
| S1a | core + 가짜 adapter, Discord adapter 계약 | | 마무리 때 Discord |
| S1b | Slack adapter 계약, core 무변경 | | Slack(자격 준비 뒤) |
| S2 | SQLite + 강제 종료 반복 | | |
| S3 | 동시 Ticket | | |
| S4 | 후보 찾기, deliver, Resume, Attached Thread | Main Session의 라우팅(deliver·새 Ticket·직접 답) 정확도 | |
| S5 | Attention·Blocked·Idle 단계 | Executor의 질문·blocked 보고 습관 | |
| S6 | stop·retry, Resume한 Ticket의 stop | | |
| S7 | core 무변경으로 Watchdog 붙음 | | |
| S8 | 단계 표 읽기, 읽기 도구 | 상태 질문 답변, 옛 일 찾기 | |

### 결정: Ticket id와 plugin 방식 (사용자, 2026-11-02)

사용자: "별도 결정적 id 사용. 일단 plugin 정의, 붙이는 방법에 대한 부분은 pi 를 따른다. g1 은 좀 생각하고 있는 상황."

- **Ticket id는 별도 결정적 id다.** Durable task id를 쓰지 않는다. Ticket을 시작한 Trigger에서 계산한다: `ticketId = key(source 인스턴스, 시작 Trigger id, 순번)`. 순번은 한 메시지에서 일을 여러 개 맡길 때(예: "A랑 B 해줘") 구분한다. `key`는 superagent처럼 입력의 해시로 만든다(`sha256(JSON)` 앞부분). 같은 메시지로 `create_ticket`이 두 번 불려도 같은 id가 나오므로 중복 Ticket을 막는다. Ticket task의 input은 늘 `ticketId`를 들고, 되살린 task도 같은 `ticketId`와 이전 task id(`prev`)를 든다. 시작 Trigger 문서의 Disposition에 `ticketId`를 적는다. 지금 열린 task는 `scanTasks({ kind: "pivot.ticket" })` 결과를 input의 `ticketId`로 걸러 찾는다(`scanTasks`는 input으로 거르지 못한다). Durable id에 의존하지 않으므로 Store 포트로 Durable을 감추는 원칙과도 맞는다.
- **plugin 정의와 붙이는 방법은 Pi를 따른다.** 근거는 [Pi의 core·plugin 분리 방식](../../research/pi-plugin-structure.md). 제안 절의 "plugin 정의(제안, 재수정)"와 "세 가지 구분"을 이 기준으로 채택한다. 구체적으로: 포트는 시작할 때 하나씩 주입한다. plugin은 선언형 객체로 레지스트리에 설치하고 이름으로 고르며 상태에는 이름만 저장한다. plugin이 없으면 데이터는 유지하고 기다린다. 기본 구현도 plugin이다. 같은 이름은 나중 설치가 이긴다. plugin은 의존하는 Pi plugin(Durable 확장)을 함께 담을 수 있고 Pivot은 맞는 세션에 넘긴다. core 명령을 LLM에 도구로 내놓는 것도 Pi의 방식(도구 없는 core + 도구를 담은 확장, `CodingTools`와 같은 모양)으로 해석한다. 이 해석이 맞는지 사용자 확인이 남아 있다.
- **용어(사용자, 2026-11-02):** Report 상태 `waiting`을 **`idle`**로 바꾼다("idle 로 하자"). superagent 이름과 달라지는 유일한 Report 상태다. Gateway 용어는 쓰지 않고 24시간 켜진 층을 **Router**라 부른다. **요구: Router는 24시간 7일 돌아갈 수 있는 구조여야 한다**(사용자: "라우터는 24시간 7일 돌아갈 수 있는 구조여야 함"). 사람이 언제 말해도 받고 답할 수 있다는 뜻을 넘어, 오래 쉬지 않고 돌아도 무너지지 않는 구조를 요구한다. 이 요구가 설계에 주는 항목은 아래 "Router 24/7의 설계 영향"에 정리한다. 끝난 Ticket이 다시 열리는 것은 **Resume**, 재시작 뒤 이어 가는 것은 **Recovery**다. Thread 연결은 **Start Thread**, **Attached Thread**. 정의는 [용어집](../../../GLOSSARY.md).
- **Router 24/7의 설계 영향(제안, 미결).** (1) 프로세스가 죽으면 밖에서 다시 띄운다(launchd 등, Watchdog L0). (2) 다시 켜지면 Recovery로 이어 가고, 꺼져 있던 동안의 메시지를 이력으로 따라잡는다(agent-messenger 빈 곳: Discord 이력 커서, Slack `oldest`). (3) Main Session의 맥락이 끝없이 자라지 않게 compaction과 Chain of Recall식 읽기(G5)를 둔다. (4) Main Session turn이 길게 막히지 않게 한다(superagent의 `noWait` 가드: sleep, 긴 대기 거부). (5) 저장소가 끝없이 자라지 않게 보존 정책을 둔다(superagent에는 없음). (6) 메신저 연결이 끊기면 다시 붙고 Health board에 드러낸다. (7) 어느 기계에서 돌리는지.
- **결정(사용자, 2026-11-02): "상시 서버에서 돌아가는 구조. 기본 수준은 넣어".** Pivot은 상시 서버에서 돈다. 1st에 (1)~(3)을 넣는다. slice 배치(제안): (1) 서버의 프로세스 관리자(systemd 등)가 죽은 Pivot을 다시 띄운다 → S2. (2) Recovery와 꺼져 있던 동안의 메시지 따라잡기 → S2. 이 항목 때문에 agent-messenger 빈 곳(Discord 이력 커서, Slack `oldest`)을 messenger plugin이 1st에 메워야 한다. (3) Main Session 맥락 관리(compaction, 옛 Ticket·Thread를 꺼내는 읽기 도구) → S8. 그래서 G5(Main Session 읽기 도구)는 1st에 들어간다. (4)와 (6)도 1st에 넣는다(사용자: "4,6 1st 넣어도 될 듯", 2026-11-02). slice 배치(제안): (4) Main Session turn이 길게 막히지 않게 한다 → S1. Pivot의 Main Session에는 실행 도구가 없으므로(superagent 라우터는 셸이 있어 `noWait` 가드가 필요했다) 핵심은 Main Session이 쓰는 core 도구가 결과를 기다리지 않고 바로 돌아오는 것(일은 task가 한다)과, turn이 정해진 시간을 넘으면 Health board에 드러내는 것이다. (6) 메신저 연결이 끊기면 다시 붙고 그 상태를 Health board에 드러낸다 → messenger plugin이 S1에서 자기 Health 항목(연결됨·끊김·따라잡는 중)을 선언하고 쓰며, Health board를 읽어 보여 주는 것은 S8, 끊김이 오래가면 알리는 것은 Watchdog(S7)이다.
- **결정(사용자, 2026-11-02): (5) 보존 정책은 "코어는 고정. plugin 수정으로 동작하는 구조".** 무엇을 언제 지울지(나이, 개수, 끝난 Ticket의 기간 등)는 보존 정책 plugin이 정하고, 정책을 바꿔도 core는 고치지 않는다. 그러려면 core가 처음부터 고정된 자리를 내놓아야 한다: (a) 지울 수 있는 대상의 목록, (b) 정책과 상관없이 지키는 불변식(예: Resume될 수 있는 Ticket이 쓰는 Start Thread·Subscription·Executor Session은 지우지 않는다, 전송 중인 Receipt는 지우지 않는다), (c) 지우기를 실행하는 명령. **확인한 제약(pi-durable 1.4.0 타입 정의, 실행 안 함):** Durable에는 문서를 은퇴시키는 `retireDoc`만 있고, 대화·기록(entry)·task를 지우는 API는 없다. `retireDoc`이 저장 공간을 실제로 줄이는지도 확인하지 않았다. 그래서 Pivot 문서(Trigger, Receipt 등)는 `retireDoc`으로 다룰 수 있지만, Executor Session 대화와 끝난 Ticket task 기록을 줄이려면 저장소 수준의 방법(Store 포트 뒤에서 지우기, 저장소를 주기적으로 새로 시작하고 옛 것을 보관)이 필요하다. 어느 방법인지는 미결이고 S0 확인 항목으로 둔다. 보존 정책 plugin의 slice 배치도 미결이다. 서버 운영체제, 배포 방식, 비밀 값(봇 토큰) 보관은 정하지 않았다.
- **지금 단계에서는 Pivot plugin만 고려한다(사용자, 2026-11-02).** "우선 현재 단계에서 pi-coding-agent 의 plugin 은 고려하지 않는다. pivot plugin 만 고려하자." coding-agent 확장(`ExtensionAPI`, Pi package의 extensions·skills·prompts·themes)을 Pivot에 싣는 경로와 skills·MCP 어댑터는 설계 대상에서 뺀다(pi-coding-agent Executor는 이미 2nd). 위 "Pi plugin이 들어가는 길 두 가지" 표와 "Pi plugin을 함께 담는다"는 문장은 이 결정으로 보류한다. Pivot plugin이 자기 기능에 필요한 도구·훅을 Durable 확장 형식으로 안에 두는 것은 Pivot plugin의 구현 세부로 남는다. 용어는 "Pi plugin" 대신 "Durable 확장"과 "coding-agent 확장"으로 나눠 쓴다.
- **아직 열린 것:** ~~S0~S8 slice 구성의 승인~~(위 "결정: 1st slice 구성"으로 해소), G1(Executor가 후속 메시지에 짧게 바로 답하기, 사용자가 고민 중), G2(handback), 산출물 참조 키를 Thread로 붙이기.

### 결정: 메신저 plugin은 agent-messenger로 Discord와 Slack을 잇는다 (사용자, 2026-11-02)

사용자: "agent-messenger plugin 연결해서 discord, slack 연결하는 것으로 하자." 1st 입출력 표면 결정("Discord, agent-messenger 봇 모드")을 넓힌다. **Slack도 1st에 넣는다**(사용자: "agent-messenger 에 대해 연결하는거니까 상관없을 듯"). 연결 대상은 agent-messenger 하나이고 Discord와 Slack은 그 안의 플랫폼이다. S1의 확장성 검사(슬롯마다 구현 둘)는 Source·Channel 쪽을 Discord와 Slack으로 채울 수 있다. **대화 장소는 서버 채널이다**(사용자: "당연히 서버 채널"). Discord DM의 스레드 부재 문제는 1st 기본 경로에서 빠진다.

- **형태:** Pivot의 messenger plugin 하나가 agent-messenger의 SDK(`agent-messenger/discordbot`, `agent-messenger/slackbot`)를 감싸 Source와 Channel을 제공한다. CLI가 아니라 SDK를 쓴다. 실시간 수신은 SDK listener에만 있기 때문이다(CLI에는 없음, `agent-discordbot` 스킬 문서).
- **Thread 키(위 연결 결정의 계약 (1)):** Discord는 스레드 안 메시지의 `channel_id`(= 스레드 id), 스레드 밖은 채널 + 답장 사슬 루트. Slack은 `thread_ts`(없으면 그 메시지의 `ts`). DM은 두 플랫폼 모두 답장·스레드 규칙을 따른다(Discord DM은 스레드 없음).

**agent-messenger 2.34.0(설치본) 코드로 확인한 것과 빈 곳.** 소스는 `~/.bun/install/global/node_modules/agent-messenger/src/platforms/{discordbot,slackbot}`. 실행은 하지 않았다. 스킬 문서는 2.39.1이라 설치본이 오래됐다.

| 계약 | Discord bot | Slack bot |
| --- | --- | --- |
| 실시간 수신 | `DiscordBotListener` gateway, `message_create`, 재연결·resume 있음. `MessageContent`는 privileged라 기본 intents에 없고 포털에서 켜야 지목 없는 메시지 본문을 받는다 | `SlackBotListener` Socket Mode, app token(`xapp`) 필요, 재연결 있음 |
| 스레드에 답하기 | `sendMessage(channel, text, { thread_id, reply_to })`. 답장은 `message_reference` | `postMessage(channel, text, { thread_ts })` |
| Ticket 스레드 열기 | **빈 곳.** `createThread(channel, name)`는 메시지 없는 스레드를 만든다. 메시지에서 스레드를 여는 API(`/channels/{c}/messages/{m}/threads`)는 없고 REST 호출 함수는 private | 확인 메시지를 부모로 `thread_ts`를 쓰면 된다 |
| 앞 메시지 읽기 | `getMessages(channel, limit)`만 있다. **빈 곳:** before/after 커서가 없다 | `getThreadReplies(channel, ts)`, `getConversationHistory`(cursor) |
| 꺼져 있던 동안의 메시지 | listener는 놓친 이벤트를 다시 주지 않는다. 이력으로 따라잡아야 하는데 위 커서 문제가 있다 | 이력 조회에 cursor는 있으나 `oldest`(시각 기준) 인자가 노출되지 않았다 |

**최신 버전 확인 (2026-11-02).** npm 최신은 **2.40.0**(2026-10-29 수정)이다. `npm pack`으로 받아 같은 파일을 다시 봤다. 위 빈 곳은 **그대로다.** Discord `getMessages(channel, limit)`에 커서가 없고(내부 `findFile`만 `before` 페이지를 쓴다), 메시지에서 스레드를 여는 함수가 없으며, REST 호출 함수 `request`는 여전히 private다. Slack `getConversationHistory`도 `limit`·`cursor`만 받는다. 새로 생긴 것은 Discord의 `createMessage(options)`, `listThreads`, `resolveThread`다. 전역 설치본(2.34.0)은 건드리지 않는다. Pivot의 messenger plugin package가 agent-messenger를 자기 의존성으로 고정해 쓰고(사용자: "우리가 plugin package 를 만들 때 만들면 될 것 같은데"), 위 빈 곳도 그 package 안에서 메운다.

**빈 곳을 메우는 길(제안).** 두 플랫폼 모두 공개된 credential manager로 토큰을 얻을 수 있다. Discord는 plugin이 그 토큰으로 REST(메시지에서 스레드 열기, `before`/`after` 이력)를 직접 부르고, Slack은 plugin이 `@slack/web-api`의 `WebClient`를 따로 만들어 `conversations.history`의 `oldest`를 쓴다. agent-messenger에는 같은 기능을 기여 후보로 남긴다. 실제로 동작하는지는 S0·S1에서 확인한다.

### 결정: Ticket과 Thread의 연결은 구조로 잇는다 (사용자 "구조만 연결하면 되겠네. ㅇㅋ", 2026-11-02)

근거: superagent 문서(`001-domain.md`, `003-execution.md`, `007-architecture.md`)와 사례 대조([cases.md](../../research/agent-systems/deepseek-super-agent/cases.md)). superagent는 IM topic과 PR을 합치지 않는다. Ticket 하나가 여러 Thread를 구독하고, PR Thread는 GitHub Source가 브랜치 이름 규칙으로 그 Ticket에 묶는다. 다리는 Ticket이다.

- **무엇이 한 Thread인지는 Source plugin이 정한다.** core는 플랫폼을 모르고 Thread 키만 다룬다. 같은 구조가 Discord, Slack, Feishu, Telegram, 이메일, GitHub에 적용된다. 확인한 사실: Discord에서 메시지로 연 공개 스레드는 id가 그 메시지 id와 같고, Discord DM에는 스레드가 없다. Slack 스레드 키는 부모 메시지의 `ts`(`thread_ts`)다(공식 문서, 2026-11-02 검색).
- **Source plugin 계약에 다섯 가지를 둔다.** (1) 메시지가 속한 Thread 키(여러 개 가능, 첫 번째가 primary) (2) Ticket의 스레드 열기(선택, 불가능한 플랫폼은 생략) (3) 그 Thread로 답하기(Channel `send`) (4) 요청 앞 메시지 읽기(`threadContext`) (5) 링크·멘션·산출물 키를 추가 Thread로 붙이기.
- **같은 Ticket 판단은 구조 신호로 한다.** Ticket의 Thread(시작 Thread, 붙인 Thread)에 온 메시지는 그 Ticket으로 직결한다. 다른 곳의 메시지는 Main Session으로 가고, Main은 명시적 참조(링크, 스레드 멘션, 산출물 키)가 있을 때만 기존 Ticket에 보낸다. 비슷한 주제만으로는 붙이지 않는다(superagent 규칙). 잘못 붙은 것은 Executor의 handback으로 바로잡는다.
- **연결 종류.** 1st: 시작 Thread, 붙인 Thread. 2nd: 따르는 Thread(Source가 묶고 닫히면 Ticket이 끝남, 예: PR), 맥락 Thread(전달만 하고 되살리지 않음). Thread 사이의 Correlation은 맥락만 더하고 라우팅하지 않는다.
- **스레드가 없는 대화**(Discord DM, Telegram 일반 그룹, Slack 채널 본문): 답장 사슬의 루트를 Thread 키로 쓰고, 답장 없는 메시지는 Main Session이 판단한다.
- **미결:** ~~1st 표면~~ → 서버 채널로 결정(아래 agent-messenger 결정). 산출물 참조 키를 1st에 넣을지. handback(G2)과 Executor의 짧은 답(G1)을 1st에 넣을지.

### 마일스톤 재정리: Pivot 동작 구조 기준 (2026-11-02)

아래 "설계 제안: Pivot 동작 구조"(Trigger → core → 포트, Verification 분리)에 맞춰 마일스톤을 다시 읽는다. 사용자는 재정리 제안에 "1. 보류. 나머지 수정해볼것"이라고 답했다. **경계는 그대로다.** 사용자가 명시적으로 1st에 당긴 항목(역할 구조, 동시 작업, 완료 검증, 기본 관측성, Watchdog)은 바꾸지 않는다. 아래 절들의 옛 용어는 [용어집](../../../GLOSSARY.md)(옛 용어 번역은 [용어 통일 기록](terminology-unification.md))로 읽는다. 구현·아키텍처 확정 승인이 아니다.

**1st 항목의 구조 대응**

| 아래 1st 항목 | 새 구조 |
| --- | --- |
| Lead는 대화·감독·조율만 | Main Session: 실행 도구 없음. Ticket 만들기, 답하기, stop |
| Lane이 일하고 Subagent로 분해 | Ticket + Assignment + Executor Session(Durable 대화) |
| 동시 작업, 서로 독립 | Ticket마다 Executor. background anchor로 취소 경계 분리 |
| 대화 계속, 바쁜 때 입력은 steer | relay task가 Main Session에 steer |
| 중간 보고, 무진척 선제 보고 | Report(progress 등) + Watchdog L1 |
| 비동기 질문, blocked | Attention, `blocked` |
| 완료 검증 | ~~**Verification**(Router 밖 별도 구성요소). 결정적 검사기로 시작~~ → worker의 몫, Pivot은 판정하지 않음 (2026-11-02 대체: 완료 확인은 worker의 몫. 위 "결정: 완료 확인과 Ticket 종료" 참고.) |
| 보완(미통과 처리) | **보류**(아래) |
| 재시작 연속성 | task checkpoint, 고정 requestId, Source 커서 |
| 기본 관측성 | Disposition, Health board, telemetry |
| Watchdog | Watchdog L1 task + **timer Source(Watchdog 전용으로 한정)**. 일반 예약·리마인드는 1st 제외 유지 |
| 입출력 표면 Discord | messenger Source + Channel |
| (새로) Trigger 파이프라인 | Intake, Thread, Subscription 표. 위 항목들이 붙는 골격이라 범위 추가가 아니라 기반이다 |

**1st 내부 구현 순서.** 마일스톤을 새로 나누는 것이 아니라 쌓는 순서다.

| 단계 | 끝나면 보이는 것 |
| --- | --- |
| 1.0 확인 (**먼저 한다**) | Pi Durable 전제 세 가지: 호스트가 Session commit을 직접 열 수 있는지, turn 중 submit 배칭, 색인 문서 쓰기 비용. 결과에 따라 core 모양이 정해진다. **첫 항목은 타입 정의로 확인(2026-11-02):** `Harness extends Session`이고 `Session.commit(change: (tx) => …, context)`가 있다. 도구 호출 맥락과 `Conversation`에도 같은 `commit`이 있다. 실행으로는 아직 확인하지 않았다. 나머지 둘은 미확인 |
| 1.1 한 건 끝까지 | Discord 메시지 → Main Session → Ticket 1개 → Executor → `ready` → 사용자에게 결과. 재시작해도 이어짐 |
| 1.2 동시와 후속 | Ticket 여러 개, 같은 Thread 후속 메시지(fan-out), 질문·blocked, stop·retry |
| 1.3 검증과 감시 | ~~Verification 연결~~, Watchdog L1 + timer, Health board와 관측성 (2026-11-02 대체: 완료 확인은 worker의 몫. 위 "결정: 완료 확인과 Ticket 종료" 참고.) |

**검증 기준의 위치 (사용자 승인).** 기준(1st는 파일 조건과 명령 결과 패턴)은 Ticket 문서에 둔다. Main Session은 Ticket을 만들 때 사용자와 정한 신호를 **기록만** 하고, 판정은 Verification이 그 문서를 읽어 한다. 방향 변경으로 기준이 바뀌면 같은 Ticket 문서를 갱신한다. (2026-11-02 대체: 완료 확인은 worker의 몫. 위 "결정: 완료 확인과 Ticket 종료" 참고.)

**보류 (사용자 결정): 미통과 처리.** 아래 1st "보완"(미통과면 Lead가 보완을 판단)은 "검증은 Router의 몫이 아니다"는 결정과 충돌한다. 무엇으로 바꿀지는 보류했다. "자동 반복은 하지 않는다"는 유지한다. (2026-11-02 대체: 완료 확인은 worker의 몫. 위 "결정: 완료 확인과 Ticket 종료" 참고.) Pivot에는 미통과라는 상태가 없다.

**2nd로 재배치.** 기존 2nd(위임 기준, 맥락 전달 범위, 반복 실패 한도, 우선순위, 운영 안정성 전면 검증, iOS 앱)에 더해:

- 외부 하네스 Executor 포트(Claude Code, Codex 등). "기존 agent 하네스 재사용" 검토가 이 포트로 들어간다.
- pi-coding-agent 세션(SDK 또는 RPC)을 실행기로 쓰는 Executor plugin. Pi package(`ExtensionAPI` 확장, skills, prompts, MCP)를 worker 안에서 그대로 쓰는 길이다. 사용자 결정(2026-11-02): "pi coding agent 는 2nd 로 넘겨야겠다."
- ~~Verification 확장(검토 대화 등, 결정적 검사기로 판정할 수 없는 일의 판정).~~ (2026-11-02 대체: 완료 확인은 worker의 몫. 위 "결정: 완료 확인과 Ticket 종료" 참고.)
- 후속 메시지 라우팅 (a) 모드(Executor만). 1st는 (b)로 시작하는 안이 열린 결정으로 남아 있다.
- Gate, Eval, observe 모드(사용자 지시 없는 Trigger). "eval은 우선적으로는 생각하지 않는다"에 따라 2nd 이후.
- 외부 integration Source(browser, mail, calendar). 기존 "2nd 또는 3rd 후보" 유지.

**3rd로 재배치.** 기존 3rd(profile별 독립 Gateway, 다중 봇)에 더해: 봇 간 메시지 계약·A2A, Watchdog L2와 운영 봇 승격, 장기 메모리(1st는 대화 id recall만 고려).

### 제안: core·plugin 경계와 1st 수직 slice (2026-11-02, 미승인)

**상태: 제안이다. 사용자 승인 전이며 위 재정리 절과 아래 1st 절을 대체하지 않는다.** 근거는 [Pi의 core·plugin 분리 방식](../../research/pi-plugin-structure.md)과 [superagent 코드 분석](../../research/agent-systems/deepseek-super-agent/code-analysis.md)이다. 점검에서 나온 문제는 셋이다. (1) core·plugin 원칙은 위 확정 요구에 있지만 마일스톤 단계마다 core와 plugin에 무엇을 더하는지 적혀 있지 않다. (2) 포트마다 구현이 하나라서 확장성을 검사할 지점이 없고, core 항목마다 그것을 요구한 단계가 없어 최소성을 검사할 지점도 없다. (3) 1.2는 독립된 이야기 넷을 묶었고 1.3은 관측성·Health board라는 층(수평)이어서 수직 slice가 아니다.

**전제가 되는 사용자 방향(2026-11-02 대화, 이후 결정됨: 위 "결정: 완료 확인과 Ticket 종료").** 사용자는 "verifier는 worker의 몫으로 가서 pivot의 입장에서는 고려하지 않아도 될 수 있음"이라고 했다. 이 제안은 그 방향을 따른다. 승인되면 위 "결정: 검증은 Router의 몫이 아니다"의 별도 구성요소 Verification, 1st "완료 검증"의 호스트 검사, 열린 결정 (4)(5), [용어집](../../../GLOSSARY.md)(옛 용어 번역은 [용어 통일 기록](terminology-unification.md)) 5·7절을 함께 고쳐야 한다. 승인 전에는 고치지 않는다.

**세 가지 구분 (Pi 방식).**

| 구분 | Pivot에서 | 시점·개수 |
| --- | --- | --- |
| 포트 (호스트 주입) | Store(Pi Durable `Storage` 위 얇은 층), 시계, 모델, 실행 환경 | 시작 때 하나씩 |
| plugin (레지스트리 설치) | Source, Channel, Executor, 입장 검사 구현, Watchdog | 여럿, 이름으로 고른다 |
| 선택 | Thread는 source 이름, Ticket은 executor 이름을 저장 | 데이터마다 |

- **요구 (사용자, 2026-11-02):** "pivot plugin 은 pi 의 plugin 들도 포함시킬 수 있는 구조가 되어야한다. 당연히." Pivot plugin은 Pi의 plugin을 감싸거나 다시 만들지 않고 그대로 담을 수 있어야 한다.
- **확인한 사실:** Pi의 plugin은 두 런타임에 나뉘어 있고 Pi 스스로 둘을 잇지 않는다. pi-durable 1.4.0에는 Durable 확장(`tools`, `sections`, `hooks`, `wraps`, `tasks`)과 codemode·tool_search만 있다. skills, prompt templates, MCP 연결, Pi package 로딩은 없다(README와 `dist` 검색, `env-conformance` 테스트 파일 외 skill 0건). Pi package(`package.json`의 `pi` 키: extensions, skills, prompts, themes)와 `ExtensionAPI` 확장은 pi-coding-agent의 것이고, pi-coding-agent는 pi-durable에 의존하지 않는다.
- **두 plugin의 차이:** Pi plugin은 에이전트 세션 **안**에 꽂혀 에이전트가 무엇을 할 수 있고 아는지를 바꾼다(도구, 프롬프트 조각, 스킬, 훅). Pivot plugin은 세션들을 **둘러싼** Pivot 층에 꽂혀 일이 어디서 들어오고 어디로 답이 나가고 누가 실행하는지를 바꾼다(Source, Channel, Executor, 입장 검사, Watchdog). 앞선 "Pi package의 상위 집합" 표현은 두 층을 흐리므로 쓰지 않는다.
- **plugin 정의(제안, 재수정):** Pivot plugin은 Pivot 슬롯을 채우는 단위이고, 자기가 의존하는 Pi plugin을 **함께 담을 수 있다**(예: Discord plugin이 Main Session용 파일 전송 도구를 함께 배달). Pivot은 담긴 Pi plugin을 실행하지 않고 맞는 세션에 넘긴다. Pi plugin은 따로 설치해도 되며, Pivot은 세션(Main Session, Executor)마다 어떤 Pi plugin을 쓸지 고르기만 한다. 레지스트리에 설치하고 상태에는 이름만 저장한다. plugin이 없으면 데이터는 유지하고 그 일은 기다린다. 열린 결정 (3)은 "core 호스트 모듈 + 그것을 도구로 노출하는 Durable 확장" 두 겹으로 답한다.
- **Pi plugin이 들어가는 길 두 가지:**

| Pi plugin 종류 | Pivot 자신의 Durable 하네스(Main Session, Durable Executor) — 1st | Executor 안의 Pi coding-agent 런타임 — 2nd |
| --- | --- | --- |
| Durable 확장 | 그대로 설치 | 해당 없음 |
| skills, prompt templates | Pivot builtin 어댑터가 Durable 확장(section + 읽기 도구)으로 바꿔 싣는다 | 그대로 로드 |
| MCP 서버 | `pi-mcp` 클라이언트를 Durable 도구로 감싼다(`deferred` + tool_search) | 그대로 로드 |
| `ExtensionAPI` 확장 | 직접 실행 불가(이벤트·TUI·세션 모델이 다르다) | 그대로 로드 |
| Pi package 전체 | 위 규칙대로 종류별로 나눠 싣고, 못 싣는 것은 설치 때 알린다 | 그대로 설치(`pi install`과 같은 해석) |

- **Executor 슬롯의 의미:** Executor plugin 하나로 "pi-coding-agent 세션(SDK 또는 RPC)을 실행기로 쓰는 것"을 만들 수 있다. 그러면 사용자가 이미 쓰는 Pi package가 worker 안에서 손대지 않고 동작한다. 이 Executor는 2nd의 "외부 하네스 Executor"(Claude Code, Codex)와 같은 포트를 쓴다. **2nd로 둔다(사용자 결정, 2026-11-02).** 따라서 1st에서 Pi plugin은 Durable 하네스 길로만 들어온다. 1st에 필요한 것은 Durable 확장의 직접 설치뿐이고, skills·prompts·MCP 어댑터는 필요해진 slice에서 더한다. `ExtensionAPI` 확장은 1st에서 쓸 수 없다.
- **어긋나면 숨기지 않는다:** 어느 길로도 실을 수 없는 자원은 조용히 버리지 않고 설치·선택 때 무엇이 빠졌는지 알린다.
- **기본 구현도 plugin:** Discord Source·Channel, Pi 대화 Executor, 허용 목록 입장 검사는 builtin plugin이다. core에 넣지 않는다.
- **core가 가지는 것(제안):** Intake(중복 제거, Thread, Disposition 기록), Subscription과 fan-out, Ticket·Assignment 수명과 `ticketStage` 표, Channel 의도 기록(영수증), 고정 훅 지점(`admit`), Health board 계약. 명령은 `receive`, `createTicket`, `report`, `reply`, `stop`, `retry`, `health`. 위 목록에서 `verified` 명령, `verify` task, Verifier 포트가 빠진다.
- **worker 측 완료 확인:** Executor 대화에만 고른 Durable 확장의 `onYield` 훅이 완료 신호를 확인하고, 안 맞으면 run을 계속시킨다(미실험). `ready` 보고에는 근거(`evidence`)를 싣고 core는 해석하지 않는다.

**1st 수직 slice(제안).** 마일스톤 경계(1st 항목)는 바꾸지 않고 쌓는 순서만 바꾼다. 각 slice는 사용자 이야기, core 변경분, plugin 변경분, 확장성 검사를 가진다. 그 slice가 요구하지 않은 core 항목은 넣지 않는다.

| Slice | 사용자 이야기 | core에 더하는 것 | plugin에 더하는 것 | 확장성·최소성 검사 |
| --- | --- | --- | --- | --- |
| S0 spike (시간 상한) | 없음 | Store 포트 모양 | Pi Durable Store | 메모리 Store로 같은 테스트 통과. 아래 전제 확인 |
| S1 skeleton | 맡긴 일 하나가 끝나 결과를 받는다 | `receive`, `createTicket`, `report(ready)`, `reply`, 영수증, Disposition 기록(최소 관측) | Discord Source·Channel, Pi 대화 Executor(완료 신호 자체 확인), 가짜 Source·Executor | 포트·plugin 슬롯마다 구현 둘. 가짜로 core 테스트 통과 |
| S2 | 재시작해도 이어진다 | Assignment 재개, 복구 노트 | 없음 | 없음 |
| S3 | 두 일을 동시에 맡긴다 | 거의 없음(S1 장부 재사용) | 없음 | core 변경이 거의 없어야 한다 |
| S4 | 같은 스레드의 후속 지시가 반영된다 | Subscription, fan-out | 없음 | 없음 |
| S5 | 질문을 남기고 다른 일을 계속한다 | Attention, `blocked` | 없음 | 없음 |
| S6 | 멈추거나 다시 시킨다 | `stop`, `retry` | 없음 | 없음 |
| S7 | 조용한 작업을 먼저 알려준다 | **없음이 목표** | timer Source, Watchdog(`sleepUntil` 확장) | core를 고치지 않고 붙으면 경계가 맞다 |
| S8 | "지금 상태 어때?"에 답한다 | `ticketStage` 읽기 | Health board 리더 | 없음 |

옛 순서와의 대응: 1.0은 S0, 1.1은 S1·S2, 1.2는 S3~S6, 1.3은 S7·S8이다. 관측성은 1.3으로 미루지 않고 S1의 Disposition 기록부터 시작한다. 1.3의 Verification 연결은 S1의 Executor plugin 안으로 들어간다.

**상태 위치 후보 (사용자 "그렇게 가고 확인해보자", 2026-11-02).** 결정 (c)의 후보다. S0 실험으로 확인한 뒤 확정한다.

| 상태 | 둘 곳 |
| --- | --- |
| 실행 설정, 전달 대기열, 진행 상황, 비용, Assignment 상태 | Durable 내장을 입구로 쓴다: `configure()`→`pi.agent`, `submit()`→`pi.inbox`, `pi.live`·`pi.usage` 읽기, task 상태 읽기. 내장 문서의 필드를 바꾸거나 직접 쓰지 않는다 |
| Ticket 정보(시작 메시지, 답장 채널, Attention, 결과) | Ticket을 task 하나로 두고 그 task에 붙은 문서(`scope: "task"`)에 둔다 |
| Trigger, Thread·Subscription, Receipt, Source 커서 | Pivot session 문서 |

처음 설계 제안의 6종 문서 중 `pivot.ticket`은 task 문서로, `pivot.index`는 task 조회로 대체되는지가 확인 대상이다.

**S0에서 확인할 전제.** (1) 호스트 코드에서 `commit` 실행 확인(타입 정의로만 확인됨). (2) turn 중 도착한 submit의 배칭. (3) 색인 문서(`pivot.index`) 쓰기 비용. (4) Storage 오류 후 reopen 루프. (5) core 명령을 Durable 확장 도구로 노출할 수 있는지. (6) 끝난(terminal) task의 task 문서를 계속 읽을 수 있는지(재시작 후 포함). (7) 끝난 Ticket을 사람의 메시지로 되살릴 때 task를 새로 만들어야 하는지, Executor 대화를 이어 쓸 수 있는지. (8) 열린 Ticket 목록을 task 조회(`scanTasks`, `taskGraph`)로 대신할 수 있는지.

**S0 실험 결과: (6)(7)(8) (2026-11-02).** 코드는 [`1st-design/spikes/exp10.ts`, `exp10b.ts`](1st-design/spikes/). 환경은 Node 24.18, pi-durable·pi-ai·chord 1.4.0, faux provider, SQLite storage다. 모델이 faux라서 실제 모델의 행동은 보지 않았다.

| 확인 | 결과 |
| --- | --- |
| (6) 끝난 task의 task 문서 | **읽을 수 없다.** task가 terminal이 되면 `snapshot()`이 `undefined`를 돌려준다(재시작 뒤도 같다). 쓰기는 `Task 7 is terminal` 오류로 거부된다 |
| (6) 끝난 task의 기록 | **남는다.** `getTask()`가 재시작 뒤에도 `input`과 `outcome.result`를 돌려준다 |
| (7) 같은 task 다시 돌리기 | **안 된다.** `retryTask()`는 오류 없이 아무것도 하지 않고 상태는 terminal 그대로다(restart limit로 멈춘 task 전용) |
| (7) 끝난 Ticket의 Executor 대화 | **이어 쓸 수 있다.** 소유 task가 끝났어도 submit하면 모델이 다시 불리고 답한다(소유자 기록은 끝난 task로 남는다). 앞선 실험 ②와 같다 |
| (8) 열린 Ticket 목록 | **대신할 수 있다.** commit 안에서 `scanTasks({ kind })`가 열린 것과 끝난 것을 상태와 함께 돌려주고 재시작 뒤에도 같다. `taskGraph()`는 열린 것만 보여준다. `pivot.index`는 필요 없다 |
| 덤: Ticket task를 밖에서 끝내기 | Ticket task가 자식 latch task를 `waiting`으로 기다리게 두고, report가 결과를 문서에 쓴 뒤 latch를 abort하면 Ticket task가 깨어나 `completed`로 끝난다. Durable에 특정 task를 밖에서 깨우는 API가 없어서 쓴 방법이다 |

**결과가 후보를 바꾸는 점.** Ticket 정보를 task 문서에만 두면 Ticket이 끝나는 순간 그 정보가 사라진다. superagent 방식("끝난 Ticket도 구독을 유지하고 사람의 메시지로 되살린다", 결과를 나중에 보여준다)과 맞지 않는다. 고친 후보:

- 만들 때 정해지고 바뀌지 않는 것(시작 메시지, 답장 채널)은 Ticket task의 **input**에 둔다. 끝난 뒤에도 남는다.
- 끝날 때 정해지는 것(결과, 요약)은 task **outcome의 result**에 둔다. 끝난 뒤에도 남는다.
- 열려 있는 동안 바뀌는 것(Attention, 최신 Report)만 task 문서에 둔다. 끝나면 사라져도 된다.
- 되살리기는 같은 task로 할 수 없다. 새 Ticket task(또는 새 Assignment task)를 만들고 input에 이전 task id를 적어 잇는다. Executor 대화는 이어 쓸 수 있으므로 맥락은 유지된다. Ticket의 정체성(id)을 첫 task id로 둘지 별도 id로 둘지는 열린 결정이다.
- 반대로 끝난 Ticket의 Executor 대화에 아무나 submit하면 다시 돈다. 되살리기가 아닌 경로로 다시 돌지 않게 하는 처리가 필요하다(앞선 실험 규칙 ②).

**되살리기 방식: A(기존 Executor 대화 이어 쓰기) (사용자 "진행해보자", 2026-11-02).** superagent가 워커 세션 `worker-<ticketId>`를 재사용하고 새 Assignment만 붙이는 것과 같다. 대안 B는 Executor 대화를 마지막 기록에서 fork해 새 Ticket task가 소유하게 하는 것이다. B는 열린 결정 (2)(retry 때 대화 재사용 여부)가 필요해질 때 다시 본다. 확인 코드는 [`1st-design/spikes/exp11.ts`](1st-design/spikes/exp11.ts).

| 확인 | 결과 |
| --- | --- |
| A1. 끝난 task가 소유한 대화의 run을 `conversation.abort()`로 멈추기 | **멈춘다.** 25ms에 run과 도구가 사라지고, 도구는 abort 신호를 받으며, 그 입력은 `unanswered`로 정리된다 |
| A2. 되살린 새 task만 abort | **대화의 run은 멈추지 않는다.** 새 task는 terminal이 되지만 대화는 끝난 옛 task 소유라 도구가 끝까지 돈다. 그래서 core의 `stop`은 Ticket task abort와 함께 **Executor 대화를 직접 abort**해야 한다 |
| B. fork 비용 | 기록을 복사하지 않는다(부모 208개 기록을 fork가 그대로 보고 저장소 크기 차이 0 bytes, 1ms). provider 세션 식별자는 새로 받는다(provider prompt cache가 다시 채워질 수 있음, faux라 미측정). fork에 입력하면 정상 답한다 |
| 덤: 소유 대화를 만든 같은 commit에서 task를 끝내기 | **faulted.** `Conversation owner task N is terminal`. 소유 대화를 만드는 commit과 task를 끝내는 commit을 나눠야 한다 |

**함께 정해야 할 것.** (a) ~~Verifier를 worker 몫으로~~ → 결정(사용자, 2026-11-02). (b) ~~`ready` 뒤 종료 조건~~ → superagent 방식으로 결정(사용자, 2026-11-02). 둘 다 위 "결정: 완료 확인과 Ticket 종료". (c) 아래 "구현 시 검토할 것"의 "B 구조: 별도 상태 원장 없음"과 위 설계 제안의 `pivot.*` 도메인 문서가 충돌한다. 어느 쪽을 남길지. (d) ~~pi-coding-agent Executor의 시기~~ → 2nd로 결정(사용자, 2026-11-02).

Gateway는 작업 접수 창구가 아니라, 일상에서 편한 직장동료처럼 대화하다가 일을 맡길 수 있는 상대다. 사용자가 처음부터 완성된 명령·완료 조건을 제시하도록 요구하지 않는다. 근황·고민을 이전 맥락에 연결하고, 대화를 통해 일을 구체화한다.

### 1st: 대화하며 작업을 맡기고 동시에 굴리기

대표 요청은 **조사·분석·변환을 맡기는 것**이다(예: "이 논문 셋 읽고 정리해줘", "봇 네 개 구조 조사해줘"). [Dori 사용 증거](dori-usage-evidence.md)에서 lane 165개 중 조사·분석 약 47, 대량 추출·변환 약 32, 코드 작성·수정 약 31, 시각 자료 약 14였고 "초안 작성"은 별도 유형이 아니었다. 처음 합의한 대표 요청("아까 이야기한 Gateway 요구를 정리해서 초안 만들어줘")은 이 범주의 한 예로 남는다. 활용하는 맥락은 사용자와 나눈 대화, 그 안에서 맡긴 일·진행 상황·결정이다.

```text
대화로 맥락을 쌓는다 (짧은 메시지가 기본)
  → 일을 맡긴다: 목표·제약·산출물·완료 신호를 정리해 확인한다
  → 같은 요청을 여러 작업으로 나눠 동시에 맡길 수 있다
  → 맡긴 동안 다른 대화를 계속한다 (사용자 입력은 진행 중 생각에 끼어든다)
  → 진척·질문·막힘을 보고하고, 물으면 전체 상태를 설명한다
  → 방향 수정을 반영한다 (취소보다 훨씬 잦다)
  → 완료 주장 → 완료 신호 확인 → 통과하면 먼저 짧게 알리고 결과 전달
                                  → 미통과면 Lead가 보완을 판단  (보류: 위 재정리 절)
```

확정된 행동:

- **역할:** Lead는 대화·감독·조율만 하고 작업을 직접 하지 않는다. 실제 일은 Lane이 하고, 필요하면 Lane이 Subagent로 나눈다. Subagent는 자기 Lane에게만 보고한다. (처음 2nd에 두었던 역할 구조를 1st로 당겼다.)
- **대화 단위:** Lead conversation은 하나다. 주제 간 연결과 전체 맥락 파악이 chief-of-staff의 핵심이기 때문이다. 주제 스레드는 답장 위치를 정하는 라우팅 키일 뿐이다.
- **맥락 반영:** 명확한 근황과 진행 중인 일의 조건은 알아서 갱신한다. 모르는 사실은 묻고, 외부 행동으로 임의 확대하지 않는다. 면담 연기를 들으면 준비 목표를 갱신하되 미정인 날짜를 지어내거나 외부 캘린더를 변경하지 않는 장면에 동의했다.
- **위임과 완료 신호:** 위임에는 목표·제약·산출물·완료 신호가 들어간다. 신호가 불명확하면 Lead가 먼저 사용자와 구체화한다(사용자가 완성된 기준을 쓸 필요는 없다). 1st 신호는 파일 조건과 명령 결과 패턴으로 시작한다.
- **완료 검증:** Lane의 완료는 주장이다. 결정적 검사기가 신호를 실제로 읽어 확인하고, 모두 통과해야 완료다. 완료 주장은 항상 검증한다. 마지막 지시(수정·답)보다 오래된 주장은 검증하지 않는다. **(2026-11-02 대체: 완료 확인은 worker의 몫. 위 "결정: 완료 확인과 Ticket 종료" 참고.)**
- **결과 전달:** 완료는 Lead를 깨워 Lead가 "끝났어요"를 먼저 말하고 결과를 대화로 전달한다. 원문 파일은 코드가 첨부한다. Lead가 답하지 못하면 템플릿으로 대신 알린다. (사용자 확정. 근거: architect 5라운드 후보 셋과 교차 판정이 모두 이 안을 냈다. F1 종료 틈도 함께 닫힌다.)
- **보완:** 미통과면 검사기가 무엇이 왜 실패했는지를 Lead에 주고, Lead가 보완 지시를 보낼지 사용자에게 물을지 판단한다. 자동 반복은 하지 않는다. **(2026-11-02 보류: "검증은 Router의 몫이 아니다"와 충돌. 대체안은 미정. 자동 반복 없음은 유지. 위 재정리 절 참고.)** (2026-11-02 대체: 완료 확인은 worker의 몫. 위 "결정: 완료 확인과 Ticket 종료" 참고.)
- **동시 작업:** 여러 작업을 동시에 맡길 수 있다. 작업은 서로 독립이며 한 작업의 질문·막힘이 다른 작업을 멈추지 않는다. 동시 작업 수 상한은 정책값으로 구현하되 기본은 제한 없음.
- **대화 연속성:** 작업을 맡긴 동안 다른 이야기를 나눌 수 있다. Lead가 바쁠 때 들어온 사용자 입력은 기본적으로 진행 중인 생각에 끼어든다(steer). 스레드가 달라도 steer를 유지한다(사용자 결정). 그래서 Lead의 답 하나가 두 스레드에 함께 갈 수 있다. 결과가 나오면 사용자가 다시 묻기를 기다리지 않고 짧게 먼저 알린다.
- **중간 보고:** 진척·질문·막힘·완료 주장·검증 결과·실패를 Lead에게 보고한다(push). 작업마다 Lead에 쓰는 진척은 15분에 한 줄로 합친다(Dori의 넛지 간격). Lead가 전체를 확인할 때는 상태를 읽는다(pull): 단계, 최근 진척, 지금 하는 일, 활성 Subagent, 열린 질문, 경과 시간, 검증 상태. 사용자에게 진척을 제공할 수 있어야 하며, 별다른 진척 없이 오래 조용해져도 실제 상태를 확인해 먼저 알린다. 진행·대기·멈춤/실패·확인 불가를 구분하며, 근거 없는 완료율이나 형식적인 “진행 중”을 반복하지 않는다.
- **비동기 질문:** 즉답을 요구하지 않고 질문을 남긴다. 답 없이 할 수 있는 부분은 계속한다. 답 없이는 더 진행할 수 없는 작업은 `blocked`로 두고 이유를 알린다. 답변 대기와 작업 차단은 같은 상태가 아니다. 일상 대화는 계속되며, 답을 받으면 막힌 작업을 이어간다.
- **방향 변경:** 대화 중 추가 지시·변경을 해당 작업에 반영하고, 바뀐 목표와 완료 신호를 함께 전달한다.
- **취소:** 작업 취소는 사용자가 말하면 Lead가 판단해 해당 작업과 그 아래 Lane·Subagent를 멈춘다. 이미 검증이 끝나 봉인된 작업은 "이미 완료"로 답한다. 취소한 작업의 기존 산출물은 남겨둘 수 있지만 작업을 계속 실행하지 않는다. Lead의 현재 생각을 멈추는 `/cancel` command는 **나중 문제로 보류**했다(사용자 결정).
- **재시작 연속성:** 이전 대화를 다시 설명하게 하지 않는다. 동시에 돌던 미완료 작업을 각각 이어가고, 답변 대기는 유지하며, 취소된 작업은 다시 시작하지 않는다. 재연결과 복구 상황을 알린다.

**제외:** 메일·외부 문서·프로젝트·검색 등 외부 자료를 조회하는 도구 연동, 실제 외부 일정 관리, 프로필 분리·복수 봇 운용. 사용자와 대화하기 위한 입출력 연결까지 제외한다는 뜻은 아니다. 첫 입출력 표면은 **Discord(agent-messenger 봇 모드)**로 정했다(사용자 결정). 전용 iOS 앱은 2nd 후보다([표면 비교](1st-design/surface-comparison.md)). 대화 중 나온 리마인드 사례를 별도 예약 시스템 구현 승인으로 확대하지 않는다. (처음 합의에서 제외했던 "여러 작업의 동시 수임"은 수정안으로 1st에 포함했다.)

### 1st: 기본 관측성

사용자에게 보내는 진행 보고와 별개로, 운영자가 **무슨 일이 있었고 어디서 막혔는지 확인할 수 있는 최소 관측성**을 1st에 포함한다. 사용자는 아래 범위 제안에 “이 범위로 1st에 추가”를 선택했다.

- **운영 로그:** 시작·종료·재연결·복구와 오류 원인을 확인한다.
- **대화 기록:** 사용자 입력과 응답, 먼저 보낸 질문·보고·결과를 확인한다.
- **작업 상태:** 진행·답변 대기·blocked·완료·실패·취소와 상태 변경 이력을 확인한다. 답변 대기와 blocked의 기존 구분을 유지하며, 이 목록이 단일 상태 enum을 확정하는 것은 아니다.
- **흐름 연결:** 입력 → 처리 → 작업 → 응답을 ID로 연결하고, 기본 처리 시간·오류를 Pi telemetry로 관측한다.

**경계:** 대시보드·외부 관측 플랫폼·알림 시스템은 1st 필수가 아니다. 로그/trace는 업무 상태 정본을 대신하지 않으며, trace 존재만으로 작업 완료나 영속성을 주장하지 않는다. 기록 형식·저장 위치·조회 수단·보존 정책·exporter/backend는 아직 정하지 않았다.

### 1st: Watchdog

사용자는 DeepSeek Harness의 "Super-agent" 글([출처](https://x.com/DeepSeekHarness/status/2116857257245987236))과 우리 구조를 비교한 뒤, **watchdog을 1st 마일스톤에 포함**하기로 했다(사용자 결정, 2026-11-02). 이유는 lead–lane 구조 하나에만 쓰는 장치가 아니라 여러 방면에서 쓰일 수 있는 기능이기 때문이다. 따라서 특정 구조의 task 하나가 아니라 **독립 기능**으로 명시한다. 아래는 비교 대화에서 정리한 설계 제안이며 구현 승인이 아니다.

- **목적:** 전체 동작 구조가 올바르게 동작하는지 본다. 프로세스가 죽었는지뿐 아니라, 프로세스는 살아 있는데 작업이 실질 진척 없이 헛돌거나 목표에서 벗어났는지, Gateway가 과부하인지를 포함한다. 컴퓨터의 헬스체크·load average·watchdog timer·supervisor에 해당한다.
- **세 조각으로 명시한다:**
  - **관측면(health surface):** 각 Gateway가 읽기 전용으로 내놓는 상태. 후보 지표는 하트비트, lane별 마지막 진척 시각, 입력 대기열 길이와 나이, reporter·outbox 적체, 모델 API 오류·지연, 토큰 사용량, Lead turn 지연이다. 업무 상태 정본에서 만들고 trace에서 만들지 않는다(기본 관측성의 경계와 같다). 지표 목록과 형태(문서 스냅샷·이벤트·계약 메시지)는 미정이다.
  - **감시 정책:** 어떤 신호가 어떤 임계를 넘으면 무엇을 하는가. 결정적 규칙(Fast Path)과 모델 판단(Slow Path)을 나눈다. "실질 진척이 있는가, 목표에서 벗어났는가"는 모델 판단 몫이다.
  - **조치 권한:** 기본은 read-only다. 허용 범위는 알림과 escalate까지이며, 재시작은 모델 없는 host guard가 규칙으로 처리한다. 모델이 시스템의 프롬프트·규칙을 직접 수정하는 권한은 신뢰 경계가 정리되기 전에는 주지 않는다.
- **층 (제안):** 감시자는 감시 대상과 같은 실패 영역에 있으면 안 된다.
  - L0 host guard: 모델 없는 단순 별도 프로세스. 하트비트를 보고 Gateway와 L2를 함께 감시한다.
  - L1 Gateway 내부 task: lane 진척과 무진척 보고(위 "중간 보고" 요구)를 맡는다.
  - L2 감시 세션: 감시 대상 Harness 밖의 별도 프로세스·저장소에서 스케줄 메시지로 돌며 관측면을 읽고 모델 판단을 한다.
- **형태:** 1st는 **watchdog 세션 형태**로 시작한다(제안). 사용자 접점은 CoS 하나로 유지하고, 점검 결과는 `escalate`로 CoS에 보내며 사용자는 CoS를 통해 상태를 묻는다. 운영 봇(독립 Gateway)은 승격 후보로 남기며, 관측면 계약과 감시 정책은 어느 형태에서든 쓰이도록 구조에 의존하지 않게 쓴다. 승격 신호는 감시 대상 Gateway가 여럿이고 봇 간 이벤트를 자기 소스로 받아야 할 때, 사용자가 CoS를 거치지 않고 직접 대화하길 원할 때, 자율 복구 같은 독자 권한이 필요할 때다. 운영 봇의 형태와 다중 봇의 패키징 경계는 사용자가 아직 고민 중이다([다중 봇 구상](multi-bot-structure.md)).
- **검증과 구분:** watchdog은 "동작하고 있는가"를 보고, 완료 검증은 "결과가 기준에 맞는가"를 본다. 같은 background task 장치는 공유할 수 있지만 책임은 분리한다. 검증은 Router 밖의 별도 구성요소(Verification)가 맡기로 했다(2026-11-02, 사용자). 내부 형태는 이 절의 범위가 아니다.

**경계:** 대시보드·외부 알림 시스템·자율 복구·시스템 자체 수정 권한은 1st 필수가 아니다. 이 절은 watchdog을 기능으로 명시하고 1st에 배치한다는 결정을 기록할 뿐, 관측면 지표·임계값·프로세스 배치·L2의 필요 시점은 정하지 않았다.

### 2nd: Lead의 감독 아래 독립 lane에 위임하고 검증하기

**수정 ([1st 합의 수정안](memo-amendment-1st.md)):** 아래 역할 구조, 위임 시 완료 신호, 완료 검증, Lead 판단 보완, lane 독립성, 변경된 기준의 전달, 동시 작업은 1st로 당겼다. 2nd에 남는 것은 위임 대상·시점 선택 기준, 맥락 전달 범위(요약 vs fork), 반복 검증 실패의 한도·에스컬레이션, 우선순위·스케줄링, 외부 하네스 Lane, 아래 운영 안정성 요구 표의 전면 검증, 그리고 **전용 iOS 앱 표면**(jessfraz/agent 방식, 사용자 결정)이다. 이 절의 나머지 문장은 처음 합의 당시 기록으로 남긴다.

첫 작업이 끝나기 전에 다른 일을 별도로 맡기고, 각 작업의 진행·질문·결과를 구분해 챙긴다. 이 경험은 1st에 추가하지 않고 두 번째 마일스톤으로 둔다. 핵심은 작업 수를 늘리는 것만이 아니라 **Gateway = lead = supervisor**가 맥락과 완료 판단을 책임지고, 독립적인 lane이 위임받은 일을 수행하는 구조다.

```text
사용자 ↔ lead: 맥락·목표·제약을 구체화한다
lead: 검증기준을 마련한다
  └─ 기준이 불명확하면 사용자와 먼저 구체화한다
lead → 독립 lane들: 목표·제약·검증기준과 관련 맥락을 전달해 dispatch한다
lane → lead: 결과와 검증에 필요한 근거를 돌려준다
lead: 기준 충족 여부를 확인한다
  ├─ 충족 → 사용자에게 결과를 전달한다
  └─ 미충족 → 부족한 점·근거·보완 방향을 전달하고 다시 검증한다
```

확정된 책임:

- **Lead의 감독:** 사용자 맥락을 받고 정리해 전달하며, 어려운 일을 적절한 에이전트나 도구에 위임·할당한다. 언제 무엇을 누구에게 맡길지에 대한 선택 기준은 아직 정하지 않았다.
- **Dispatch 전 검증기준:** lead가 검증기준을 갖춰야 lane에 맡길 수 있다. 충분히 정할 수 없다면 사용자와 목표·완료 조건부터 구체화한다. 사용자가 처음부터 완성된 기준을 작성해야 한다는 뜻은 아니다.
- **결과 검증과 보완:** lane의 완료 보고는 완료 확정이 아니라 검증 요청이다. lead가 결과를 기준에 비춰 확인하고, 미충족이면 어떤 점이 왜 부족한지와 보완 방향을 알려 lane이 계속 진행하도록 한다. 수정 결과도 lead가 다시 검증한다.
- **변경된 기준의 전달:** 사용자가 작업 중 방향을 바꾸면 lead가 목표·제약·검증기준을 함께 갱신해 lane에 전달한다. 충돌하지 않는 기존 요구는 유지하고 충돌하는 부분은 확인·조정한다. 결과는 변경된 기준으로 검증한다.
- **Lane의 독립성:** lane들은 독립적으로 수행한다. 한 lane의 질문·대기·차단 때문에 다른 독립 lane의 실행·검증·보고를 멈추지 않는다. 이는 선택 정책이 아니라 기본 전제다.

**미정·보류:** 위임 시점·대상 선택 기준, 맥락 전달 범위·공유 방식, lane의 추가 맥락 요청 계약, 반복 검증 실패의 재시도 한도·에스컬레이션 정책, 스케줄링·동시성 한도·우선순위. 추가 맥락 요청은 사용자가 “고민 중”, “아마 요청할 수 있겠죠”라고 한 후보이지 확정 계약이 아니다. 반복 실패 같은 세부 예외는 현재 인터뷰에서 더 파고들지 않는다.

독립 lane이라는 역할 합의는 프로필 분리·다중 프로세스·Durable conversation 배치·Herdr 채택을 확정하지 않는다. 1st의 제외 항목을 2nd에서 자동 승인하는 것도 아니다. [스토리 케이스](story-cases.md)에 이번 인터뷰의 근거를 남긴다.

### 2nd 기본 역할 구조: Lead → lane supervisor → 선택적 subagents

사용자는 **lane supervisor가 위임받은 일 전체를 책임지고, 필요할 때 내부 subagent를 활용하는 구조(C)**를 기본 방향으로 선택했다. Lead–lane만 있는 구조(B)를 별도 모드로 선택할 필요는 없다. Lane supervisor가 혼자 처리하면 동일한 역할 구조 안에서 B처럼 동작한다. Subagent fan-out은 필수가 아니라 작업에 맞춘 내부 실행 방식이다.

```text
Lead: 사용자와 빠르게 대화하며 맥락·위임·최종 검증을 책임진다
  ├─ Lane supervisor A: 혼자 처리 → 결과 보고
  └─ Lane supervisor B
       ├─ Subagent → 부분 결과
       ├─ Subagent → 부분 결과
       └─ 취합·정리·보고서 작성 → lead에 전달
Lead: 검증기준으로 확인 → 사용자에게 전달 또는 보완 요청
```

Lead는 내부 subagent를 모두 직접 지휘하는 대신, 일 하나를 책임지는 lane supervisor와 협업한다. Lane supervisor는 전체 작업 맥락을 받아 단독 수행 또는 내부 작업 분해·fan-out·취합을 담당한다. 어느 방식이든 lead에 대한 결과 보고 책임은 동일하며, 독립 lane 원칙과 lead의 최종 검증 책임은 유지한다.

**빠른 대화와 깊은 작업의 병행:** lead의 빠른 응답과 lane의 복잡한 문제 처리를 함께 유지하는 것이 설계 목표다. Lead가 감독 책임을 가진다는 이유로 모든 상세 실행·검토를 사용자 대화 turn 안에 몰아넣어 대화를 막지 않도록 설계한다. 구체적인 응답 시간 목표, 모델 배치, 검증 실행 방식은 미정이다.

### 2nd 운영 안정성·신뢰성: Lead·lane·협업 경계

상위 요구는 **lead와 lane, 그 협업 경계의 운영 안정성·신뢰성**이다. 재시작 후 복구·재개는 그 일부이며, 그것만으로 이 요구를 충족했다고 보지 않는다. 평상시 실행부터 장애·복구까지 다음 관점을 함께 고려한다.

| 관점 | 설계에서 확인할 것 |
| --- | --- |
| 응답성 | Lane의 복잡한 작업과 보고·검증 처리가 lead의 사용자 대화를 막지 않는가 |
| 상태·지시의 일관성 | 올바른 목표·검증기준으로 실행하며, 변경·취소가 해당 작업에 반영되는가 |
| 장애 영향 제한 | 한 lane의 실패·정체가 다른 독립 lane이나 lead까지 불필요하게 막지 않는가 |
| 결과의 신뢰성 | 실행 종료와 검증 통과를 구분하고, 근거 없이 완료를 선언하지 않는가 |
| 전달의 신뢰성 | 위임·질문·변경·결과의 누락·중복을 판별하고 처리할 수 있는가 |
| 관측 가능성 | 실제 상태·실패 원인을 확인하고, 증거가 부족하면 확인 불가로 설명할 수 있는가 |
| 복구·재개 | 중단 후 기록과 실제 상태를 대조하고, 중복 실행이나 취소 작업의 부활 없이 남은 일을 이어갈 수 있는가 |

이는 설계·검증 시 고려할 요구이며 이미 달성한 보장이 아니다. 응답 시간·자원 예산 등 수치 기준, 장애 격리 방식, 재시도·에스컬레이션 정책은 미정이다. 반복 실패 등 보류한 세부 정책을 이 목록만으로 확정하지 않는다.

**책임 범위:** lead는 빠른 대화·목표와 기준 관리·위임·결과 판정을, lane supervisor는 맡은 일과 내부 subagent의 수행·상태·결과 보고를 책임진다. 둘 사이에는 지시 대상·적용 상태·결과 수신·검증을 일관되게 연결하는 계약이 필요하다. 실행 기반은 상태 보존·실행·대기·취소·복구를 뒷받침하지만, Pi Durable 채택만으로 전체 운영 신뢰성이나 결과 품질을 보장한다고 보지 않는다.

복구·재개에 대해서도 개별 실행의 영속성만으로 협업의 연속성이 확보됐다고 보지 않는다. 다음 세 경계를 함께 고려한다.

- **Lead의 연속성:** 사용자 맥락, 목표·제약·검증기준, 위임 대상, 변경 지시, 검증 판단과 사용자 전달 상태를 잃지 않아야 한다.
- **Lane supervisor의 연속성:** 현재 적용 중인 기준, 진행·남은 일, 내부 subagent와 회수한 결과, 미처리 질문·보고를 파악하고 이어갈 수 있어야 한다. 단독 수행 여부와 무관하게 책임 주체는 lane supervisor다.
- **Lead ↔ lane의 연속성:** 한쪽의 기록과 상대의 실제 수락·적용·실행 상태가 다를 수 있음을 표현하고 복구 시 대조할 수 있어야 한다.

마지막 경계에서 구분할 사실은 다음과 같다. 이는 상태 구분의 요구이지 구체적인 통신 프로토콜이나 예외 대응 정책의 확정은 아니다.

| 협업 장면 | 구분할 사실 |
| --- | --- |
| 위임 | Lead의 위임 기록 / lane의 실제 접수 |
| 방향 변경 | Lead의 최신 기준 / lane이 적용 중인 기준 |
| 결과 보고 | 결과 존재 / lead 수신 / lead 검증 / 사용자 전달 |
| 보완 요청 | 요청 기록 / lane 수신 / 보완 실행 |
| 취소 | 취소 요청 기록 / 실제 실행 중단 |

**기술 배치는 미정:** 논리적인 lead → lane supervisor → subagent 계층을 Durable task 소유 트리·conversation·프로세스와 일대일로 고정하지 않는다. 대화 turn 종료·취소가 독립 lane의 종료·취소로 잘못 전파되지 않도록 수명과 취소 범위에 맞춰 설계해야 한다. 내부 task 재개와 외부 agent의 실제 실행 복구도 구분한다. 영속성을 장애 격리나 외부 효과의 exactly-once 보장으로 확대하지 않는다.

**남은 결정:** 단독 수행과 fan-out의 선택 기준, 내부 결과 검증·충돌 조정, 보고서 형식·근거 참조 계약, 맥락 공유, 저장·통신·재접속 및 프로세스 배치. 반복 실패 대응은 기존대로 보류한다. 기본 역할 구조의 선택이 범용 재귀 위임 프레임워크나 무제한 계층 구현 승인은 아니다. 필요한 책임과 경계만 구현한다.

**근거:** 후속 세션 `01a13358-72d7-77a9-8829-3cb1c3cd89fa`에서 사용자는 “3번이 중요할 것 같고 c 단계가 나는 맞다고 생각하는 구조”, “복잡도에 따라서 C 구조여도 supervisor가 그냥 혼자 처리해버리면 B 구조”라고 설명한 뒤 해당 논의를 마일스톤2에 기록하도록 요청했다. 여기서 3번은 lead 자체·lane 자체·lead↔lane 사이의 안정성을 나눠 검토한 논의다. 이후 사용자는 “운영 안정성, 신뢰도는 재개만으로 충족되나?”라고 범위를 재확인하고, 응답성·일관성·장애 영향 제한·검증·전달·관측·복구를 함께 고려하도록 명시하라고 요청했다. 역할 방향과 안정성 요구를 합의한 것이며 구현 최적성이나 실제 운영 동작을 검증한 기록은 아니다.

### 설계 검토: 기존 agent 하네스 재사용과 연결 안정성

**목적:** Pi·OMP·OMO·Claude Code·Codex 등에서 사용자가 이미 구축한 코딩 에이전트 하네스를 그대로 활용하면서, 해당 실행체를 Ragna의 lane supervisor로 연결한다. 단순히 여러 agent를 실행하는 것이 아니라 기존 하네스의 실행·도구·내부 위임 자산을 재사용하려는 방향이다.

- **연결 상태의 안정성·신뢰성:** 기존 하네스를 유지한 채 Ragna와 연결했을 때도 위의 운영 안정성·신뢰성 요구를 충족해야 한다. 지시의 접수·적용, 보고·결과 회수, 변경·취소, 장애 영향 제한과 재접속·복구를 하네스별로 확인한다. Durable의 조율 상태 복구와 외부 하네스의 실제 실행 복구를 구분하며, Durable 사용만으로 전체 신뢰성을 보장한다고 보지 않는다.
- **단순화 가설:** Ragna가 기존 하네스의 내부 실행 구조를 다시 구축하지 않고 위임·감독·검증과 연결에 집중하면 구조를 더 단순화할 수 있다는 기대다. 실제 단순화 여부와 연결 비용은 설계·검증 대상이며, 확정된 아키텍처나 성능 개선 주장이 아니다.
- **미정 범위:** 구체적인 공통 계약·adapter, 우선 지원 하네스·지원 수준, 적용 마일스톤은 미정이다. 개별 agent의 호환성·지원 완료나 구현 착수 승인이 아니며, v1의 Herdr 배치·지원 조건을 자동 승계하지 않는다.

### 후속 범위 후보: 외부 integration

사용자는 **browser use, mail, calendar 등 외부 서비스·도구 integration**도 고려해야 하며, **2nd 또는 3rd 마일스톤**에 배치할 후보로 제시했다. 연동 필요성은 후속 설계에서 다루되, 개별 연동의 채택·기능 범위·마일스톤 배치는 아직 확정하지 않았다. 1st의 외부 자료 조회 도구 연동 제외는 유지한다.

- Browser use는 웹 탐색·상호작용, mail과 calendar는 메일·일정 연동의 후보 예시다. 특정 제품·provider·구현 방식을 선택한 것은 아니다.
- 조회와 외부 변경·전송 같은 행동을 구분해 허용 범위를 정해야 한다. 이 방향을 기록하는 것이 계정 접근·메일 전송·일정 변경 등 실제 외부 행동의 승인은 아니다.
- Lead와 lane 중 누가 어떤 연동을 사용하는지, 권한·인증·사용자 확인 경계, 기존 플러그인 구조와의 연결은 후속 검토 항목이다. 구체적인 정책은 이번에 확정하지 않는다.
- 2nd에 포함할지 3rd로 분리할지, 어떤 연동부터 다룰지는 추후 결정한다. 이 후보만으로 2nd 범위를 자동 확대하거나 3rd 전체 범위를 확정하지 않는다.

### 3rd 구상: Profile별 독립 Gateway 운영

사용자는 profile별로 Gateway를 여러 개 실행하는 방향을 **3rd 마일스톤의 잠정 구상**으로 남기기로 했다. Profile은 말투·모델 설정만 바꾸는 프리셋이 아니라, **자기 대화·작업·기억·연동 계정·플러그인 구성을 가진 독립 Gateway의 경계**를 뜻한다는 점을 확인했다. 무엇을 공유하고 어느 수준으로 격리할지는 미정이다.

사용자가 든 예시는 메인 작업 Gateway, Gateway 운영·머신 안정성을 파악하는 Gateway, 회사/개인 Gateway다. 이는 역할 분리와 맥락·계정 분리의 사용 후보이지 모두 구현하기로 확정한 profile 목록이 아니다. 운영 profile의 자동 복구·제어 권한까지 승인한 것도 아니다.

설계 시 고려할 방향:

- 컨테이너 개념처럼 Gateway 하나의 경계와 수명주기를 다루기 좋은 추상화를 검토한다. 실제 컨테이너 기술이나 profile별 프로세스를 채택한 것은 아니다.
- 여러 Gateway 운영을 염두에 두고 인스턴스의 메모리 사용과 동작 부하가 작아야 한다는 요구를 고려한다. 구체적인 자원 예산·성능 기준은 아직 없다.
- 기존의 필수 플러그인 방향을 profile별 구성과 함께 검토한다. 등록·해제·격리·공유 등 구체적인 계약은 미정이다.

**설계 원칙:** 지금은 사용자가 구상한 마일스톤을 보존한다. 이후 실제 사용 필요를 바탕으로 최소성을 검토하고 정말 필요한 책임·경계만 선택한다. 미래의 복수 Gateway 구상을 이유로 1st/2nd에 범용 실행 기반·격리 체계·관리 계층을 미리 만들지 않는다. Profile/instance/runtime 용어 분리와 공통 자원 공유 등 대화에서 제안된 구현 아이디어도 확정 아키텍처가 아니다.

**근거:** 사용자는 위 독립 Gateway 경계가 맞다고 확인하면서, “일단 내가 생각하는 마일스톤을 메모해두고 나중에 최소성을 생각하면서 구조를 생각”, “정말 필요한 부분들만 고려”하자고 요청했다. 3rd 배치와 세부 범위는 잠정이며 구현 착수 승인이 아니다.

### 참고 구현 조사와 마일스톤 배치의 분리

사용자는 `pi-chat`의 tmux worker·VM 연결부, multiplexer에 lane worker를 dispatch하는 구조, workspace·memory, Gateway 로그·chat 로그, remote control을 긍정적인 참고 대상으로 지정했다. Herdr 연결도 검토할 아이디어다. 이 메커니즘들을 어느 마일스톤에 적용할지는 **구현 논의 이후에 결정**한다. 위 1st/2nd는 사용자 경험의 범위이며, 참고 구현의 조사 범위나 내부 기술 배치를 제한하는 근거가 아니다.

연결부를 검토할 때 [pi-chat 참고 구현 메모](pi-chat-reference.md)를 읽는다. 고정 커밋의 실제 기동·dispatch·VM mount·memory 로딩·로그·remote control 경로와 검증 한계를 정리했다. 핵심 구분은 worker 프로세스 기동과 내부 job dispatch, VM 수명과 workspace 지속성, memory와 chat log와 Pi session과 운영 관측이다. Herdr 지원은 이번에 구현·검증된 사실이 아니라 추가 검토 방향이다.

### 구조 레퍼런스: OMO session gateway

Dori는 OMO 세션을 lead·lane으로 실행해 사용자가 생각하는 lead–lane 구조와 유사하게 동작하지만, lead와 lane의 연결은 herdr pane 입력과 화면의 `[REPORT]` 줄 파싱에 의존하고 내구성 있는 기록은 파일 JSON뿐이다. 반면 OMO(`omo-ai` 5.1.33)의 session gateway는 세션 간 전달의 접수 상태(`queued → admitted → applied`, `refused`, `uncertain`), idempotency receipt, 보고·질문·완료 outbox와 ack cursor, 질문의 reply token, 외부 스레드 binding과 revision 확인을 갖춘 연결 계층이다. 근거는 로컬 `~/.omo/agent/gateway/gateway.sqlite` 스키마와 패키지 CHANGELOG이며, 장애 상황의 동작은 실험하지 않았다.

사용자는 OMO를 그대로 사용하지 않고 **이런 구조적인 부분을 레퍼런스로 삼되, Pi처럼 minimal하고 플러그인으로 확장하는 구조를 갖춘다**고 정했다. 따라서 OMO에서는 어떤 사실을 구분해야 하는지를 참고하고, 구현 형태와 core/plugin 배치는 Pi 철학에 따라 따로 정한다. OMO 의존성 채택이나 OMO gateway의 기능 전체 이식을 뜻하지 않는다. 어떤 개념을 core에 두고 어떤 것을 플러그인으로 두거나 제외할지는 사용자가 더 생각해 보기로 한 미결 사항이다.

### 설계 제안: Pivot 동작 구조 (superagent 모양 + Pi Durable + 작은 core)

**상태:** 설계 제안이다. 사용자는 그림을 본 뒤 "구조 좋은 것 같은데"라고 방향에 긍정했다(2026-11-02). 구현·아키텍처 확정 승인이 아니다. 용어는 [용어집](../../../GLOSSARY.md)(옛 용어 번역은 [용어 통일 기록](terminology-unification.md)), 그림 14개는 [동작 구조](../../../structure.html), 근거는 [superagent 코드 분석](../../research/agent-systems/deepseek-super-agent/code-analysis.md)이다.

**한 줄:** superagent 프로토타입의 결정론적 도메인 코어(Engine)를 Pi Durable 위의 작은 core로 가져오고, 세션은 Durable conversation으로, 바뀔 수 있는 것은 포트로 뺀다.

- **원칙:** 모든 상태 변경은 core 명령을 거치고, core 명령 하나는 Durable commit 하나다. 외부로 나가는 일(LLM 호출, 메시지 전송, 다른 대화에 넣기)은 commit 안에서 task로 예약만 하고 task가 실행한다(superagent의 "트랜잭션 안에서는 effect를 큐에 넣기만"과 같은 원칙).
- **층:** Gateway(Router layer) = 결정론 코드(Source 어댑터, Intake, Thread·Subscription, Ticket 장부, outbox, Health board) + Main Session(LLM, 실행 도구 없음). Worker layer = Ticket마다 Executor Session. Watchdog L1은 Gateway 안의 task다. 모두 Harness 하나(storage 하나, writer 하나) 위에 있다.
- **core가 가지는 것(이것만):** Intake(결정적 id 중복 제거, Thread, Disposition), Subscription 표와 fan-out, Ticket·Assignment 수명, Channel 의도 기록(영수증), Health board 계약. Intake가 core에 있어야 하는 이유는 Durable에 입력 접수 hook이 없기 때문이다.
- **core 명령:** `receive`, `createTicket`, `report`, ~~`verified`~~, `reply`, `stop`, `retry`, `health`. (2026-11-02 대체: 완료 확인은 worker의 몫. 위 "결정: 완료 확인과 Ticket 종료" 참고.)
- **상태 위치:** 대화는 Main Session(root, 소유자 없음)과 Executor Session(background anchor 소유, Main abort와 무관). 도메인 상태는 Durable 문서: `pivot.trigger`, `pivot.thread`, `pivot.ticket`(Assignment 포함), `pivot.index`, `pivot.receipt`, `pivot.source`. Durable 1.4.0의 `Tx`에는 문서 스캔이 없어서(타입 정의 확인) 열린 Ticket 같은 목록은 색인 문서 `pivot.index`로 유지한다.
- **task:** `relay`(Main Session에 steer/followUp), `delivery`(Executor에 submit), `anchor`, ~~`verify`~~, `outbox`, `watchdog`(`sleepUntil`). submit은 commit 안에서 직접 하지 않고 task가 고정 requestId로 한다(admission 규칙 유지, 재시작 중복 방지).
- **흐름:** 새 일은 Trigger → relay → Main Session이 `createTicket`(Ticket, Executor 대화, anchor, 구독, delivery, 확인 메시지를 한 commit). 같은 Thread의 후속은 LLM을 거치지 않고 delivery로 Executor에 간다. `ready`는 Verification(Router 밖의 독립 구성요소)이 판정하고, Main Session은 그 결과를 받아 전달만 한다. 재시작은 task checkpoint 재개와 requestId 중복 제거로 잇고, outbox가 의도 단계에서 끊기면 영수증을 uncertain으로 두고 대조한다.
- **포트(새로 여는 틈은 셋):** Source(messenger, timer, 나중에 외부), Executor(Durable 대화, 나중에 기존 하네스), ~~Verifier(결정적 검사기, 나중에 검토 대화)~~ (2026-11-02 대체: 완료 확인은 worker의 몫. 위 "결정: 완료 확인과 Ticket 종료" 참고.) 프롬프트, 도구 차단, 계속 조건, compaction은 Durable extension·hook을 그대로 쓴다.
- **1st 범위(제안):** core 명령과 문서, Source messenger·timer, Durable 대화 Executor, ~~결정적 Verifier~~, Watchdog L1. Eval·Gate 표·Mandate·Policy는 예약어로 두고 Intake → Main Session 경로만 먼저 둔다.

**결정: 검증은 Router의 몫이 아니다(사용자, 2026-11-02).** 사용자는 "검증을 router 의 몫으로 남기지 말고 일단 따로 떼어 놓자"고 했다. Verification은 Gateway(Router layer)와 Worker layer 어느 쪽에도 속하지 않는 별도 구성요소다. Main Session은 통과·미통과를 판정하지 않고, Verification의 결과를 사용자에게 전달한다. 그래서 앞선 "Main Session이 기준을 쥐고 검증을 요청·수락한다"는 제안을 대체한다. 내부 형태(결정적 검사기, 검토 대화 등)와 아래 열린 결정 4·5는 정하지 않았다. (2026-11-02 대체: 완료 확인은 worker의 몫. 위 "결정: 완료 확인과 Ticket 종료" 참고.)

**미확인 전제:** 호스트 코드가 Durable Session commit을 직접 열 수 있는지는 **타입 정의로 확인**했다(`Session.commit`, 도구 맥락의 `commit`, `Conversation.commit`. pi-durable 1.4.0, 실행 확인은 아직). Storage 오류는 Session을 실패시키고 재시도하지 않으므로 호스트의 reopen 루프가 필요하다. 남은 미확인: 색인 문서에 쓰기가 몰릴 때의 비용, turn 중 도착한 submit의 배칭 동작.

**열린 결정:** (1) 같은 Thread 후속 메시지 라우팅 — (a) Executor만(superagent 방식) 또는 (b) Executor + Main Session에 followUp(1st 권장 제안). (2) retry 때 Executor 대화를 재사용할지 새로 만들지. (3) core를 호스트 모듈 + 그것을 노출하는 Durable extension 두 겹으로 둘지. (4) 검증 기준을 누가 쓰고 어디에 두는가(예: Ticket 문서에 두고 Verification이 읽음). 다만 Router가 기준을 들고 판정하는 안은 제외한다. (5) 미통과 후속 처리: Verification이 Executor에 직접 돌려보낼지, 사용자에게 넘길지, 횟수 한도는 얼마인지. (4)(5)는 (2026-11-02 대체: 완료 확인은 worker의 몫. 위 "결정: 완료 확인과 Ticket 종료" 참고.)

### 구현 시 검토할 것

- 답변을 어느 질문에 연결할지, 여러 질문 사이의 모호한 응답을 어떻게 처리할지.
- 상태 보고 주기·전달 방식과 재시작 후 보고 정책.
- lead/lane의 Durable 소유 관계, 독립 conversation 여부, Harness·프로세스 배치, Chord 연결 경계.
- 대화 맥락의 저장·문맥 구성과 취소·재개 구현. 사용자 경험 합의를 특정 API나 무조건적인 재실행 보장으로 바꾸지 않는다.
- 구조는 B(Durable 최대 활용): 작업 = background job task, Lane = job이 소유한 conversation, 별도 상태 원장 없음. 근거와 대안은 [비교 메모](1st-design/compare-A-vs-durable-max.md), 시나리오는 [1st 시나리오 재정렬](1st-design/scenario-realigned.md).
- 실험으로 얻은 규칙(faux provider, [`1st-design/spikes/`](1st-design/spikes/)): ① blocked는 Lane run 종료가 아니라 열린 blocking 질문에서 도출한다(혼합 라운드에서 run이 계속됨). ② 작업 종료·취소 시 Lane을 다시 실행되지 않게 처리한다(종료된 job의 Lane에 submit하면 실행됨). ③ 작업 감시는 phase 안의 긴 대기가 아니라 짧은 durable sleep 폴링으로 한다(긴 대기는 SIGKILL 5회에 restart_limit로 멈춤). ④ Lead `root.abort()`는 background job을 건드리지 않지만 Lead 대기열의 사용자 입력도 철회한다.
- 추가 확인(실험 6, 7): Lane 묘비(`model:null`)는 재시작 후에도 유지되고 Durable에는 전역 기본 모델이 없다(Lane 생성 시 모델을 명시적으로 설정해야 함). Lane 도구가 자기 run 중에 쓰는 모델 비노출 entry는 도구 결과 순서와 모델 맥락을 깨지 않는다.
- 폴링 비용(실험 8): 작업 50개·0.2초 폴링에서 CPU 8% 이하, Lead 응답 영향 없음, 폴링으로 저장 크기가 늘지 않음. 긴 Lane transcript는 커서 이후만 읽어야 한다.
- 사용자에게 보내기: Lead가 `reply` 도구로 직접 보낸다(egress 폐지, Dori 방식). 빠뜨리면 `onYield` hook이 한 번 재촉하고(실험 9), 그래도 없으면 템플릿으로 대신 알린다. 진척·침묵 템플릿은 작은 notify 코드가 보낸다. agent-messenger 봇 전송에 nonce가 없어 크래시 중 전송은 드물게 유실·중복될 수 있다.
- 실험하지 않은 것: 실제 모델의 혼합 라운드 빈도, 외부 하네스 Lane, 실제 모델 호출 부하.

사용자는 질문-답변 연결 세부에 대해 “구현시에 생각해볼점”이라고 명시했다. 도메인 스토리 단계에서 이 상세 정책을 계속 묻지 않는다.

## 보존할 자산과 재검토할 구조

v1에서 보존할 설계 교훈은 직접 응답과 위임을 같은 Gateway에서 조율하기, 상태 정본을 중복 소유하지 않기, 의도·시도·실제 관측을 구분하기, 작업 검증·결과 전달·정리를 구분하기, 외부 효과를 대조하며 복구하기다. 첫 버전에 어느 범위까지 구현할지는 인터뷰 대상이다.

기존 Registry, Herdr lane, messenger CLI, 보고 spool, LaunchDaemon, JSONL/SQLite 선택 및 운영 명령은 v1의 구체적 선택이다. 새 요구에 맞는지와 Pi가 대체할 수 있는 책임을 조사한 뒤 유지 여부를 정한다. 기존 도구 계약과 실험 결과는 참고하되 현재 환경에서의 동작 증거로 바꾸어 말하지 않는다.

## 학습과 안티패턴

| 패턴 | 이번 사이클의 근거 | 다음 패스의 게이트 |
| --- | --- | --- |
| 기존 구조에 라이브러리만 덧붙이기 | 사용자는 v1이 Pi 패키지를 약하게 고려했다고 지적하고 인터뷰 재설계를 요청했다. | 책임별로 Pi 제공 기능, Gateway에 남는 코드, 그 코드가 필요한 이유를 제시한 뒤 구조를 확정한다. |
| 필수 기술을 제한 목록으로 오독하기 | 사용자는 필수 3개 외의 Pi 패키지도 당연히 사용할 것이라고 보완했다. | 필수 3개의 구체적 사용 목적과 추가 패키지 선택 근거를 함께 기록한다. 의존성 추가 자체를 활용 완료로 보지 않는다. |
| minimal을 확장 경계 제거로 해석하기 | 사용자는 minimal gateway에도 플러그인 구조가 반드시 필요하다고 명시했다. | 첫 설계부터 core와 플러그인의 책임·등록·해제·상태 소유권을 설명한다. 핫 리로드나 프로세스 격리까지 자동 요구로 확대하지 않는다. |
| 설계 자료와 현재 구현을 혼동하기 | v1에는 삭제 전 소스와 구현 계획 참조가 남아 있다. 이번에 복원한 것은 문서이며 `implementation.md`는 사용자 요청으로 삭제했다. | 현재 파일과 의존성은 다시 확인한다. 과거 probe와 가짜 모델 예제를 현재 제품의 E2E 성공으로 인용하지 않는다. |
| 추상적 기능 설명으로 사용 동기를 대신하기 | Chord 설명 뒤 사용자는 사용 상황·비교·당위성을 반복 질문했고 Durable 실제 예제로 이해하기를 요청했다. | 추상화마다 실제 Gateway 시나리오, 그 추상화 없이 필요한 코드, 도입 비용을 설명한다. 패키지 기능 전부를 도입하지 않는다. |
| 참고 가치와 적용 시점을 혼동하기 | 초기 pi-chat 분석이 M1 범위를 이유로 tmux·VM·worker 운영을 보류 대상으로 축소했고, 사용자는 해당 연결부를 긍정적으로 평가하며 조사를 요청했다. | 메커니즘의 동작과 재사용 후보를 먼저 근거로 남긴다. 조사·참고·채택·마일스톤 배치를 별도 결정으로 취급하고 사용자 경험 범위에서 구현 배치를 추론하지 않는다. |
| 기능 질문으로 첫 범위를 계속 늘리기 | 여러 작업 병행 제안에 사용자는 “현재까지를 1st 마일스톤으로 잡고 2번째로”라고 경계를 정했다. | 1st는 대화와 작업 하나의 병행으로 검증한다. 새 능력은 1st 필수인지 별도 마일스톤인지 명시한 뒤 추가한다. |
| 도메인 이야기에서 구현 세부로 너무 일찍 내려가기 | 사용자는 질문-답변 연결 방식과 2nd의 위임 기준·맥락 요청·반복 실패 정책을 보류했다. 독립 lane이 함께 멈추지 않는 것은 당연한 전제라고 정정했다. | 역할·핵심 협업 흐름을 먼저 기록한다. 확정된 전제를 선택 질문으로 되묻거나, 보류된 정책을 계속 인터뷰하거나, 가능성 표현을 승인으로 승격하지 않는다. |
| 대화 참고 자료를 기능·품질의 정답으로 복제하기 | 사용자는 GPT Dots 대화를 원하는 관계의 예로 제공했지만 도구 연동은 첫 프로토타입에서 제외했다. | 사례에서 관계와 행동을 추출하고 실제 범위는 인터뷰 합의로 정한다. 상대 서비스의 완료 보고를 외부 작업 성공 증거로 취급하지 않는다. |

위 표의 첫 세 행은 구현 실패가 아니라 이번 맥락 정리에서 드러난 해석 위험이다. v1의 실제 실패 경로는 해당 회고에 보존한다.

## 설계 어휘와 열린 질문

**용어 통일(2026-11-02, 사용자 결정):** 이 문서와 이후 문서는 DeepSeek superagent 프로토타입의 용어를 따른다. 대응 표와 예약어는 [용어집](../../../GLOSSARY.md)(옛 용어 번역은 [용어 통일 기록](terminology-unification.md))에 있다. 이 문서 안의 옛 용어(Lead, lane, lane supervisor, 관측면 등)는 그 표로 읽는다. Gateway는 글의 Router layer에 해당하는 논리 층이고, 그 안의 LLM 세션이 Main Session이다. 제품 이름은 Ragna에서 **Pivot**(pi + bot, 누구나 바꿀 수 있는 bot)으로 바꿨다(2026-11-02, 사용자 결정).

- **Core:** 플러그인과 실행 기반을 조립하는 최소 공통 책임. 정확한 범위는 미정.
- **Plugin:** 선택한 기능을 구성에 참여시키는 단위. 외부 배포·핫 리로드·격리 지원 여부는 미정.
- **Durable 상태:** 대화·작업·앱 문서의 저장과 재개를 맡길 후보 경계. 업무 상태를 별도 저장소에 중복 보관할 이유가 있는지 검토한다.
- **Chord 활용:** Durable 내부의 간접 사용과 Gateway 자체의 직접 사용을 구분한다. 어떤 활용이 필수 요구를 충족하는지, 호스트·상태 구독·수명주기 중 무엇이 필요한지 결정해야 한다.
- **Telemetry:** 실행 관측의 계약으로 설계한다. 복구에 필요한 업무 기록과 trace/span의 책임을 분리한다. exporter/backend는 미정.
- **Watchdog:** 1st에 포함하는 독립 기능(관측면·감시 정책·조치 권한). 관측면 지표, L0/L1/L2 배치, 운영 봇 승격 시점은 미정. 위 "1st: Watchdog" 참고.
- **Lead 맥락 recall:** 대화 id(`gateway.lanes`)로 요약과 이웃 id를 조회하는 읽기 도구를 고려 중이다. 메모리 정책은 이번 단계에서 미룬다.
- **검증 주체:** 결정됨(2026-11-02, 사용자). Router(Gateway/Main Session) 밖의 별도 구성요소인 Verification이 맡는다. 내부 형태, 기준의 위치, 미통과 후속 처리는 미정. 위 "설계 제안: Pivot 동작 구조" 참고. (2026-11-02 대체: 완료 확인은 worker의 몫. 위 "결정: 완료 확인과 Ticket 종료" 참고.)

Chord의 플러그인/호스트와 Durable의 extension/registry를 Gateway 플러그인 계약에 어떻게 연결할지는 미정이다. 별도의 중복 등록 체계를 먼저 만들지 않고, 같은 Pi 소스 기준으로 계약을 조사한다. v1의 공개 1.1.0 기준과 대화 중 살펴본 upstream main 스냅샷을 동일 API라고 가정하지 않는다.

## 증거와 다음 행동

이번 대화의 사용자 지시:

> “chord, durable, telemetry 등을 반드시 활용해야 함.”
> “pi packages 를 약하게 고려한 경우라 인터뷰를 통해서 다듬을 필요가 있음.”
> “pi 의 코드 퀄리티 구조를 따라야 함. 코드 컨벤션 등을 차용할 생각”
> “다른 pi package 도 당연히 사용하게 될 것임.”
> “minimal gateway system 이기 때문에 plugin 구조는 반드시 추가적으로 들어가야 함.”
> “omo 를 그대로 사용하겠다는 말은 아니고 이런 구조적인 부분을 레퍼런스 삼고 pi 같은 minimal, plugin 구조를 갖춰야한다고 생각함. 언제나 나는 pi 의 철학을 따른다”

같은 대화에서 프로필 분리·복수 에이전트는 차후에 생각하고 우선 맥락을 인지하라고 요청했다. 이번 `/re0-memo` 요청은 그 방향을 로컬에 기록하라는 지시다.

도메인 스토리의 참고 자료는 로컬 `~/Downloads/conversation.json`의 GPT Dots 대화이며, Gateway 합의 근거는 Pi 세션 `01a130bf-89fa-77a9-8829-3c9fa1cfdf34`의 2026-10-13 인터뷰다. [스토리 케이스와 출처](story-cases.md)에 참고 사례, 제안→승인 메시지 ID, 범위 제한을 정리했다. 참고 파일은 471개 메시지를 담지만 본문·첨부 누락 표시가 있어 전체 계정 기록이나 외부 작업의 성공 증거로 보지 않는다. 민감한 대화 원문은 이 저장소에 복사하지 않는다.

인터뷰에서 사용자는 네 가지 이야기(근황 반영, 고민 구체화, 맡긴 일과 대화의 병행, 시간 경과 후 연속성)에 “해당 방식이 맞음”이라고 답했다. 이후 중간 보고를 추가하고, 장시간 무진척 보고·비동기 질문과 blocked·변경/취소·초안 작성 사례·재시작 연속성을 승인했다. 외부 도구 연동은 “첫 프로토타입에는 추가하지 말자”, 여러 작업 병행은 “현재까지를 1st 마일스톤으로 잡고 2번째로”라고 정했다.

후속 세션 `01a13358-72d7-77a9-8829-3cb1c3cd89fa`에서 2nd의 supervisor·검증기준 기반 dispatch·결과 검증과 보완·기준 갱신·lane 독립성을 합의했다. 사용자 지시와 승인 메시지 ID는 [스토리 케이스](story-cases.md)에 기록한다. 위임 기준·맥락 요청·반복 실패 정책은 보류했다.

현재 합의는 2nd의 핵심 역할과 협업 흐름까지다. 다음 논의 주제를 임의로 확정하거나 보류된 세부 정책을 바로 다시 묻지 않는다. 1st의 입력 표면·구현 경계는 [설계 계획](plan.md)의 열린 항목으로 남긴다. 이 메모를 근거로 구현을 바로 시작하지 않는다.
