# E5: pi-durable 1.5.0 저장소 수준 삭제 가능 여부

## 질문

Pivot은 보존(retention) 정책을 슬라이스 S9로 미루며 "Durable에는 conversation, entry, task를 삭제할 API가 없다"고 기록했다(docs/roadmap.md, Deferred). pi-durable 1.5.0 코드 기준으로 이 진술이 맞는지, 그리고 저장소(SQLite/Store) 수준에서 직접 행을 지우는 것이 안전한지 확인한다.

## 방법

- `.re0/iteration/v2-pi-native-gateway/1st-design/spikes/node_modules/@earendil-works/pi-durable` 의 `dist/` 타입 선언과 구현을 grep/정독 (읽기 전용, 실데이터 접근 없음).
- 확인 대상: `dist/types.d.ts`의 `Storage` 인터페이스, `dist/storage/sqlite/*`, `dist/storage/store/*`(StoreStorage), 세션/포크 참조(`dist/session/forks.d.ts`), README/CHANGELOG.

## 관찰

### 1. API 수준: 삭제 연산이 존재하지 않음

- `dist/types.d.ts`의 `Storage` 인터페이스(type:Storage)는 `commit`, `mintId`, `conversation`, `scanConversations`, `entry`, `findLatestHeadMarker`, `scanEntries`, `task`, `scanTasks`, `submission`, `scanSubmissions`, `submissionByRequest`, `findDocument`, `document`, `scanDocuments`, `close` 만 노출한다. 어떤 종류에도 delete/retire/prune 메서드가 없다.
- `dist/types.d.ts`의 `StorageWrite` 타입(type:StorageWrite) 유니언은 `"conversation" | "entry" | "task" | "submission" | "document.create" | "document.copy" | "document.change" | "document.retire"` 뿐이다. 저장소에 도달하는 쓰기 중 삭제는 없고, insert-only(conversation/entry) 또는 upsert(task/submission, `ON CONFLICT(id) DO UPDATE`)이다.
- 문서(document)만 예외적으로 논리적 폐기를 지원한다: `dist/types.d.ts`의 `retireDoc` 오버로드 5개(type:retireDoc, 947~952행). 그러나 이것도 행 삭제가 아니라 `retiredAt` 스탬프다 — `dist/storage/sqlite/storage.js`의 `applyDocumentActions`(storage.js:applyDocumentActions)가 `UPDATE documents SET retired_at = ?, record = ? WHERE id = ?`를 실행한다.
- 유일한 `DELETE` 문은 `dist/storage/sqlite/storage.js:726`과 `:737`의 `DELETE FROM document_revisions WHERE document_id = ?`이며, current-only 문서의 개정 이력을 지우는 내부 최적화일 뿐 레코드 삭제 API가 아니다.
- `dist/storage/store/storage.d.ts`의 `StoreStorage`(type:StoreStorage)도 같은 `Storage` 인터페이스를 구현하며 삭제 메서드가 없다. chord store 위의 선언적 테이블(`dist/storage/store/tables.js`의 `defineTable`)과 컴파일된 읽기 전용 쿼리(`dist/storage/store/queries.js`의 `TableQueries`)는 select/get만 준비한다.
- README의 `contextRetentionMs`/`documentRetentionMs`(README.md:421-422)와 CHANGELOG의 문서 캐시 보존(CHANGELOG.md:283)은 모두 메모리 캐시 정책이지 저장소 삭제가 아니다.

### 2. 스키마: 행 삭제 시 깨지는 불변식

`dist/storage/sqlite/schema.js`의 `TABLE_NAMES`(schema.js:TABLE_NAMES)가 테이블 전체를 정의한다: `durable_schema`, `durable_metadata`, `record_ids`, `conversations`, `entries`, `tasks`, `submissions`, `documents`, `document_revisions`. 인덱스 목록(`INDEX_NAMES`)이 각 테이블의 조회 경로를 보여준다. StoreStorage는 같은 스키마를 chord 선언 테이블로 반영한다(`dist/storage/store/tables.js`의 `RecordIds`, `Conversations`, `Entries`, `EntryHeads`, `Tasks`, `Submissions`).

- **전역 ID 네임스페이스와 생성 순서**: `mintId` 문서 주석(types.d.ts, Storage.mintId) — "scans order by ID as creation order, and the Harness relies on it". 모든 레코드 종류가 `record_ids` 테이블 하나(namespace.md의 한 네임스페이스)를 공유하고, 쓰기 시 `claimId`가 `INSERT OR IGNORE INTO record_ids`(storage.js:675, type:claimId)로 ID를 점유한다. 행을 지워도 `record_ids` 행을 함께 못 지우면 재사용은 안 되지만, 지우면 스캔 순서 불변식("ID = 생성 순서")이 깨질 위험이 있다.
- **포크 조상 참조**: `entry(conversationId, id)`는 "visible through the requested conversation's ancestry" 조건부 조회다(types.d.ts:1147). `conversations` 테이블의 `owner_conversation_id`/`owner_task_id` 컬럼(storage.js:648, tables.js:conversationRow)이 부모를 가리키고, `prepareForkDocumentCopies`(session/forks.d.ts:prepareForkDocumentCopies)가 부모 대화의 entry 지점(`at: EntryId`)까지 읽어 문서를 복사한다. 부모 conversation/entry 행을 지우면 자식 대화의 조상 읽기와 포크 재현이 깨진다.
- **compaction head 마커**: entry는 `head` 컬럼을 가지고(storage.js:652), `findLatestHeadMarker`가 "가장 최근의 가시 head entry"를 찾는다(types.d.ts:1152-1158). `entries`는 불변("Entries never change, so a range bounded by entry IDs reads the same before and after a compaction", types.d.ts:285)이라고 문서가 명시한다. 임의 entry 삭제는 compaction 요약 entry가 가리키는 `head`(첫 보존 entry, dist/entries.d.ts:25-28의 CompactionEntry)를 무효화한다.
- **entry를 참조하는 다른 레코드**: task와 submission은 `conversation_id`로 대화에 귀속되고(storage.js:656-666), submission은 `request_id`로 dedup 키를 유지한다. conversation을 지우면 귀속 task/submission이 고아 행이 된다.
- **문서 버전 이력**: 문서는 생성-폐기 incarnation 레코드(types.d.ts:686, DocumentRecord 주석)로 `created_at`/`retired_at`을 커밋 seq로 기록한다. raw 삭제는 이 시간 이력을 무효화한다.

## 결론

| 레코드 종류 | API로 삭제 가능? | 저장소 수준 안전 삭제? | 위험 |
|---|---|---|---|
| Conversation | 아니요 (`Storage`에 delete 없음) | 아니요 (조건부) | 자식 대화의 `owner_conversation_id` 참조와 포크 조상 읽기(entry ancestry) 깨짐; 귀속 task/submission 고아화; `record_ids`/생성 순서 스캔 불변식 훼손 가능 |
| Entry | 아니요 (`StorageWrite`에 삭제 쓰기 없음, "entries never change" 명시) | 아니요 | compaction head 마커(`head` 컬럼)와 CompactionEntry의 `head` 참조 무효화; 포크 시점 `at: EntryId` 재현 불가; ID 스캔 순서 레이스 |
| Task | 아니요 (upsert만 존재, `ON CONFLICT(id) DO UPDATE`) | 아니요 | 대화/다른 task의 소유 참조(`owner_task_id`, TaskOwnership) 깨짐; task가 소유한 문서 incarnation의 scope 소유자 상실 |
| Document | 부분적 — `retireDoc`만 가능 (논리적 폐기, 행 유지) | current-only 문서의 `document_revisions`는 라이브러리 자체가 이미 DELETE로 정리(내부 최적화); `documents`/`document_revisions` raw 삭제는 비권장 | incarnation 이력(`created_at`/`retired_at` seq) 상실; `retiredDoc` 이후 재생성 watch 흐름과 불일치 |
| Document revision (current-only) | 아니요 (내부 전용) | 예 (라이브러리가 동일 동작 수행) | 없음 — storage.js:726/737이 정확히 이 삭제를 수행 |

## Pivot에 주는 영향

- 로드맵의 진술("Durable has no API to delete conversations, entries, or tasks")은 1.5.0 기준 정확하다. S9 보존 정책은 "삭제"가 아니라 다음 중 하나로 설계해야 한다.
  1. **논리적 보존**: conversation은 레코드에 폐기 상태를 기록하는 앱 수준 문서(예: Pivot 전용 `retireDoc` 문서)를 두고, 조회 시 필터링한다. 문서에만 `retireDoc`이 공식 폐기 경로다.
  2. **물리적 삭제는 Durable의 스키마 변경(업스트림 기능 요청) 이후로 미룬다.** 지금 raw `DELETE FROM entries/conversations/tasks`를 하면 record_ids 점유, 포크 조상 읽기, compaction head 마커, 소유 참조가 조용히 깨진다. Pi 세션 DB 전체를 파일 단위로 아카이브/삭제하는 것(인스턴스 수준)만이 현재 안전한 물리적 회수 경로다.
  3. S9 최소안: retention은 "Pivot 인덱스에서 가리고, 오래된 Pi 세션 파일을 통째로 아카이브"하는 두 층으로 나누고, 레코드 단위 삭제는 pi-durable에 delete API 이슈를 요청한다.

## 한계

- 코드와 타입 선언만 읽었다. 실제 DB에 raw DELETE를 실행해 무엇이 깨지는지 검증하지 않았다 (스코프: 읽기 전용, 실데이터 금지).
- chord store(`@earendil-works/chord/next`) 내부의 allocator/claim 동작은 `StoreStorage.open` 주석과 tables.js 추론에 의존하며, chord 소스를 직접 확인하지 않았다.
- JSONL/IndexedDB 백엔드는 확인하지 않았다. 결론은 SQLite와 Store 구현에 근거한다.
- 1.5.0 이후 버전에서 delete API가 추가될 수 있으므로 S9 착수 시 CHANGELOG를 다시 확인할 것.
