# S0 실험 결과 독립 검증 리뷰

- 날짜: 2026-11-03
- 방법: e1, e2, e3, e6은 `cd s0 && node eN.ts` 재실행(exit 0 확인) 후 결과 파일 "관찰" 섹션의 인용 줄과 새 출력을 대조(id/timestamp/duration/temp path 제외). e4, e5는 결과 파일의 file:symbol 인용 5건 이상을 grep으로 확인. 각 "결론" 문장이 인용 줄 또는 인용에 근거하는지 대조.
- 판정: 전부 PASS (e4/e5 포함, 세부는 각 행의 비고 참조).

## 요약 표

| 실험 | 판정 | 근거 (명령 + 핵심 줄) | 미지원 서술 |
|---|---|---|---|
| e1 | PASS | `node e1.ts`, exit 0. "관찰"의 4개 줄(Q1~Q4) 전부 새 출력에 그대로 존재: `Q1 ... tasks 0->1 notes 0->1; injected failure ... tasks 1->1 notes 1->1`, `Q2 ... created=true tasks 1->2 notes 1->2 origin=discord:msg50`, `Q3 ... after tool=1 after host=1 after re-submit=1 created=[false,false] total pivot.ticket=3`, `Q4 ... run=done after 2ms; ticket ... status="sleeping"` | 없음. Q3의 "requestId 기반 중복 방지는 확인되지 않았다"는 한계를 결과가 이미 정직하게 명시 |
| e2 | PASS | `node e2.ts`, exit 0. RESULT 4줄(Q1/Q2/Q3a/Q3b)이 값까지 동일(modelCalls 3/4/4/6, sameAnswerEntry false/true/false, hostReplies 내용 동일). Q3a entry 기록 7줄과 Q4 REQ 인용(Q1 REQ 3, Q3a REQ 4)도 일치 | 없음. 결론 1~4는 모두 인용 RESULT 줄로 뒷받침됨. "묶음이 항상 일어난다"는 가정에 근거 없다는 서술은 관찰과 일치 |
| e3 | PASS | `node e3.ts`, exit 0. drop/applied 두 mode 모두 결과 파일의 출력 전문과 줄 단위 일치: `harness.closed {"kind":"failed","error":"disk I/O error (injected)"}`, `onReport [{"kind":"storage_failed",...}]`, `Q3 submission ids [8,8]`, `model calls [1,1]`, `Q4 stored task state` drop=sleeping / applied=pending | 없음. Q4를 "확정할 수 없다"고 못 박은 것은 관찰과 일치하는 정직한 한계 |
| e4 | PASS | 인용 grep 5건 전부 해소: `src/platforms/discordbot/client.ts:DiscordBotClient`, `client.ts:getMessages`(messages?limit만, before/after 없음), `client.ts:createThread`(`channels/${channelId}/threads`), `client.ts:sendMessage`(thread_id), `src/platforms/slackbot/client.ts:postMessage`(thread_ts), `getConversationHistory`, `types.ts:SlackSocketModeMessageEvent`(thread_ts) | 1건: "sendMessage의 `thread_id` body 필드는 효과가 없을 가능성이 높다" — 코드로 검증 불가한 Discord API 추정인데, 결과의 "한계"에 이미 명시되어 있어 서술은 일관됨. dori 관련 서술은 결과 스스로 미확인으로 표기 |
| e5 | PASS | 인용 grep 5건 전부 해소: `dist/types.d.ts`의 `interface Storage`(commit/mintId/scanEntries/scanTasks/scanSubmissions/scanDocuments/close 등 전부 존재, delete 계열 없음), `StorageWrite`의 `document.retire`, `retireDoc` 오버로드, `storage.js:applyDocumentActions`(retired_at UPDATE), `DELETE FROM document_revisions`, `schema.js:TABLE_NAMES`, `INSERT OR IGNORE INTO record_ids`(`this.schema.tables.recordIds`로 간접 표기되나 동일 문장) | 없음. 결론 표의 각 행은 위 인용과 대응. "chord 내부 동작은 추론에 의존한다"는 한계도 명시되어 있음 |
| e6 | PASS | `node e6.ts`, exit 0. "관찰"의 전 인용 줄이 새 출력에 그대로 존재: `[host.load] failed=[]`, `[host.reload] plugins={"changed":["@pivot/greeter"]}`, v1 in-flight 후 `[tool] greet v1 finish after hold` → `[tool] greet v2 start (round2)`, v3 실패 시 `failed=@pivot/greeter` + v2 유지, 제거 시 `removed` 후 `tools=[]`, `typeof durableRegistry: chord=undefined ... pi-durable=undefined`, fallback plain registry 동일 결과 | 없음. 결론 1~7 각각 대응 인용 줄 존재 |

## 검증 상세

### e1, e2, e3, e6 (재실행)

네 스파이크 모두 exit code 0. 결과 파일 "관찰"에 인용된 모든 줄이 재실행 출력에 존재했고, 값 수준(modelCalls, answer, submission id, status 등)에서도 불일치가 없었다. e2/e6은 결정론적 출력이 완전히 재현되었다. 유일한 주의점: 이 재현은 faux provider + MemoryStorage 기준이며, 결과 파일들의 "한계"가 이를 이미 명시하고 있다.

### e4, e5 (인용 확인)

- e4: agent-messenger 2.34.0 설치본(`~/.bun/install/global/node_modules/agent-messenger`)의 `src/platforms/{discordbot,slackbot}/`에서 결과가 인용한 심볼과 코드 형태(getMessages가 limit만 받음, createThread가 독립 스레드 엔드포인트, sendMessage의 thread_id, postMessage의 thread_ts, getConversationHistory의 {limit,cursor})를 확인했다. 인용 7건 시도, 7건 해소.
- e5: pi-durable(`spikes/node_modules/@earendil-works/pi-durable`)에서 `Storage` 인터페이스에 삭제 메서드가 없음, `StorageWrite` 유니언에 `document.retire`만 존재, `retireDoc` 오버로드, `applyDocumentActions`의 retired_at UPDATE, `DELETE FROM document_revisions`(테이블명이 `this.schema.tables.documentRevisions`로 보간되는 동일 문장), `TABLE_NAMES`를 확인했다. 인용 7건 시도, 7건 해소(3건은 표기 형태 차이 — SQL 테이블명 템플릿 보간 — 였으나 실체 동일).

### "결론" 지원 여부 요약

모든 실험의 "결론" 문장은 인용 줄 또는 resolved 인용으로 뒷받침된다. 미지원 서술로 분류할 만한 것은 다음 2건이며, 둘 다 결과 파일이 자체적으로 "미확인/추정"이라 명시하고 있어 결과 문서와 모순되지 않는다.

1. e4: Discord `thread_id` body 필드가 무시된다는 판단(코드 검증 불가, 한계 명시됨).
2. e4: dori 관련 서술 전반(결과 스스로 미확인으로 표기).

## 종합 판정

**e1~e6 전부 PASS.** 결과 파일들의 관찰은 재현되었고, 인용은 실재하며, 결론은 근거와 일치한다. 결과들이 스스로 남긴 미확인 표지(thread_id 효과, dori, chord 내부, 2.40.0 등)는 다음 반복에서 확인할 항목으로 유지한다.
