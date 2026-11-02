# OpenBot slice 2 — state-ownership-persistence

기준 커밋: 5a3d08067ccda426ca16b05830ba5030f1555110. 증거는 체크아웃의 소스, 문서, 테스트 파일을 읽은 결과에서만 가져왔다. 테스트는 실행하지 않았다.

## 책임 지도와 핵심 소유권

- SQLite 핸들, WAL 설정, 마이그레이션은 `DatabaseCore`가 소유한다. `initialize`([database-core.ts L61-96](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/backend/database/database-core.ts#L61-L96))가 열고, `connection` getter([L103-106](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/backend/database/database-core.ts#L103-L106))가 핸들을 노출한다.
- `OpenBotDatabase`는 facade다. 생성자([openbot-database.ts L84-97](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/backend/openbot-database.ts#L84-L97))에서 `#core`를 하나 만들고 개념별 컨트롤러를 붙인다.
- 공유 에이전트 DB를 여는 주체는 메인 프로세스가 아니다. `AgentTables`([agent-tables.ts L61](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/backend/agent-data/agent-tables.ts#L61))는 SQL을 `AgentDatabaseSupervisor`([L49](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/backend/agent-data/agent-database-supervisor.ts#L49))로 보내기만 하고, 실제 `DatabaseSync` 열기는 자식 프로세스 host의 `open` 맵([agent-database-host.ts L58](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/backend/agent-data/agent-database-host.ts#L58))에서 한다.
- 에이전트별 쓰기 권한은 SQLite authorizer가 정한다. `authorize`([agent-database-host.ts L75-112](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/backend/agent-data/agent-database-host.ts#L75-L112))가 컴파일된 문 기준으로 판단한다.
- 대화 스냅샷은 `ConversationWriter.persistConversation`([conversation-writer.ts L48](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/backend/database/conversation-writer.ts#L48))이 `#core.dispatch` 안에서 쓴다.
- 대기(wait) 행은 `dispatch`를 거치지 않고 직접 쓴다. [agent-wait-store.ts L1-5](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/backend/agent-waits/agent-wait-store.ts#L1-L5)의 주석이 그 이유를 적는다.
- 스키마는 `BASELINE_SCHEMA_VERSION = 8`([openbot-database-schema.ts L24](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/backend/openbot-database-schema.ts#L24))에서 시작해 모듈별 `*_SCHEMA_SQL`을 조립한다.
- 자격 증명은 계정별 폴더에 둔다. `home()`([provider-account-store.ts L98-101](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/backend/agent/provider-account-store.ts#L98-L101))이 경로를 정하고, 목록 파일에는 자격 증명이 없다고 주석에 적혀 있다([L19](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/backend/agent/provider-account-store.ts#L19)).
- 에이전트는 비밀번호와 OTP를 보지 못한다. `VaultLogin`([password-vault.ts L20-26](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/backend/password-vault.ts#L20-L26))에는 그 필드가 없다.
- 모바일 키체인 항목은 `openbot.after-first-unlock` 서비스로 옮겨 쓴다([locked-keychain.ts L14-17](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/apps/mobile/src/shared/lib/locked-keychain.ts#L14-L17)).

## 실제 호출 흐름

1. 공유 에이전트 DB 쓰기: 호출자 → `AgentTables` 메서드([agent-tables.ts L61](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/backend/agent-data/agent-tables.ts#L61)) → `AgentDatabaseSupervisor`([supervisor L40-41](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/backend/agent-data/agent-database-supervisor.ts#L40-L41)): 한 번에 문장 하나만 처리 → 자식 host의 `authorize`([host L75](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/backend/agent-data/agent-database-host.ts#L75)). 데드라인을 넘으면 `#discardHost`([supervisor L121](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/backend/agent-data/agent-database-supervisor.ts#L121))가 호스트를 버린다. 호출자 쪽 진입 경로는 이번 범위에서 확인하지 않았다.
2. 대화 스냅샷 저장: `persistConversation`([conversation-writer.ts L48](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/backend/database/conversation-writer.ts#L48)) → `dispatch`([database-core.ts L108](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/backend/database/database-core.ts#L108)): 이벤트, 프로젝션, 영수증을 한 트랜잭션으로 쓴다. 실패 시 전부 롤백된다([test L281-307](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/backend/openbot-database.test.ts#L281-L307)).
3. 대기 열기: `AgentWaitStore.open`([agent-wait-store.ts L69-93](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/backend/agent-waits/agent-wait-store.ts#L69-L93)) → `INSERT ... SELECT ... WHERE COUNT(*) < limit` 한 문장으로 개수 제한을 확인하고 삽입한다(L71-87).
4. 큐 취소: `QueueControls.cancel`([queue-controls.ts L77-90](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/backend/agent/queue-controls.ts#L77-L90))이 채널 작업을 거부한다([L82-83](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/backend/agent/queue-controls.ts#L82-L83)).
5. 계정 추가: `ProviderAccountStore.#add`([provider-account-store.ts L127](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/backend/agent/provider-account-store.ts#L127))가 계정 폴더를 먼저 만들고 계정을 저장한다.

## 근거 기반 발견

1. 공유 에이전트 DB의 열기와 쓰기는 자식 프로세스에 모인다. 이유는 `sqlite3_step`이 JS로 돌아오지 않아 `worker.terminate()`가 듣지 않기 때문이다([host L3-6](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/backend/agent-data/agent-database-host.ts#L3-L6)). 한계: 메인 프로세스의 다른 열기 경로는 전수 검색하지 않았다. inspected paths에서 확인되지 않음.
2. 권한 경계는 SQL 텍스트가 아니라 컴파일된 문에 적용된다. `ATTACH`와 `DETACH`를 거부해 `VACUUM INTO` 경로도 막는다([host L75-83](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/backend/agent-data/agent-database-host.ts#L75-L83)). 한계: 거부 동작을 실행해 확인하지 않았다.
3. 에이전트는 모든 테이블의 행을 바꿀 수 있지만, 다른 에이전트가 만든 테이블은 DROP과 ALTER를 할 수 없다([host L104-108](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/backend/agent-data/agent-database-host.ts#L104-L108), [L114-119](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/backend/agent-data/agent-database-host.ts#L114-L119)). 한계: 소유자 판단은 `protectedTables` 집합에 의존하는데, 이 집합을 채우는 코드는 이번에 읽지 않았다.
4. 메타데이터 테이블은 에이전트가 읽기만 한다. 쓰기는 `provisioning` 플래그가 켜진 동안만 허용된다([host L98](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/backend/agent-data/agent-database-host.ts#L98)). 한계: 플래그는 모듈 전역이다. 동시성 경계는 supervisor가 문장을 직렬화한다는 전제에 기대며, 그 전제를 테스트로 확인하지 않았다.
5. 쓰기 경로가 둘로 나뉜다. 대화와 스레드 생성은 `dispatch`를 거치고([thread-store L51-52](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/backend/agent-threads/agent-thread-store.ts#L51-L52)), 대기는 직접 쓴다. 한계: 어떤 저장소가 어느 쪽을 쓰는지 표로 전수 확인하지는 않았다.
6. 대기 개수 제한은 단일 `INSERT ... SELECT`라서 두 도구 호출이 동시에 제한을 넘지 못한다([wait-store L68](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/backend/agent-waits/agent-wait-store.ts#L68)). 한계: 동시 호출 테스트는 읽지 않았다.
7. 자격 증명 파일 권한은 이번 범위에서 확인하지 않았다. 목록 파일에 자격 증명이 없다는 점과 계정별 폴더 구조까지만 확인했다([provider-account-store.ts L19](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/backend/agent/provider-account-store.ts#L19)).
8. 스키마 변경은 append-only이고 트랜잭션마다 하나씩 적용하며 자동 백업이 없다([AGENTS.md L7-23](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/backend/AGENTS.md#L7-L23)). 한계: 이 규칙을 강제하는 코드는 읽지 않았다.
9. 모바일 키체인은 옛 항목을 읽을 때 새 항목을 쓴 뒤 옛 항목을 지운다([locked-keychain.ts L34-45](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/apps/mobile/src/shared/lib/locked-keychain.ts#L34-L45)). 한계: 중간 실패 테스트는 확인하지 않았다.
10. 메모리에만 있는 상태가 있다. host의 `open` 맵, `protectedTables`, `provisioning`([host L58-67](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/backend/agent-data/agent-database-host.ts#L58-L67))과 키체인 `queues`([locked-keychain.ts L19](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/apps/mobile/src/shared/lib/locked-keychain.ts#L19))다. 재시작 뒤 스레드 복구는 `executionThreads()`([thread-store L89-93](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/backend/agent-threads/agent-thread-store.ts#L89-L93))로 DB에서 다시 읽는다. 한계: 복구 호출자는 확인하지 않았다.

## 테스트 증거와 한계

- `openbot-database.test.ts` L281-307은 이벤트, 프로젝션, 영수증의 롤백을 검사한다. 본문을 읽었을 뿐 실행하지 않았다.
- 스키마 패리티 테스트는 이전 검색에서 찾았지만, 이번 세션에서 경로를 확인하지 못해 본문을 읽지 않았다. 이 슬라이스의 어떤 주장도 그 테스트에 기대지 않는다.
- 테스트 실행, 빌드, 스크립트 실행은 하지 않았다.

## 조사 경로와 미검토 범위

- 조사 경로: `src/backend/` 하위 `database/`, `agent-data/`, `agent-tasks/`, `agent-threads/`, `agent-waits/`, `agent/`, 그리고 `apps/mobile/src/shared/lib/`의 키체인 파일.
- 미검토: `cursor-usage.ts`, `agent-database-protocol.ts`, 메일박스 쓰기 경로 전체, 메인 프로세스의 DB 열기 경로 전수 검색.
