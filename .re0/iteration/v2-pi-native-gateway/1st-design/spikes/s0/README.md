# S0 스파이크 요약

기준: pi-durable 1.5.0, Node 24.18, faux provider, MemoryStorage(e3만 SQLite). 실험 6개(e1~e6)를 돌렸고, 독립 검증 [review.md](review.md)에서 전부 PASS를 받았다. 결과 파일 6개가 모두 있어 빠진 입력은 없다. 이 문서는 요약이고, 인용 줄과 한계는 각 결과 파일에 있다.

| 실험 | 주제 | review.md 판정 | 결과 |
| --- | --- | --- | --- |
| E1 | core 명령을 Durable tool로 노출 | PASS | [e1-result.md](e1-result.md) |
| E2 | 주 세션이 바쁠 때 입력 묶기 | PASS | [e2-result.md](e2-result.md) |
| E3 | 저장소 오류 뒤 reopen | PASS | [e3-result.md](e3-result.md) |
| E4 | agent-messenger 갭 | PASS | [e4-result.md](e4-result.md) |
| E5 | 저장소 수준 삭제 | PASS | [e5-result.md](e5-result.md) |
| E6 | Chord facet과 hot reload | PASS | [e6-result.md](e6-result.md) |

review.md는 e1, e2, e3, e6을 다시 실행해 출력이 같음을 확인했고, e4와 e5는 인용한 file:symbol 7건씩을 grep으로 확인했다. 근거가 약하다고 표시된 서술은 둘이며 둘 다 e4다: Discord `thread_id` body 필드가 무시된다는 추정, dori 관련 서술 전반. 두 곳 모두 e4가 스스로 미확인이라고 적었다.

## E1: core 명령을 Durable tool로 노출

**질문.** Main Session의 Durable tool 안에서 Ticket task, task doc, `Conversation.submit(tx, draft)`를 한 commit으로 처리할 수 있는가. tool 밖의 host 코드도 같은 효과를 내는가. 같은 triggerId의 반복 호출에서 Ticket이 하나만 남는가.

**판정.** PASS. 결과: [e1-result.md](e1-result.md), 스크립트: [e1.ts](e1.ts).

**결론.** 한 commit에서 Ticket task, task doc, Main Session note가 함께 생기고, 중간에 실패를 주입하면 셋 다 롤백된다. tool 경로와 host 경로(`root.commit`)가 같은 본문 `createTicketIn(tx, ...)`을 공유할 수 있다. 같은 triggerId로 tool, host, 재호출을 해도 task는 1개였다. 다만 중복 검사가 `submit` 앞에서 끝나서 `requestId` 기반 중복 방지는 확인하지 못했다. Main Session run은 Ticket이 `sleeping`인 채로 2ms 만에 끝났다.

## E2: 주 세션이 바쁠 때 입력 묶기

**질문.** Main Session이 실행 중일 때 Thread A, B의 trigger가 연달아 들어오면 `steer`와 `followUp`에서 각각 run 수, 답 entry, Thread별 응답이 어떻게 되는가.

**판정.** PASS. 결과: [e2-result.md](e2-result.md), 스크립트: [e2.ts](e2.ts).

**결론.** `steer` + `reply` 도구 조합에서는 두 Thread가 답 entry 하나(answer 27)를 공유했다. `followUp`은 trigger마다 답 entry를 따로 만들었다(20/23, 24/31). `reply({ threadKey, text })` 호출 기록은 두 모드 모두에서 Thread별로 정확했다. 그러니 Thread 응답의 근거는 답 entry나 마지막 assistant 텍스트가 아니라 host가 기록한 reply 호출이어야 한다. 두 trigger가 한 request에 같이 보이는 경우는 이 실행에서 없었고, 도착 간격은 제어하지 않았으므로 "항상 묶인다"는 가정은 쓰지 않는다.

## E3: 저장소 오류 뒤 reopen

**질문.** commit 하나가 I/O 오류로 거부되면 `harness.closed`와 `onReport`는 무엇을 받는가. 같은 파일을 다시 열고 `resume()`하면 task가 끝까지 가는가. 같은 `requestId`로 다시 내면 dedupe되는가.

**판정.** PASS. 결과: [e3-result.md](e3-result.md), 스크립트: [e3.ts](e3.ts).

**결론.** `harness.closed`는 `{"kind":"failed","error":...}`로 settle하고 `onReport`는 `storage_failed`를 한 번 받는다. 같은 파일, 같은 registry와 models로 `Harness.open`, `root()`, `resume()`을 부르면 Sleepy task가 `completed`(steps 4)로 끝난다. 같은 `requestId` 재제출은 같은 submission id(8)를 받고 모델 호출 수는 늘지 않는다. 실패한 commit이 적용됐는지(Q4)는 확정하지 못했다. reopen 직후 상태가 mode에 따라 `sleeping`/`pending`으로 갈렸고, 그 원인은 확인하지 않았다.

## E4: agent-messenger 갭

**질문.** Pivot 메신저 plugin 계약의 여섯 기능(수신, 스레드 생성, 스레드 게시, 커서 이력, 재연결 backfill, Health 상태)이 agent-messenger의 discordbot, slackbot 모드에 있는가. 없으면 plugin이 어떻게 채우는가.

**판정.** PASS(미확인 두 건은 결과 파일이 표시). 결과: [e4-result.md](e4-result.md). 코드 읽기만 했고 스크립트는 없다.

**결론.** 설치본 2.34.0 기준으로 갭이 있다. Discord는 메시지에서 스레드 만들기(`createThread`는 독립 스레드만), before/after 커서(`getMessages`는 `limit`만)가 없다. Slack은 `getConversationHistory`에 `oldest`/`latest`가 없다. 두 플랫폼 모두 재연결 때 놓친 메시지를 재생하지 않고 `connected`/`disconnected`/`error` 이벤트만 낸다. 그래서 plugin이 얇은 REST 헬퍼, 채널별 마지막 ID/ts 커서 저장, 이벤트에서 Health 항목으로의 변환을 맡는다. 패키지는 `exports`로 import하면 Node에서 되지만 `src/` 직접 import는 Node에서 깨진다.

## E5: 저장소 수준 삭제

**질문.** "Durable에는 conversation, entry, task를 삭제할 API가 없다"는 로드맵의 진술이 1.5.0에서 맞는가. 저장소 행을 직접 지워도 안전한가.

**판정.** PASS. 결과: [e5-result.md](e5-result.md). 코드 읽기만 했고 스크립트는 없다.

**결론.** 진술은 맞다. `Storage` 인터페이스에 삭제 메서드가 없고, 쓰기 종류도 insert-only 또는 upsert뿐이며, document만 `retireDoc`으로 논리적 폐기가 된다. 행을 직접 지우면 fork 조상 읽기, compaction head 마커, 생성 순서 스캔(`record_ids`), 소유 참조가 조용히 깨질 수 있다. 실제 DB에서 깨지는지는 돌려 보지 않았다. 지금 안전한 물리적 회수는 세션 DB 파일 단위 아카이브뿐이다.

## E6: Chord facet과 hot reload

**질문.** 한 프로세스의 Chord host가 plugin facet을 로드해 Pivot plugin registry와 Durable extension에 기여할 수 있는가. Harness가 열린 채로 교체하면 실행 중 호출은 v1로 끝나고 다음 호출은 v2를 쓰는가.

**판정.** PASS. 결과: [e6-result.md](e6-result.md), 스크립트: [e6.ts](e6.ts), plugin 샘플: [e6-plugins/](e6-plugins/).

**결론.** 가능하다. `chord/next`의 `createHost`, `defineRegistry`, `defineFacet`과 pi-durable의 `registryReader`로 두 registry가 한 번의 reload에 함께 바뀌었다. 실행 중이던 v1 호출은 v1 출력으로 끝났고, 같은 run의 다음 호출부터 v2였다. 깨진 v3는 그 plugin만 거부되고 v2가 남았으며, 제거하면 두 registry에서 함께 빠졌다. 문서의 `durableRegistry`는 코드에 없어서 `compose`를 직접 써야 했고, 루트 `@earendil-works/chord`의 registry view를 `registryReader`에 넣으면 던지지 않고 `undefined` snapshot을 준다. plain `createRegistry()`의 `install()`로도 같은 교체 의미가 나온다. 대비책이 된다.

## S1a에 주는 영향

| # | 결과 | S1a 설계 결과 | 근거 |
| --- | --- | --- | --- |
| 1 | `createTicket`은 한 commit으로 묶인다 | tool 경로와 host 경로가 같은 `createTicketIn(tx, ...)` 본문을 부른다. Ticket task, task doc, Main Session note는 한 commit에 둔다 | E1 Q1, Q2 |
| 2 | 중복 검사 위치가 중요하다 | ticketId 중복 검사는 `Conversation.submit(tx, draft)` 앞에서 같은 tx의 `scanTasks`/doc 읽기로 한다. `requestId` dedup은 `createTicket` 멱등성의 근거로 쓰지 않는다 | E1 Q3 |
| 3 | Ticket은 run과 독립이다 | Main Session turn은 Ticket이 `sleeping`이어도 끝난다. Ticket 상태는 run 종료와 별도로 추적한다 | E1 Q4 |
| 4 | `steer`는 Thread를 섞는다 | trigger는 `whenBusy: "followUp"`으로 submit한다 | E2 Q2, Q3a |
| 5 | 답 entry는 라우팅 근거가 못 된다 | Thread로 나가는 응답은 `reply({ threadKey, text })` 도구 호출을 host가 기록한 것에서만 만든다. 마지막 assistant 텍스트나 답 entry로 Thread를 고르지 않는다 | E2 Q3a, Q3b |
| 6 | 입력 묶음은 보장되지 않는다 | Main Session이 두 trigger를 한 request에서 본다고 가정하지 않는다 | E2 결론 4 |
| 7 | 저장소 실패는 reopen으로 복구된다 | host 루프를 `h.closed`가 `kind === "failed"`일 때 같은 파일, 같은 registry와 models로 `Harness.open`, `root()`, `h.resume()`, 입력은 같은 `requestId`로 재제출하는 모양으로 짠다. 실제 kill 검증은 S2다 | E3 Q1~Q3 |
| 8 | 실패 commit 적용 여부는 모른다 | reopen 직후 상태가 `sleeping`/`pending`으로 갈릴 수 있다고 보고, 복구 코드가 reopen 직후의 task 상태 하나에 의존하지 않게 한다 | E3 Q4 |
| 9 | plugin 등록은 Chord v2로 간다 | core facet이 `PivotPlugins`, `DurableExtensions` 두 token을 `serve`하고, plugin facet이 `self.contribute`로 기여하며, Main Session Harness는 `registryReader`로 `DurableExtensions`를 받는다. ADR 0006을 뒤집을 근거는 없다 | E6 결론 1~5 |
| 10 | 직접 써야 할 것 | `DurableExtensions`의 `compose`(`durableRegistry`는 없다), `PivotPlugins`의 `start` 호출 시점과 중복 이름 정책 | E6 결론 6 |
| 11 | API 혼용 금지 | Pivot 코드는 `@earendil-works/chord/next`만 쓴다. 루트 API 값을 `registryReader`에 넣지 않는다 | E6 결론 6 |
| 12 | 교체 지점을 좁게 둔다 | Pivot 코드가 token 두 개와 `registryReader` 호출에만 닿게 해서, 문제가 생기면 registry 생성부만 `createRegistry()` + 이름 Map으로 바꿀 수 있게 한다 | E6 결론 7 |
| 13 | facet 클로저는 reload마다 새로 만들어진다 | 오래 사는 상태는 plugin 밖(core, Durable 문서)에 둔다. reload 전에 잡아 둔 함수는 옛 버전 그대로다 | E6 결론 3 |
| 14 | 디스크 편집 경로는 미검증 | `createPlugins`의 esbuild 빌드 경로와 실제 파일 편집 reload는 S0에서 못 돌렸다(`esbuild`가 없음). hot reload 검증은 S1b로 두되, S1a에서 plugin을 별도 패키지 파일로 두는 구조를 먼저 확인한다 | E6 한계 |
| 15 | Discord 메시지에서 스레드 만들기 | S1a의 `openThread`는 패키지 `createThread`로 안 된다. plugin 안의 얇은 REST 헬퍼가 `POST /channels/{id}/messages/{messageId}/threads`를 부른다 | E4 표 2행 |
| 16 | Discord 스레드에 게시 | 스레드 ID를 `channelId` 자리에 넘긴다. `thread_id` 옵션은 쓰지 않는다(추정이지만 위험한 쪽을 피한다) | E4 표 3행 |
| 17 | Discord 이력과 부모 | `threadContext`는 `GET /channels/{id}/messages?before=&after=`를 직접 호출한다. 스레드의 부모는 `getChannel`의 `parent_id`로 조회하고 캐시한다 | E4 표 1, 4행 |
| 18 | 재연결 backfill는 plugin 몫 | 패키지는 재생하지 않는다. S1a는 Health 항목만 만들고, 커서 저장소와 catch-up은 S2에서 같은 헬퍼 위에 얹는다. 헬퍼 설계 때 마지막 ID 커서를 둘 자리를 남긴다 | E4 표 5, 6행 |
| 19 | 패키지 import | `agent-messenger`는 버전을 고정(확인한 설치본은 2.34.0)하고 `exports`(`agent-messenger/discordbot`)로 import한다. `src/` 경로는 Node에서 깨진다 | E4 |
| 20 | S1a에 삭제 설계는 없다 | core 슬롯에 삭제 명령을 넣지 않는다. 보존은 S9에서 "Pivot 인덱스에서 가리기 + 세션 파일 아카이브"로 시작한다 | E5 |

## 문서 반영 제안

아래는 제안일 뿐 적용하지 않았다. 형식은 "파일: 현재 문구 -> 제안 문구"다. 파일 경로는 저장소 루트 기준이고 영어 원문 그대로 인용한다.

링크: [roadmap](../../../../../../docs/roadmap.md), [overview](../../../../../../docs/architecture/overview.md), [ADR 0004](../../../../../../docs/adr/0004-deterministic-ticket-ids.md), [ADR 0005](../../../../../../docs/adr/0005-tickets-link-to-threads-structurally.md), [ADR 0006](../../../../../../docs/adr/0006-plugins-are-chord-facets-behind-a-plugin-sdk.md).

### docs/roadmap.md

1. Open items, S0 줄.
   - 현재: `**S0 experiments:** submit batching during a turn; reopening after a storage error; exposing core commands as Durable extension tools; filling agent-messenger gaps inside the plugin (Discord: thread from a message, history cursors; Slack: `oldest`); a storage-level approach for retention.`
   - 제안: `**S0 experiments:** done; six spikes passed review (see `.re0/iteration/v2-pi-native-gateway/1st-design/spikes/s0/README.md`). Still unconfirmed: whether a repeated `requestId` alone prevents a duplicate `createTicket`; the timing at which two busy-time triggers share a request; whether a failed commit was applied after reopen; the esbuild plugin build path (`createPlugins`) and real file-edit reload; agent-messenger versions after 2.34.0; whether the Discord listener exposes a connection-state getter.`

2. Deferred, S9 줄.
   - 현재: `Durable has no API to delete conversations, entries, or tasks.`
   - 제안: `Confirmed against pi-durable 1.5.0 (S0 E5): `Storage` has no delete method and only documents can be retired (`retireDoc`). Deleting rows directly would break fork ancestry reads, compaction head markers, creation-order scans, and ownership references. Start from hiding records in the Pivot index and archiving whole session files; ask upstream for a delete API. Check the CHANGELOG again when S9 starts.`

3. Slice table, S1a 행, Core 열.
   - 현재: `core tools as a Durable extension, non-blocking Main Session turns, telemetry`
   - 제안: `core tools as a Durable extension (tool and host paths share one commit body; duplicate check runs before `Conversation.submit`), non-blocking Main Session turns (triggers submitted with `whenBusy: "followUp"`; replies go through a `reply` tool), telemetry`

4. Slice table, S1a 행, Plugins 열.
   - 현재: `messenger (Discord: receive, reply, open Ticket thread, earlier messages, Health entry) ... plugin registry on Chord`
   - 제안: `messenger (Discord: receive, reply, open Ticket thread and read earlier messages through thin REST helpers inside the plugin, Health entry from connection events) ... plugin registry on Chord v2 (`@earendil-works/chord/next`, two tokens, `registryReader`)`

5. Slice table, S2 행, Plugins 열.
   - 현재: `history catch-up, launchd setup`
   - 제안: `history catch-up (the plugin keeps per-channel and per-thread cursors; agent-messenger does not replay missed messages), launchd setup`

### docs/architecture/overview.md

6. Modules and seams 표, Messenger plugin 행, Seam 열.
   - 현재: `Discord, Slack (via a pinned `agent-messenger`), fake`
   - 제안: `Discord, Slack (via a pinned `agent-messenger`, 2.34.0 checked; gaps are filled by thin REST helpers inside the plugin: Discord thread from a message and history cursors, Slack `oldest`), fake`

7. Modules and seams 표 아래 문장.
   - 현재: `The core tools the Main Session and Executors call are a thin Durable extension over the core.`
   - 제안: `The core tools the Main Session and Executors call are a thin Durable extension over the core; the same commit body also serves host code. Replies to people go through the `reply` tool, not the Main Session's answer text, because concurrent Threads can share one answer entry.`

8. Recovery 문단.
   - 현재: `**Recovery.** launchd restarts Pivot; Durable checkpoints, fixed request IDs, and Source history catch-up continue the work.`
   - 제안: `**Recovery.** launchd restarts Pivot; Durable checkpoints, fixed request IDs, and Source history catch-up continue the work. When storage fails, `Harness.closed` settles as `failed`; the host reopens the same file, calls `resume()`, and resubmits with the same `requestId`, which returns the same submission.`

### docs/adr/

9. ADR 0006, Consequences 첫 항목.
   - 현재: `This is Pivot's direct use of Chord (host, facet, registry, `durableRegistry` for Durable extensions); other Chord use is indirect through Durable.`
   - 제안: `This is Pivot's direct use of Chord v2 (`@earendil-works/chord/next`: host, facet, registry tokens); Durable extensions are collected by a Pivot-written `compose` and read through `registryReader`, because `durableRegistry` does not exist in pi-durable 1.5.0. Root-API registry views must not be passed to `registryReader`. Other Chord use is indirect through Durable.`

10. ADR 0006, Consequences 세 번째 항목.
    - 현재: `Plugin registration is built on Chord from slice S1a, and hot reload is verified in S1b.`
    - 제안: `Plugin registration is built on Chord from slice S1a. An in-process swap was verified in S0 (a running v1 tool call finishes as v1, the next call uses v2, a broken plugin is rejected and the previous version stays); the esbuild build path and real file-edit reload are verified in S1b.`

11. ADR 0005, Consequences 두 번째 항목.
    - 현재: `opening a Ticket thread (optional)`
    - 제안: `opening a Ticket thread (optional; on Discord this needs a direct REST call because `agent-messenger` can only create a standalone thread, on Slack it is a first reply with `thread_ts`)`

12. ADR 0004, Consequences에 항목 추가.
    - 현재: (해당 항목 없음)
    - 제안: `- `createTicket` checks for an existing ticketId inside the same commit and before `Conversation.submit`; the duplicate check does not rely on `requestId` deduplication.`
