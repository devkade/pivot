# E4 결과: agent-messenger 봇 모드의 메신저 기능 갭 (Discord·Slack)

## 질문

Pivot 메신저 플러그인 계약의 여섯 기능이 agent-messenger의 discordbot, slackbot 모드에 있는지 확인하고, 없으면 플러그인이 어떻게 채울지 정한다.

여섯 기능은 다음과 같다.

1. 메시지와 스레드 메시지 수신 (ID, 작성자, 스레드/부모 ID 포함)
2. 메시지에서 스레드 생성 (`openThread`)
3. 스레드에 게시 (`send`)
4. 커서(before/after/oldest)로 이력 읽기 (`threadContext`, recovery catch-up)
5. 재연결 후 backfill
6. Health용 연결 상태

계약 출처는 `docs/adr/0005-tickets-link-to-threads-structurally.md`의 Consequences와 `docs/architecture/overview.md`의 "Modules and seams" 표다.

## 방법

- 읽기만 했다. 쓰는 파일은 이 문서 하나다.
- 패키지는 `/Users/devkade/.bun/install/global/node_modules/agent-messenger`를 읽었다. 설치 버전은 2.34.0이다.
- npm 최신 버전은 이번 검증에서 확인하지 못했다. 설치본 2.34.0만 확인했다.
- 소스는 `src/platforms/discordbot/{client,listener,types}.ts`, `src/platforms/slackbot/{client,listener,types}.ts`를 읽었다. dori의 `discord-inbound.ts`, `discord-reply.ts`는 이번 검증에서 읽지 못했다. dori 관련 서술은 모두 미확인이다.
- 토큰이나 설정 파일(`~/.dori/config.json`, `auth.json`, `.env`)은 읽지 않았다.
- 인용 경로는 agent-messenger 패키지 루트 기준이다. 각 심볼은 마지막 단계에서 grep으로 다시 확인했다.

## 관찰

### 패키지 형태

- `package.json`의 `exports`는 `./discordbot`, `./slack` 등을 `dist/src/platforms/<name>/index.js`로 연결한다. `"type": "module"`이다. 빌드 산출물 `dist/src/platforms/discordbot/`에 `.js`와 `.d.ts`가 있다.
- `src/*.ts`는 소스일 뿐이다. Node 24는 `exports`를 따라 `dist/*.js`를 바로 import할 수 있다.
- dori의 `discord-reply.ts`가 `src/platforms/discordbot/client.ts`를 직접 import하는지는 확인하지 못했다. 이 경로는 Bun 전용이다. Node는 node_modules 안의 `.ts`를 타입 스트리핑하지 않으므로 src/ 경로 import는 Node에서 실패한다.
- npm 최신 버전과 2.40.0 내용은 확인하지 못했다. 미확인이다.

### Discord 봇 모드

- `src/platforms/discordbot/client.ts:DiscordBotClient` 클래스다.
- `src/platforms/discordbot/client.ts:getMessages` (267-269)는 URL을 `/channels/${channelId}/messages?limit=${limit}` 하나로만 만든다. `before`, `after`, `around` 인자가 없다. 이전 기록의 버그가 설치본 2.34.0에서 맞다. 이전 수정(before 커서를 내부 request에 넘기기)은 2.34.0에 없다. 2.40.0에 반영됐는지는 확인하지 못했다.
- `src/platforms/discordbot/client.ts:createThread` (340-352)는 `POST /channels/${channelId}/threads`를 호출한다. 채널에 독립 스레드를 만든다. 메시지를 기준으로 스레드를 만드는 엔드포인트(`/messages/{id}/threads`)는 이 파일에서 찾지 못했다.
- `src/platforms/discordbot/client.ts:sendMessage` (252-265)는 `options.thread_id`를 body에 넣는다 (258-259). Discord REST에서 스레드는 채널 ID로 지정한다. 따라서 스레드에 게시하려면 `channelId`에 스레드 ID를 넣어야 한다. `thread_id` body 필드는 효과가 없을 가능성이 높다. 이 판단은 Discord API 지식에 근거한 추정이며 코드로는 검증하지 못했다. `reply_to`는 `message_reference`로 들어간다 (262).
- `src/platforms/discordbot/client.ts:getChannel` (248)는 채널 객체를 준다. `src/platforms/discordbot/types.ts:DiscordChannel`의 `parent_id`로 스레드의 부모를 알 수 있다. dori의 `discord-inbound.ts`가 `inOwnerChannel`에서 이 방식을 쓰는지는 미확인이다.
- `src/platforms/discordbot/types.ts:DiscordGatewayMessageCreateEvent`는 `id`, `channel_id`, `author`, `message_reference`를 준다. 스레드 여부와 부모 ID는 이벤트에 없다. 조회가 필요하다.
- `src/platforms/discordbot/listener.ts:DiscordBotListener`는 READY 때 `connected`(user, sessionId)를 낸다. `disconnected`와 `error`도 낸다. 재연결은 지수 backoff로 하고 (`reconnectAttempts`, 재연결 타이머), `resume_gateway_url`을 쓴다. 끊긴 동안 놓친 메시지를 다시 보내 주는 기능은 없다.
- dori의 backfill 방식(`discord-inbound.ts`의 `addMissedOwnerMessages`)은 미확인이다. 기준 시각은 마지막 끊김 이전 2분이고, 최대 6시간 전까지 본다. 이 helper의 정의는 이번 읽기 범위 밖이다.

### Slack 봇 모드

- `src/platforms/slackbot/client.ts:SlackBotClient` 클래스다.
- `src/platforms/slackbot/client.ts:postMessage` (106-141)는 `chat.postMessage`를 부르고 `options.thread_ts`를 받는다 (110, 122). 반환값은 `ts`, `thread_ts`다.
- Slack에는 "스레드 생성" API가 없다. `thread_ts`를 원글의 `ts`로 지정해 답글을 달면 스레드가 생긴다. 따라서 `openThread`는 원글 `ts`를 `thread_ts`로 넣은 `postMessage`로 구현한다.
- `src/platforms/slackbot/client.ts:getConversationHistory` (142-183)는 옵션이 `{limit, cursor}`뿐이다. `oldest`와 `latest`가 없다. 따라서 이 함수로는 시점 기준 catch-up을 할 수 없다.
- `src/platforms/slackbot/client.ts:getMessage` (184-)는 `conversations.history`를 `oldest=ts, limit=1`로 호출한다 (186-190). 단건 확인용이다. 이력 읽기에는 쓸 수 없다.
- `src/platforms/slackbot/client.ts:getThreadReplies` (445-)는 `conversations.replies`를 `{limit, cursor}`로 호출한다 (451-455). 스레드 `threadContext`에 쓸 수 있다. `oldest` 옵션은 없다.
- `src/platforms/slackbot/listener.ts:SlackBotListener`는 Socket Mode를 쓴다. `hello` 엔벨로프에서 `connected`(app_id, num_connections)를 낸다 (185-191). `disconnect` 엔벨로프는 재연결 신호로 처리한다 (196-210). 재연결은 backoff로 한다 (`reconnectAttempts`, 재연결 타이머). `disconnected`(150)와 `error`(157, 162)도 낸다.
- `src/platforms/slackbot/types.ts:SlackSocketModeMessageEvent` (324-)에는 `channel`, `user`, `ts`, `thread_ts`(333), `bot_id`, `subtype`, `edited`가 있다. 스레드 부모 키는 `thread_ts`다.
- `src/platforms/slackbot/listener.ts`는 `emitter.emit(event.type, args)`로 `message` 이벤트를 낸다 (251). 끊긴 동안 놓친 메시지를 다시 보내 주는 기능은 없다.
- `src/platforms/slackbot/client.ts:appsConnectionsOpen` (594)는 app 토큰으로 Socket Mode URL을 받는다. 토큰 값은 보지 않았다.

## 결론

| 능력 | Discord 봇 | Slack 봇 | Pivot 플러그인에서 채울 방법 |
|---|---|---|---|
| 1. 수신, ID, 작성자, 스레드/부모 | 부분 지원. 이벤트에 `channel_id`, `author`, `id`는 있다. 부모는 `getChannel`의 `parent_id`로 조회해야 한다 | 지원. `thread_ts`가 부모 키다 | Discord는 부모를 캐시로 조회한다. Slack은 그대로 쓴다 |
| 2. 메시지에서 스레드 생성 | 미지원. `createThread`는 독립 스레드만 만든다 | 래핑 필요. API는 없고 `postMessage(thread_ts=원글 ts)`로 대체한다 | Discord는 `/messages/{id}/threads`를 직접 호출한다. Slack은 원글 `ts`로 답글을 단다 |
| 3. 스레드에 게시 | 지원. 채널 ID를 스레드 ID로 넘긴다 (`sendMessage`). `thread_id` 옵션은 쓰지 않는다 | 지원. `postMessage`에 `thread_ts`를 넣는다 | Discord는 `channelId`를 스레드 ID로 준다. 답글 연결은 `reply_to`로 한다 |
| 4. 커서 이력 (before/after/oldest) | 미지원. `getMessages`는 `limit`만 받는다 | 부분 지원. `getConversationHistory`는 `cursor`만 받는다. `oldest`/`latest`가 없다. `getThreadReplies`는 `cursor`만 받는다 | Discord는 REST `GET /channels/{id}/messages?before=&after=`를 직접 호출하거나 클라이언트를 패치한다. Slack은 `conversations.history`에 `oldest`를 직접 넘긴다 |
| 5. 재연결 backfill | 이벤트만 있다. 재생은 없다. `connected`, `disconnected`로 감지한다 | 이벤트만 있다. 재생은 없다. `connected`, `disconnected`로 감지한다 | 플러그인이 채널 또는 스레드별 마지막 ID/ts 커서를 저장한다. `connected`마다 4번 기능으로 밀린 구간을 읽는다 |
| 6. Health 연결 상태 | 이벤트만 있다 (`connected`, `disconnected`, `error`). 상태 getter는 이번 읽기에서 찾지 못했다 | 이벤트만 있다 (`connected`, `disconnected`, `error`) | 플러그인이 이벤트를 Health 항목으로 바꾼다. 마지막 이벤트 시각을 함께 기록한다 |

## Pivot에 주는 영향

- **패키지 import.** Pivot은 Node 24에서 `agent-messenger/discordbot`, `agent-messenger/slack`처럼 `exports`로 import한다. 빌드 단계는 필요 없다. 다만 Pivot의 의존성에 패키지를 버전 고정으로 넣어야 한다. 설치본은 2.34.0이다. 최신 버전은 미확인이다. `src/` 경로를 import하면 Node에서 깨진다.
- **Discord 갭 (2, 4).** 메시지 기준 스레드 생성과 before/after 커서는 패키지에 없다. 플러그인은 Discord REST를 직접 호출하는 얇은 헬퍼를 두는 편이 낫다. 같은 봇 토큰을 쓰고, 패키지는 리스너와 기본 전송에만 쓴다. 패키지에 기여하는 방법도 가능하지만 이번 스파이크 범위 밖이다.
- **Slack 갭 (4).** `getConversationHistory`에 `oldest`/`latest`를 넘기는 얇은 래퍼를 쓴다. 스레드 catch-up은 `getThreadReplies`에 `cursor`를 쓴다.
- **재연결 backfill (5).** 패키지는 재생을 하지 않는다. Pivot 플러그인이 커서 저장소를 가진다. 리스너는 `connected` 이벤트를 신호로만 쓴다. dori의 `connected` 기반 backfill 서술은 미확인이다.
- **Health (6).** 플러그인이 `connected`, `disconnected`, `error`를 받아 Health 항목으로 바꾼다. 패키지에 상태 getter가 있는지는 `listener.ts` 전체를 읽지 않았으므로 확정하지 못했다.
- **dori 방식과의 관계.** dori가 Bun 리스너 프로세스로 `src/`를 직접 쓰는지는 미확인이다. Pivot은 Node 프로세스이므로 같은 방식은 쓸 수 없다. 대안은 Bun 리스너 프로세스를 따로 두는 것이다. 이 방식은 IPC가 추가되므로 권장하지 않는다.

## 한계

- 코드 읽기만 했고 실행하지 않았다. 모든 판단은 소스 읽기와 grep에 근거한다.
- Discord 스레드 게시에서 `thread_id` body 필드가 무시된다는 판단은 Discord API 지식에 근거한 추정이다.
- 2.40.0 소스는 보지 않았다. 커서 버그가 2.40.0에서 고쳐졌는지는 알 수 없다.
- `discordbot/listener.ts`와 `slackbot/listener.ts`를 끝까지 읽지 않았다. Health 상태 getter 유무는 확정하지 못했다.
- dori의 `addMissedOwnerMessages` 정의를 읽지 않았다. backfill이 `getMessages`의 한계(최근 100개)를 어떻게 넘는지는 확인하지 못했다.
- `dist/src/platforms/slackbot/index.js` 존재는 디렉터리 목록으로 보았고, 파일 내용은 확인하지 않았다.
- 메시지 삭제 시 `send`가 `gone`을 돌려주는 매핑은 이번 여섯 기능 범위 밖이라 다루지 않았다.
