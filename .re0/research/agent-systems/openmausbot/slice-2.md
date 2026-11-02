# OpenMausBot slice 2 — state-ownership-persistence

고정 SHA `7e28ea4174e1bd8e23175293862f011c469eb453`의 체크아웃에서 상태 소유권과 영속화만 읽었습니다. 근거는 소스와 테스트 파일이며, 테스트는 읽기만 했고 실행하지 않았습니다. 인용 링크는 모두 이 SHA의 blob 링크입니다.

## 책임 지도와 핵심 소유권

- 데이터 루트: `DATA_DIR`은 `OMB_DATA_DIR`이 있으면 그 값, 없으면 `~/.openmausbot`입니다 ([server/config.ts `DATA_DIR`](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/server/config.ts#L747-L748)).
- 봇과 그룹 레지스트리: `bots.json`, `groups.json` 경로를 `Store`가 정의합니다 ([server/store.ts `BOTS_FILE`](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/server/store.ts#L193-L196)). 프로세스 안에서는 `Store.bots`, `Store.groups` 배열이 원본 역할을 합니다 ([server/store.ts `Store`](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/server/store.ts#L302-L314)).
- 스레드 메시지와 활성 리프: `messages.db`(SQLite, WAL)의 `messages`와 `thread_state` 테이블이 소유합니다 ([server/message-db.ts `open`](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/server/message-db.ts#L27-L60)).
- 후속 메시지, 명령 영수증, 알림: `chat_followups`, `command_receipts`, `notification_log`가 같은 `messages.db` 안에 있습니다 ([server/message-db.ts 스키마](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/server/message-db.ts#L61-L97)).
- 메모리 검색: `memory_files`와 FTS 테이블도 같은 DB입니다 ([server/message-db.ts `ensureMemoryIndex`](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/server/message-db.ts#L100-L110)).
- 런타임 assignment와 inbox: 별도 SQLite 파일이며 `assignments`, `assignment_events`, `inbox` 테이블을 가집니다 ([server/runtime/store.ts 스키마](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/server/runtime/store.ts#L109-L141)).
- 로그인 자격 정보: 암호화된 `LOGINS_FILE`과 0600 키 파일 `LOGINS_KEY_FILE`이 같은 `dataDir`에 놓입니다 ([server/login-store.ts `LoginStore`](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/server/login-store.ts#L109-L113)).
- 봇별 작업공간 파일: `MEMORY.md`는 `workspaceDir(botId)` 아래 파일로 씁니다 ([server/workspace.ts](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/server/workspace.ts#L184)).
- 프로세스 메모리 전용: `Store.listeners`와 `Store.legacyActivities`는 디스크에 쓰지 않습니다 ([server/store.ts](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/server/store.ts#L311-L314)).

## 실제 호출 흐름

1. 봇 변경 저장: `Store` 생성자가 `bots.json`을 읽고([store.ts#L335-L340](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/server/store.ts#L335-L340)), 변경 시 `commitBotChange`([store.ts#L701-L702](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/server/store.ts#L701-L702))가 `saveBots`를 부릅니다. `saveBots`는 `busy`, `activity`를 뺀 뒤 `writeFileAtomicIfChanged`로 씁니다([store.ts#L709-L714](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/server/store.ts#L709-L714)). 원자적 쓰기는 temp 파일, fsync, rename 순서입니다([server/atomic.ts `writeFileAtomic`](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/server/atomic.ts#L51-L60)). `commitRegistryChange` 본문은 읽지 않았습니다.
2. 메시지 추가: `appendMessage`가 `transaction` 안에서 `insertMessage`를 부르고 활성 리프를 갱신합니다([server/message-db.ts `appendMessage`](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/server/message-db.ts#L479-L484)). `insertMessage`는 `messages` 테이블에 `UPSERT_MESSAGE`로 씁니다([server/message-db.ts `insertMessage`](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/server/message-db.ts#L455-L459)). `UPSERT_MESSAGE`의 정의는 읽지 않았습니다.
3. 스레드 읽기와 레거시 가져오기: `readThread`는 `messages`에 행이 없으면 `importLegacy`를 부릅니다([server/message-db.ts `readThread`](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/server/message-db.ts#L387-L398)). `importLegacy`는 `messages-<threadId>.json`을 `BEGIN`/`COMMIT`으로 넣고 원본을 `.imported`로 바꿉니다([server/message-db.ts `importLegacy`](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/server/message-db.ts#L420-L453)). 레거시 파일 경로는 `messagesFile`입니다([server/store.ts `messagesFile`](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/server/store.ts#L206)).
4. 런타임 assignment 열기: 런타임 저장소는 `memory` 플래그가 아니면 WAL을 켜고 `SCHEMA`를 실행합니다([server/runtime/store.ts `open`](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/server/runtime/store.ts#L203-L207)). 이 저장소를 호출하는 상위 경로는 추적하지 않았습니다.
5. 로그인 자격 저장: `key(create)`가 키 파일을 읽거나 새로 만들고([server/login-store.ts `key`](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/server/login-store.ts#L115-L125)), 암호화된 본문을 `writeFileAtomic`으로 씁니다([server/login-store.ts](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/server/login-store.ts#L153)).

## 근거 기반 발견

1. 봇과 그룹의 원본은 메모리 배열과 JSON 파일 두 곳에 있고, 저장은 파일 전체를 다시 씁니다. 근거: [store.ts#L331-L345](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/server/store.ts#L331-L345), [store.ts#L709-L723](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/server/store.ts#L709-L723). 한계: 파일 크기에 따른 비용은 측정하지 않았습니다.
2. 실행 중 상태인 `busy`와 `activity`는 저장 시 제거되고, 로드 시 `idle`로 되돌아갑니다. 근거: [store.ts#L711](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/server/store.ts#L711), [store.ts#L351-L354](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/server/store.ts#L351-L354). 이 값은 디스크에 남지 않는 것으로 읽힙니다. 한계: 재시작 후 UI 동작은 확인하지 않았습니다.
3. 대화 메시지의 원본은 `messages.db`입니다. 레거시 JSON은 해당 스레드를 처음 읽을 때 한 번 가져옵니다. 근거: [message-db.ts#L27-L37](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/server/message-db.ts#L27-L37), [message-db.ts#L420-L453](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/server/message-db.ts#L420-L453). 한계: 이름 변경 실패는 빈 `catch`로 무시됩니다.
4. 트랜잭션은 `messages.db` 안에서만 쓰입니다. `bots.json`과 `messages.db`를 한 트랜잭션으로 묶는 경로는 inspected paths에서 확인되지 않음. 근거: [message-db.ts#L462-L477](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/server/message-db.ts#L462-L477). 한계: 호출자 전체를 읽지 않았습니다.
5. 스키마 변경은 `CREATE ... IF NOT EXISTS`와 `PRAGMA table_info` 검사에 따른 `ALTER`로 이루어집니다. 근거: [message-db.ts#L93-L94](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/server/message-db.ts#L93-L94). inspected paths에서 버전 테이블은 확인되지 않음. 한계: 이 방식의 실패 복구는 확인하지 않았습니다.
6. 로그인 키는 암호문과 같은 `dataDir`에 0600으로 저장됩니다. 근거: [login-store.ts#L115-L125](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/server/login-store.ts#L115-L125). 한계: 이것은 코드 배치에 대한 관찰이며, 보안 강도는 평가하지 않았습니다.
7. 런타임 저장소는 메모리 모드에서 WAL을 켜지 않습니다. 근거: [runtime/store.ts#L203-L206](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/server/runtime/store.ts#L203-L206). 한계: 메모리 모드가 어디서 켜지는지는 추적하지 않았습니다.
8. 봇별 파일 쓰기는 `redactSecretsInText`를 거칩니다. 근거: [workspace.ts#L184](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/server/workspace.ts#L184). 한계: redact 함수의 범위는 읽지 않았습니다.

## 테스트 증거와 한계

- 읽기만 했고 실행하지 않았습니다.
- `messages.db`가 0600인지 확인하는 테스트: [message-db.test.ts#L114-L117](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/server/message-db.test.ts#L114-L117).
- 레거시 JSON을 한 번만 가져온다는 테스트: [message-db.test.ts#L80-L101](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/server/message-db.test.ts#L80-L101).
- `bots.json`과 `groups.json` 모드 0600 테스트: [store.test.ts#L431-L445](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/server/store.test.ts#L431-L445).
- 로그인 파일과 키 파일 모드 테스트: [login-store.test.ts#L50-L51](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/server/login-store.test.ts#L50-L51).
- 테스트 이름은 의도 증거입니다. 실제 실행 결과가 아닙니다.

## 조사 경로와 미검토 범위

- 경로: `git ls-files`로 저장 관련 파일을 골라 `server/store.ts`, `server/message-db.ts`, `server/atomic.ts`, `server/login-store.ts`, `server/runtime/store.ts`, `server/workspace.ts`를 읽었습니다.
- 미검토: `commitRegistryChange`, `UPSERT_MESSAGE`, `server/cloud-sync-store.ts`, `server/steer-queue.ts`, `server/room-queue.ts`, `server/channel-queue.ts`, `electron/secure-credentials.mjs`(본문), `cloudflare/*/migrations/*.sql`.
- 미검토 범위에 대해서는 이 문서가 아무 주장도 하지 않습니다.
