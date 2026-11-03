# @pivot/plugin-sdk 타입 결정과 근거

- 날짜: 2026-11-03
- 대상: `packages/plugin-sdk/src/*.ts`
- 사용한 근거: review.md가 전부 PASS로 판정한 e1~e6 결과, GLOSSARY.md, `docs/architecture/overview.md`의 "Modules and seams", ADR 0002, 0004, 0005, 0006, 0007, 0008.
- 공통 규칙: 인터페이스에는 용어집의 말(ticketId, threadKey, Report 상태)만 나온다. Durable task id, latch, request id, 문서 배치는 공개 타입에 없다(ADR 0007). `@pivot/core`와 Durable 타입은 import하지 않는다. `npm run check:deps`가 core import를 막는다(ADR 0006).

## 타입별 결정

| 타입/함수 | 결정 | 근거 |
|---|---|---|
| `ThreadKey` | 브랜드된 불투명 문자열. 만드는 `threadKey(value)`는 빈 문자열을 거부한다. core는 동등 비교만 하고 내용을 해석하지 않는다. | ADR 0005 ("Thread keys are opaque", Thread를 만드는 규칙은 Source 플러그인이 정한다). overview 표(Messenger plugin 행: "Thread keys are opaque"). |
| `SourceInstance` | `{ plugin, instance }` 두 필드. 둘 다 재시작 뒤에도 같아야 한다. | ADR 0004: `ticketId = key(source instance, start Trigger id, index)`. 용어집에 인스턴스 표기가 없어 두 이름 필드로 최소화했다(가정). |
| `Trigger` | 불변 필드 `source`, `triggerId`, `threadKeys`(튜플, 첫 원소가 primary), `author`, `text`, `receivedAt`(epoch ms), `raw`. | 용어집 Trigger("one immutable event produced by a Source"). ADR 0005("Thread keys for a message (one or more, the first primary)"). |
| `Trigger.raw` | 플랫폼 원본 데이터(`Record<string, unknown>`). core가 이것을 primary threadKey, text와 함께 Trigger의 entry data로 저장한다. 답장 라우팅은 entry를 읽어서 하지 않는다. | e2 결론 1, 3, 4와 "Pivot에 주는 영향": `steer`는 두 Thread가 한 답 entry를 공유했고(Q3a `"answer":27`이 A, B 모두에 같음), host가 기록한 `reply({threadKey,text})` 호출만 Thread별로 정확했다. 그래서 entry는 입력 기록용으로만 둔다. entry kind 이름(`pivot.trigger`)은 Durable 내부라 SDK에 노출하지 않았다(ADR 0007). |
| `Receive` | `(trigger) => Promise<void>`. 결과가 resolve되면 플러그인이 읽기 커서를 올려도 된다. 같은 Trigger를 두 번 넘겨도 안전하다(core가 `source`+`triggerId`로 dedupe). | overview 표 `start(receive)`. e4 한계/결론 5: 패키지는 재연결 backfill을 하지 않으므로 플러그인이 커서를 저장하고 `connected`마다 밀린 구간을 다시 읽는다 → 중복 전달이 정상 경로다. e1 Q3: 같은 triggerId로 ticket이 하나만 생김(멱등). |
| `MessengerPlugin` | Source(`start`, `threadContext`, `extractReferences?`) + Channel(`send`, `openThread?`) + `health()`. `kind: "messenger"`. | overview 표(Messenger plugin 행). ADR 0005 "The Source plugin contract has five parts". 용어집 Source(읽기)와 Channel(쓰기). |
| `MessengerPlugin.send` | `send(threadKey, text, messageId) → "sent" \| "gone"`. `messageId`는 보낼 메시지마다 고정이라 Recovery 뒤 재시도가 두 번 게시하지 않게 한다. `"gone"`은 Thread가 사라졌음을 뜻한다. | overview 표. 시그니처가 Thread 단위인 것은 e2 결론 3, 영향(답을 Thread에 보내는 근거는 reply 도구 호출이어야 한다)과 맞는다. "gone" 매핑은 e4 한계에 "범위 밖"으로 남아 있어 SDK는 반환값 계약만 정한다. |
| `MessengerPlugin.openThread?` | 선택 메서드. 인자가 `threadKey`가 아니라 시작 `Trigger`와 제목이다. | e4 결론 표 2번: Discord는 메시지 id로 `/messages/{id}/threads`를, Slack은 원글 `ts`로 답글을 달아야 하므로 둘 다 `trigger.raw`에 있는 값이 필요하다. 선택인 이유: ADR 0005("opening a Ticket thread (optional)"). |
| `MessengerPlugin.threadContext` | `(threadKey, { limit? }) → Promise<Trigger[]>`, 오래된 것부터. 개수 상한만 받는다. | ADR 0005(`threadContext`). e4 결론 표 4번: Discord `getMessages`는 `limit`만 받고 before/after가 없다. cursor가 필요하면 플러그인이 플랫폼 REST를 직접 부른다. |
| `MessengerPlugin.extractReferences?` | 선택. Trigger가 명시적으로 가리킨 `ThreadKey[]`를 동기로 돌려준다. | ADR 0005(명시 참조만 Attached Thread가 된다). 반환 타입(ThreadKey[])은 이번 실험으로 검증되지 않았다(가정). |
| `HealthEntry`, `health()` | `{ key, status: ok\|degraded\|down, detail?, updatedAt }`. 플러그인이 pull 방식 `health()`로 자기 항목만 낸다. core가 플러그인 이름으로 key를 네임스페이스한다. Messenger는 필수, 나머지는 선택. | 용어집 Health board("each part ... writing its status into its own entry only"). e4 결론 표 6번: 패키지에는 이벤트만 있으므로 플러그인이 `connected`/`disconnected`/`error`를 내부 상태로 쌓고 마지막 이벤트 시각과 함께 보고한다. pull로 한 이유는 hot reload에서 새 플러그인 객체가 상태를 읽는 시점이 분명해지기 때문이다(e6 결론 3). status 값 집합은 가정이다. |
| `ExecutorPlugin` | `start(assignment, context)`, `deliver(ticketId, input)`, `stop(ticketId)`. `kind: "executor"`. 결과는 `context.core.report`로 돌려준다. | overview 표(Executor plugin 행). ADR 0002(입력은 Router를 거쳐 `deliver`로 들어옴). |
| `Assignment` | `{ ticketId, reason: start\|retry\|resume, brief }`. | 용어집 Assignment("A new one starts when the Ticket is first handed over, retried, or resumed"). `brief`는 시작 시 요청, resume 시 사람의 새 메시지다(가정: 용어집에 필드 목록은 없다). Durable task id는 넣지 않았다(ADR 0004, 0007). |
| `Report`, `ReportState` | `ReportState = "progress" \| "idle" \| "ready" \| "blocked" \| "failed" \| "dropped"`. `Report = { ticketId, state, text }`. | 용어집 Report의 상태 여섯 개와 정확히 같다. `text`만 둔 이유: 필드 목록이 용어집에 없어 최소로 했다(가정). Attention 질문은 아직 별도 필드로 두지 않았다. |
| `PluginContext`, `PluginCore` | 지금은 `core.report(report) → Promise<void>` 하나. core가 `start` 두 번째 인자로 넘긴다. | overview 표("results come back through `core.report`"). `receive`는 Source의 `start` 첫 인자로 따로 받는다(overview `start(receive)`). 설정값, 자격증명은 넣지 않았다: 자격증명은 pi-ai `CredentialStore`로 플러그인이 직접 읽는다(ADR 0008). |
| `SourcePlugin` / `WatchdogPlugin` | `start(receive, context)`만 가진 공통 Source seam. `WatchdogPlugin`은 이를 그대로 확장하고 `kind: "watchdog"`만 다르다. Watchdog은 타이머 Trigger를 `receive`로 낸다. | overview 표 Watchdog 행("Reuses the Source seam", "none new"). 용어집 Watchdog. Watchdog은 Thread 역사를 읽지 않으므로 `threadContext`는 Messenger에만 있다(판단). |
| `PluginHandle`, `StartResult` | `start`가 `void` 또는 `{ stop() }`을 돌려준다. | e6 결론 3: reload 전에 잡아 둔 함수는 계속 옛 버전이다(`start() captured before reload still -> greeter v1 started`). 옛 플러그인이 연 리스너는 facet을 바꿔도 남으므로 core가 명시적으로 멈출 수단이 필요하다. 이 핸들의 사용은 e6이 직접 시험하지는 않았다(추론). |
| `PivotPlugin` | `MessengerPlugin \| ExecutorPlugin \| WatchdogPlugin`을 `kind`로 가르는 유니온. | 요구사항, 용어집 Plugin(slot: Source, Channel, Executor, Watchdog, retention policy). retention policy 슬롯은 이번 SDK 범위 밖이다. |
| `definePivotPlugin` | 객체 여부, `kind`가 세 값 중 하나인지, `name`이 공백 제외 비어 있지 않은 문자열인지를 런타임에 검사하고 같은 객체를 돌려준다. 메서드 존재는 검사하지 않는다(타입 검사가 한다). | ADR 0006: 플러그인은 이름으로 선택된다("selected by name, and only names stored in state"). e6 결론 4: 깨진 plugin은 그 plugin만 거부되므로 정의 단계에서 일찍 실패하는 것이 맞다. |
| `PivotPluginContribution`, `contributePivotPlugin` | Chord facet이 core의 플러그인 table에 기여하는 값 모양을 `Record<이름, 플러그인>`으로 고정한다. 이 SDK는 Chord를 import하지 않는다. | e6 결론 1과 "S1a 등록 권고": core facet이 `PivotPlugins` token을 `serve`하고 plugin facet이 `self.contribute`로 `Record<이름, {start}>`를 기여한다. Chord token과 facet은 core와 plugin 패키지 쪽 일이므로 SDK에는 값 모양만 둔다(ADR 0006, check:deps). e6에서 Durable extension(도구) 기여는 plugin이 함께 낼 수 있음이 확인됐지만, 요구사항이 "e6이 필요함을 보이지 않으면 Durable 타입을 공개 면에 넣지 않는다"여서 SDK에는 넣지 않았다. |

## 이번 SDK가 정하지 않은 것

- Chord token 정의, `compose`(문서의 `durableRegistry`는 코드에 없음), 중복 이름 정책은 S1a의 core 쪽 일이다(e6 결론 6).
- e6의 한계: 파일 복사와 `?rev=N` 방식으로만 reload를 확인했고 `createPlugins`의 esbuild 경로는 돌려 보지 못했다. SDK 모양은 이 경로에 의존하지 않지만 S1a 전에 별도 확인이 필요하다.
- Attention 질문, `Report`의 추가 필드, 사람 이름 같은 `Author` 세부 필드, `HealthStatus` 값 집합은 용어집에 필드 정의가 없어 최소 형태로 두었다. 실제 messenger/executor 구현에서 필요가 드러나면 확장한다.
- e1~e3(core 안의 Durable 동작: createTicket 원자성, 저장소 오류 뒤 재개)은 core 구현 결정이며 SDK 공개 타입에는 영향을 주지 않았다. 다만 `Receive`의 중복 전달 허용은 e1 Q3의 멱등 결과와 e3 Q3의 재제출 dedupe를 전제로 한다.
- e5(보존 정책)는 retention policy 슬롯에 관한 것이라 이번 SDK에 반영하지 않았다.
