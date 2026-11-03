# S0 E2: 주 세션이 바쁠 때 제출 묶기

## 질문

Main Session이 실행 중일 때 Thread A, B에서 `pivot.trigger` 입력 두 개가 들어온다. 다음을 확인한다.

1. `whenBusy: "steer"`일 때 실행 수, 모델 호출 수, 답 entry가 공유되는지
2. `whenBusy: "followUp"`일 때 같은 값
3. `reply({ threadKey, text })` 도구 방식에서 각 Thread가 자기 답만 받는지
4. 두 trigger가 같은 request에 함께 보이는지

## 방법

- 파일: `spikes/s0/e2.ts` (`node e2.ts`, `s0/` 디렉터리에서 실행, exit 0)
- faux provider, `MemoryStorage`, `Harness.open` 후 `root.submit`으로 제출
- 첫 입력 `START`는 500 ms `wait` 도구를 호출해 주 세션을 바쁘게 만든다.
- 바쁜 동안 `TRIG-A`, `TRIG-B`를 각각 `whenBusy`와 `entry: { kind: "pivot.trigger", data: { threadKey, text } }`로 제출한다.
- Q3에서는 모델이 새 trigger마다 `reply({ threadKey, text })`를 한 번 호출하도록 스크립트했고, host는 호출을 `hostReplies`에 기록했다.
- 시나리오는 4개: Q1 steer text, Q2 followUp text, Q3a steer reply, Q3b followUp reply.

## 관찰

실행 출력 (`node e2.ts`, exit 0):

```
RESULT {"label":"Q1 steer text","whenBusy":"steer","mode":"text","modelCalls":3,"textAnswerEntries":2,"START":{"status":"done","answer":18},"A":{"status":"done","answer":18,"answerText":"seen: A"},"B":{"status":"done","answer":21,"answerText":"seen: A,B"},"sameAnswerEntry":false,"hostReplies":[]}
RESULT {"label":"Q2 followUp text","whenBusy":"followUp","mode":"text","modelCalls":4,"textAnswerEntries":3,"START":{"status":"done","answer":17},"A":{"status":"done","answer":20,"answerText":"seen: A"},"B":{"status":"done","answer":23,"answerText":"seen: A,B"},"sameAnswerEntry":false,"hostReplies":[]}
RESULT {"label":"Q3a steer reply","whenBusy":"steer","mode":"reply","modelCalls":4,"textAnswerEntries":1,"START":{"status":"done","answer":27},"A":{"status":"done","answer":27,"answerText":"seen: A,B"},"B":{"status":"done","answer":27,"answerText":"seen: A,B"},"sameAnswerEntry":true,"hostReplies":[{"threadKey":"A","text":"reply to A"},{"threadKey":"B","text":"reply to B"}]}
RESULT {"label":"Q3b followUp reply","whenBusy":"followUp","mode":"reply","modelCalls":6,"textAnswerEntries":3,"START":{"status":"done","answer":17},"A":{"status":"done","answer":24,"answerText":"seen: A"},"B":{"status":"done","answer":31,"answerText":"seen: A,B"},"sameAnswerEntry":false,"hostReplies":[{"threadKey":"A","text":"reply to A"},{"threadKey":"B","text":"reply to B"}]}
```

Q3a의 entry 기록 (steer, reply):

```
pivot.trigger|user:TRIG-A: deadline moved?
pi.assistant|assistant:[toolCall reply {"threadKey":"A","text":"reply to A"}]
pi.tool-result|toolResult:sent to A
pivot.trigger|user:TRIG-B: invoice ready?
pi.assistant|assistant:[toolCall reply {"threadKey":"B","text":"reply to B"}]
pi.tool-result|toolResult:sent to B
pi.assistant|assistant:seen: A,B
```

Q4, request 메시지 (Q1 steer text, REQ 3):

```
REQ 3: system="" | user="START" | assistant="[toolCall wait {\"ms\":500}]" | toolResult="waited" | user="TRIG-A: deadline moved?" | assistant="seen: A" | user="TRIG-B: invoice ready?"
```

Q4, request 메시지 (Q3a steer reply, REQ 4):

```
REQ 4: system="" | user="START" | assistant="[toolCall wait {\"ms\":500}]" | toolResult="waited" | user="TRIG-A: deadline moved?" | assistant="[toolCall reply {\"threadKey\":\"A\",\"text\":\"reply to A\"}]" | toolResult="sent to A" | user="TRIG-B: invoice ready?" | assistant="[toolCall reply {\"threadKey\":\"B\",\"text\":\"reply to B\"}]" | toolResult="sent to B"
```

요약:

- Q1 steer text: 두 trigger가 각자 답을 받았다 (`answer` 18, 21, `sameAnswerEntry: false`). A의 답이 나온 뒤 B가 들어와 별도 request가 되었다. 한 request에 두 trigger가 함께 보이지 않았다.
- Q2 followUp text: 역시 답 entry가 분리되었다 (20, 23). 모델 호출 4회.
- Q3a steer reply: 답 entry가 하나(27)로 공유되었다 (`sameAnswerEntry: true`). 그러나 host가 받은 reply 호출은 `A`→"reply to A", `B`→"reply to B"로 정확했다.
- Q3b followUp reply: 답 entry가 분리되었고(24, 31), reply 호출도 정확했다.
- Q4: 이 실행에서는 두 trigger가 한 request에서 "대기 중인 두 입력"으로 함께 전달되는 경우가 없었다. 두 번째 trigger는 첫 답 이후 request에 추가되었다.

## 결론

1. `steer`는 바쁜 run에 입력을 넣고, 이번 실행에서도 답 entry를 공유할 수 있다 (Q3a: `"answer":27`이 A, B 모두에 같음). 이 실행에서 답 entry로 Thread를 가르는 설계는 깨졌다 (Q3a).
2. `followUp`은 trigger마다 별도 run과 답 entry를 만들었다 (Q2: 20, 23; Q3b: 24, 31). 답 entry로 Thread를 가르는 설계도 이 모드에서는 동작한다.
3. `reply` 도구 방식은 두 모드 모두에서 Thread별 호출 기록이 정확했다 (Q3a, Q3b의 `hostReplies`). 따라서 답을 Thread에 보내는 근거는 답 entry가 아니라 도구 호출이어야 한다.
4. 이번 실행에서는 두 trigger가 같은 request에 함께 보이지 않았다 (Q4). 따라서 "묶음 처리가 항상 일어난다"는 가정은 근거가 없다. 묶음 여부는 두 번째 제출이 첫 model 요청 전에 도착하는지에 달려 있는데, 이 spike는 그 타이밍을 제어하지 않았다.

근거 인용: whenBusy의 의미는 `dist/harness/types.d.ts`의 `SubmissionDraft` (`whenBusy?: "steer" | "followUp" | "reject"`, 주석: "With `whenBusy: "steer"` it steers the current run or is refused")와 `dist/harness/submissions.d.ts`의 `admitSubmission` 주석 ("A busy conversation queues anything else in `pi.inbox`")에 있다. 실행 결과는 위 인용 출력과 일치한다.

## Pivot에 주는 영향

- 권장: `whenBusy: "followUp"` + Thread별 `reply({ threadKey, text })` 도구.
- 이유: followUp은 trigger마다 답 entry를 분리했다. Q3a에서 보인 답 entry 공유를 피했다. reply 도구 호출은 두 모드 모두에서 Thread 라우팅을 맞게 만들었다.
- `steer`도 reply 도구로는 맞게 라우팅되었다. 모델 호출 수는 적다 (Q3a 4회, Q3b 6회). 다만 답 entry 공유가 생기므로 답 entry를 라우팅에 쓰면 안 된다.
- 설계 규칙: Thread 응답은 답 entry나 마지막 assistant 텍스트가 아니라 host가 기록하는 reply 호출에서 가져온다.

## 한계

- faux provider 한 번씩 실행. 반복하지 않아 타이밍 변동을 확인하지 못했다.
- 500 ms wait로 주 세션을 바쁘게 만든 것은 가정이다. 실제 provider 지연과 다르다.
- 두 trigger의 도착 간격을 제어하지 않았다. Q4의 "묶이지 않음"은 이 실행의 타이밍 결과다.
- 모델 호출 수는 faux 스크립트에 따른 값이라 실제 비용을 말하지 않는다.
- Q3a의 답 공유(두 Thread가 entry 27을 받음)는 알려진 결함 F4(steer가 서로 다른 Thread의 입력을 합침)와 같은 증상이다. 이 spike는 F4의 원인을 분석하지 않았다.
- `e2.ts`는 `node`로 타입 제거만 되었다. 타입 검사는 하지 않았고, LSP 진단은 시간 초과로 결과를 얻지 못했다.
