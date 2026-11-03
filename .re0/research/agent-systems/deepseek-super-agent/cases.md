# Super-agent 글의 사례 그림과 Pivot 설계 대조

상태: **읽기 기록과 제안.** 결정이 아니다. 그림은 글 "Exploring Super-agent Design"(https://x.com/DeepSeekHarness/status/2116857257245987236)의 article media를 `api.fxtwitter.com`으로 받아 [`figures/`](figures/)에 저장했다(2026-11-02). 그림 앞 문단은 같은 응답의 article 본문에서 확인했다. 프로토타입 동작은 [code-analysis.md](code-analysis.md) 기준이다. Pivot 쪽은 `.re0/iteration/v2-pi-native-gateway/re0-memo.md`의 2026-11-02 결정 기준이다.

## 1. 사례 그림 세 장

### 1.1 한 작업이 IM과 GitHub를 오간다 ([그림](figures/case-im-github-font.jpg))

| 순서 | 채널 | 누가 | 내용 | 프로토타입에서 일어나는 일 |
| --- | --- | --- | --- | --- |
| 1 | IM | User B | 본문, 코드, 터미널 글꼴을 따로 설정하고 싶다 | Thread에 Trigger만 쌓인다(지목 없음) |
| 2 | IM | Maintainer | @Super-agent 이 기능 추가해줘 | 허용 목록 + 지목 → 명시 요청. Router가 accept → Ticket, 구독, 확인 메시지. 1번 메시지는 Thread 맥락으로 함께 간다 |
| 3 | IM | Super-agent | PR 준비됨: 글꼴 세 줄 | 워커가 PR을 열고 `report(progress, pr_number)`로 PR Thread를 묶는다. `ready` 뒤 PR이 열려 있으므로 Ticket은 리뷰 대기 |
| 4 | IM | User B | 글꼴 크기도 따로? | 같은 Thread → 워커로 직접 전달(Router turn 없음) |
| 5 | IM | Super-agent | 네, 같은 PR에 추가 | 워커가 반영하고 짧게 답한다(`orchestrator_ack`) |
| 6~9 | GitHub | Maintainer, Designer | 접히는 컨트롤로, 별도 섹션 없이 | PR Thread도 구독되어 있어 워커로 직접 간다. 워커가 고치고 GitHub에서 답한다 |
| 10 | IM | Super-agent | PR 병합됨 | 따르던 PR이 병합 → Ticket `merged`. 호스트가 원래 대화에 한 번 알린다 |

### 1.2 멘션 없이 공개 그룹을 지켜보다 버그를 고친다 ([그림](figures/case-silent-group-bugfix.jpg))

User A가 "창이 비활성일 때 세션을 클릭하면 더블클릭으로 처리된다"고 쓴다. 아무도 에이전트를 지목하지 않았다. Super-agent가 이를 구체적 버그로 판단하고 백그라운드에서 재현하고 코드를 보고 원인(Electron이 창 활성화 클릭을 삼켜 다음 클릭이 `detail=2`)을 찾아 수정 PR을 연 뒤에야 말한다. 프로토타입에서는 그룹이 모든 메시지 관측 범위이고, 승인 표 칸이 `inferred`, 수락 모드가 `auto`이며, 켜진 규칙과 평가(Eval)가 accept했을 때 일어난다. 기본 모드 `observe`에서는 "했을 일"만 기록한다.

### 1.3 논의가 끝나기 전에 해법을 낸다 ([그림](figures/case-tilde-discussion.jpg))

모델 출력의 물결표가 취소선으로 렌더링되는 문제를 그룹이 "학습으로, 이스케이프로, 렌더링 규칙으로?" 논의하는 동안 Super-agent가 "`~~text~~`만 취소선" PR을 연다. User B가 근거를 묻자 Pandoc·markdown-it·GFM 차이를 들어 답한다. 글은 이것을 그룹에 켠 "조용히 재현하고 수정" 정책의 예로 든다. 확인한 이슈와 단순한 수정을 찾았을 때만 결과를 내고 아니면 끝까지 조용하다. 근거 질문은 같은 Thread의 후속 메시지라 워커가 답한다.

## 2. 구조 그림 네 장

| 그림 | 보여주는 것 | Pivot 1st 대응 |
| --- | --- | --- |
| [2단 필터](figures/fig-two-stage-filter.jpg) | 결정적 규칙(그룹 범위, 허용 목록)이 무관한 소스를 LLM 호출 없이 거르고, 의미 정책(프롬프트 판단)이 일상 잡담은 조용히 두고 버그 보고에만 움직인다 | 결정적 층만 있다(허용 목록 + 지목, `admit` 훅). 의미 정책은 Eval·Gate와 함께 2nd |
| [Thread 예](figures/fig-thread-examples.jpg) | IM 주제 Thread(#39 최초 → #40 재현 → #42 "@Agent 찾아서 고쳐줘"), GitHub PR Thread(열림 → CI 실패 → 리뷰 코멘트) | Thread·Trigger 모델은 같다. **요청(#42) 앞의 메시지(#39, #40)가 맥락으로 함께 가야 한다** |
| [구독 직결](figures/fig-subscription-pass-through.jpg) | 첫 이벤트는 Router(느린 길)가 Worker와 구독을 만들고, 이후 이벤트는 Worker로 직결(빠른 길) | 결정된 라우팅 (a)와 같다 |
| [Chain of Recall](figures/fig-chain-of-recall.jpg) | Trigger를 앞 50자와 이웃만 넣고 나머지는 흘린다(spill). `thread_id`, `worker_id`를 함께 넣고 `read_thread`, `read_trigger`, `read_worker`로 필요한 만큼 따라간다 | Pivot에는 Main Session의 읽기 도구와 ID 규칙이 아직 없다. 프로토타입도 참조 그래프 도구는 없고 `orchestrator_read`(페이지·포인터)만 있다 |

## 3. Pivot 설계에 드러난 빈틈

1st 범위(Discord만, Eval 없음)에서도 생기는 것과 2nd 이후의 것을 나눈다.

### 1st에서도 생기는 것

| # | 빈틈 | 사례 근거 | 프로토타입 방식 | 제안 |
| --- | --- | --- | --- | --- |
| G1 | 후속 메시지에 누가 바로 답하나 | 1.1의 5번, 1.3의 근거 답변 | 워커가 `orchestrator_ack`로 짧게 확인·답한다(100단어 제한, 도구 스키마가 강제) | Executor에 자기 Ticket의 Thread로만 보내는 짧은 답 도구를 준다(core `reply` 경유, outbox·영수증 동일). 방향 변경 보고(`report`)는 Main Session용으로 그대로 둔다. 라우팅 (a) 결정을 보완한다 |
| G2 | 같은 Thread에 온 다른 일 | 프로토타입 규칙 "조용히 버리지 않는다" | 워커가 `orchestrator_trigger_handback`(이유 한 문장, 메시지당 한 번)으로 Router에 돌려보낸다. 끝날 때 읽지 않은 사람 메시지도 Router로 돌려보낸다 | Executor에 handback 도구를 주고, core가 그 Trigger를 Main Session에 relay한다 |
| G3 | 요청 앞의 메시지 맥락 | Thread 예의 #39·#40, 1.1의 1번 | Source의 `threadContext`와 평가용 Thread 창(처음 5개 + 주변 5개) | Source plugin 계약에 `threadContext`(Thread 읽기)를 두고, Ticket을 만들 때 과제와 함께 넘긴다 |
| G4 | 답장 위치가 여러 곳 | 1.1의 IM 답과 GitHub 답 | Ticket이 Channel 여러 개를 가진다. 답은 그 메시지가 온 Thread로 간다 | Ticket input의 "답장 채널" 하나를 "시작 Thread"로 바꾸고, 답장은 Trigger가 온 Thread로 보낸다 |
| G5 | 옛 일을 다른 데서 꺼낼 때 | Chain of Recall 그림 | `orchestrator_read` 리소스와 원문 포인터 | Main Session에 읽기 도구(Thread, Trigger, Ticket)를 두고 relay 카드에 ID를 넣는다. 1st 메모의 "대화 id 기반 recall"과 같은 자리다 |

### 2nd 이후의 것

| # | 빈틈 | 사례 근거 | 메모 |
| --- | --- | --- | --- |
| G6 | 지목 없는 메시지로 일을 시작 | 1.2, 1.3 | 모든 메시지 관측 Source, 승인 표, Eval, 수락 모드. 이미 2nd로 배치됨 |
| G7 | 조용한 Ticket | 1.2, 1.3 | 확인 메시지 없이 시작하고, 확인된 결과가 있을 때만 말하고, 아니면 조용히 `dropped`. 지금 설계의 createTicket은 확인 메시지를 늘 보낸다. 2nd에서 Ticket 옵션으로 둔다 |
| G8 | Executor가 새 Thread를 따라가기 | 1.1의 PR Thread | 워커 `orchestrator_thread_follow`, `report`의 `pr_number`. GitHub Source와 함께 |
| G9 | `ready` 뒤 외부 산출물 리뷰 | 1.1의 3~10번 | PR이 열려 있으면 리뷰 대기, 병합·닫힘으로 끝. 1st는 `ready` → `completed` 후 사람의 후속 메시지로 되살린다. 사용자 경험은 비슷하다 |

## 4. 확인하지 못한 것

- 1.1의 5번 답("같은 PR에 추가")을 워커의 `orchestrator_ack`가 보냈는지 Router가 보냈는지는 그림에 나오지 않는다. 프롬프트 규칙(워커가 자기 Thread의 사람 메시지를 직접 판단하고 `ack`로 확인)에서 추론했다.
- GitHub 답글을 워커가 계정 CLI로 직접 쓰는지 Channel을 거치는지는 확인하지 않았다.
- 그림 속 대화는 글쓴이가 정리한 것이다. 실제 메시지 원문인지 요약인지는 알 수 없다.
