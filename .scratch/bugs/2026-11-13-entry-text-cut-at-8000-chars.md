# 8000자 표시 한도 두 곳: 긴 report/도구 결과가 잘려 보일 수 있음

Status: resolved
Type: bug

## 문제
Executor의 긴 report나 도구 결과가 대화 기록(entries)에서 8000자로 잘려 보인다. 잘렸다는 표시가 "..." 말고는 없어, 보는 쪽(Main, 콘솔)이 원문이 더 길었는지 알기 어렵다. 저장값이 아니라 표시용 잘라내기이므로 데이터 손실은 아니다.
배경: Executor가 링크를 요약하다 출력이 잘린 일이 있었으나 원인은 Executor 스크립트의 임의 `[:8000]`이었고 Pivot 한도와 무관했다. 남은 가능성은 아래 (1)이 Main 쪽 표시에서 긴 출력을 자르는 경우다. (Main이 이 경로로 실제 내용을 읽는지는 미확인: 확인 필요.)

## 위치
- `packages/core/src/entries.ts:10` `const ENTRY_TEXT_MAX = 8000;` — `cut(text, max)`(줄 19)로 trigger, user-input, report(44행), ticket-created/fault, assistant, thinking, 도구 결과(84행), compaction, reset 항목 텍스트에 모두 적용(39~95행). 도구 인자는 별도 `ENTRY_ARGS_MAX = 4000`(줄 11).
- `packages/core/src/compaction.ts:13` `export const SUMMARY_MAX_CHARS = 8000;` — Main이 보는 Ticket 현황 요약의 최대 길이. 넘으면 digest 줄, 종료된 Ticket, 질문 길이 순으로 줄이고 마지막에 `...`(79~89행). 설계된 예산이라 (1)과 성격이 다르다.
- bash 도구의 2000줄/50KB 한도는 Pivot이 아니라 실행 환경(pi) 값으로 보인다. 이 이슈 범위 밖.

## 현재 동작
- 항목 텍스트가 8000자를 넘으면 앞 7997자 + `...`. 종류별 구분과 설정 없음, 잘림 여부 필드 없음.
- 요약은 8000자 이하로 맞추며 단계적으로 줄이고, 그래도 넘으면 끝을 `...`로 자른다.

## 제안 (택일 또는 조합)
1. 한도를 설정화: 항목 종류별(report/도구 결과 vs 나머지) 한도를 config로. 기본값은 유지.
2. 잘렸음을 명시: `ConversationEntry`에 `truncated: true`/원래 길이를 담거나 `... [N자 생략]`로 표시.
3. 현 상태 유지: Main이 entries 표시 경로로 report 전문을 읽지 않고(전문은 저장값/다른 경로) 한도가 표시용일 뿐이라면 근거를 문서에 남기고 종료.
먼저 Main이 실제로 어떤 경로로 report/도구 결과를 읽는지 확인해 1~3 중 고른다.

## 인수 조건
- [x] Main이 report·도구 결과 전문을 읽는 경로가 `cut`을 거치는지 확인해 결과를 이슈에 기록. (거치지 않음, 아래)
- [x] 잘림을 알리는 대신 자르지 않기로 결정: 8000자 초과 report가 콘솔·`read_ticket`에 전문으로 나온다, 테스트 포함.
- [x] `SUMMARY_MAX_CHARS`는 유지(아래).

## 결정과 결과 (2026-11-13)

확인: Main이 report를 받는 경로는 원래 자르지 않았다. `report.ts`가 `input.text` 전문을 Main 대화에 넣고, `main-answer.ts`는 Durable `entries`를 직접 읽는다. `cut`(8000)은 `core.entries`/watch, 즉 콘솔과 HTTP 화면에만 걸렸다. Main 쪽에서 실제로 자른 곳은 `read_ticket`(`view-text.ts`: brief·outcome 1200, report 800, evidence 400, 질문 400)이었다.

자를 이유가 없어 둘 다 없앴다. 두 한도를 들인 커밋(`8f3c9eb`, `5371714`)에 이유가 없고, 도구 결과는 만들어질 때 이미 도구가 크기를 제한하며, 콘솔은 긴 출력을 접어 스크롤한다(`.code`의 `max-height`). `read_ticket`은 Main이 이미 전문으로 읽은 글을 다시 보는 경로라 자르면 본 것을 가릴 뿐이다.

- `entries.ts`: 항목 텍스트와 도구 인자(`ENTRY_ARGS_MAX` 4000)를 전문으로 돌려준다.
- `read_ticket`: brief, 최신 report, evidence, outcome, 질문을 전문으로. 필드마다 한 줄(공백은 이전처럼 한 칸으로)이라 형식은 그대로다. 질문 수 상한(8)만 남긴다.
- 유지: `SUMMARY_MAX_CHARS`(compaction 요약 예산, 설계값), `find_tickets` 목록의 `TOOL_OUTPUT_MAX` 예산(수가 늘어나는 목록), 콘솔의 접힌 카드 한 줄 요약.

테스트: `entries.test.ts`(9000자 report가 Main 항목과 Executor의 report 인자에 전문으로, 6000자 brief 인자도 전문으로), `read-tools.test.ts` TL9(9000자 brief/report/evidence/outcome이 `read_ticket`에 전문으로).
