# OpenMausBot 보고서 독립 검증

## 범위와 방법

- 대상: `report.md`, `architecture.md`, `architecture-deps.json`, `architecture-deps.mjs`. 이 파일들은 읽기만 했고 수정하지 않았다.
- 체크아웃 SHA: `git -C /Users/devkade/src/lab/supervisor-bot/openmausbot rev-parse HEAD` = `7e28ea4174e1bd8e23175293862f011c469eb453`. 일치.
- 근거는 이 체크아웃의 소스, 문서, 테스트, 설정으로만 한정했다. 웹과 외부 저장소는 쓰지 않았다.
- 테스트 파일은 읽기만 했고 실행하지 않았다. 테스트 근거는 "test assertion"으로 표시했다.
- 근거 종류는 셋으로 나눴다. documented intent(문서/주석), reachable source path(실제 호출 경로), test assertion(읽은 테스트가 단언하는 내용).
- 부정 주장은 "inspected paths에서 확인되지 않음"으로만 적었다.
- 판정 라벨: **확인**, **반박**, **한정**, **미해결**.

### deps 재현

`node architecture-deps.mjs /Users/devkade/src/lab/supervisor-bot/openmausbot > /tmp/sb-verify-openmausbot.json` 를 실행한 뒤 `cmp`로 `architecture-deps.json`과 비교했다. 결과는 바이트 단위로 동일했다(`cmp_exit=0`).

JSON 요약: units 11, edges 21, SCC 1개 `[companion, electron, scripts, server, shared, src]`, 가중치 합 2074.

## 주요 주장 판정

| 번호 | 주장 | 판정 | 근거와 비고 |
|---|---|---|---|
| 1 | 런타임 coordinator가 자식 결과를 검토 게이트 없이 부모에게 넘긴다 | **한정** | [RuntimeCoordinator.run](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/server/runtime-coordinator.ts#L472-L498)에서 결과를 분류하고 L489에서 `host.run`을 호출한다. 이 함수 안에는 검토 게이트가 없다. 부모가 결과를 어떻게 받아들이는지와 `host.run` 호출자는 확인하지 않았다. |
| 2 | 재시작 시 `outward` 행동이 있는 자식 turn은 다시 실행되지 않는다 | **한정** | [Runtime.open](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/server/runtime/runtime.ts#L78-L120)은 `outward`가 비어 있지 않으면 `failed(interrupted)`로 바꾸고, 아니면 한 번 다시 실행한다. [outwardOf](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/server/runtime/runtime.ts#L699-L704)도 같은 판정이다. `outward` 라벨은 person root에만 붙는다([outward](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/server/index.ts#L4206-L4214)). 재실행 동작은 test assertion으로만 확인했다([runtime.test.ts](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/server/runtime/runtime.test.ts#L339-L346)). 실행하지 않았다. |
| 3 | muse-code 드라이버는 미완료 turn이 있으면 새 turn을 거부한다 | **한정** | [sendTurn](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/server/drivers/muse-code.ts#L661-L669)은 미완료 active turn이 있으면 throw한다. 이 검사는 muse-code 한 드라이버에서만 읽었다. 다른 드라이버는 확인하지 않았다. |
| 4 | `store.update`는 BEGIN IMMEDIATE 트랜잭션 안에서 쓰고 실패하면 롤백한다 | **확인** | [transaction](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/server/runtime/store.ts#L230-L255)은 L245에서 `BEGIN IMMEDIATE`, L249에서 `COMMIT`, L252에서 `ROLLBACK`을 쓴다. 중첩 호출은 savepoint를 쓴다(L231-L243). [update](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/server/runtime/store.ts#L303-L309)는 변경 행이 0이면 L306에서 throw한다. 여러 연결이나 프로세스 사이의 동시성은 이 검증 범위 밖이다. |
| 5 | 미승인 도구는 모델에 노출되지 않는다 | **한정** | 노출 경로: MCP 게이트의 `tools/list` 응답은 app 전용 도구를 빼고([mcp-gate.ts L353-L358](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/server/mcp-gate.ts#L353-L358)), scope가 있는 연결에서는 허용되지 않은 도구를 뺀다([L360-L368](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/server/mcp-gate.ts#L360-L368)). 호출 경로: `tools/call`은 scope 밖이면 거부한다([L286-L293](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/server/mcp-gate.ts#L286-L293)). connector 판정은 [evaluateConnectorTools](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/server/connector-verdict.ts#L104-L125)가 호출 시점에 한다. 한정 이유: 노출 필터는 scope가 설정된 연결에서만 확인했다. `grants`가 `undefined`이면 `evaluateConnectorTools`는 허용한다([L109-L111](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/server/connector-verdict.ts#L109-L111), legacy). 모든 봇에 scope와 grants가 있는지는 확인하지 않았다. 테스트 [mcp-gate.test.ts](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/server/mcp-gate.test.ts#L262-L274)는 `tools/list` 필터링을 단언한다(test assertion, 실행하지 않음). |
| 6 | `listen`은 127.0.0.1에만 바인딩한다 | **확인** | [server.listen](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/server/index.ts#L16018-L16020)이 `"127.0.0.1"`을 넘긴다. 프로세스 토폴로지 표의 server 행과 일치한다. |
| 7 | `appendDecision`은 쓰기 오류를 삼킨다 | **확인** | [appendDecision](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/server/decision-log.ts#L118-L135)은 `.catch(() => {})`로 쓰기 오류를 무시한다. |
| 8 | `saveBots`는 원자적으로 쓰고 권한은 0o600이다 | **확인** | [saveBots](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/server/store.ts#L709-L714)가 원자적 쓰기와 mode 0o600을 쓴다. |
| 9 | `ensureTaskWorkspace`는 디렉터리 정리이지 셸 샌드박스가 아니다 | **확인** | [ensureTaskWorkspace](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/server/workspace.ts#L20-L28)의 주석 "Directory organization, not a shell sandbox."와 구현이 일치한다. 격리 보장 여부는 판단하지 않는다. |
| 10 | `composeReport`는 담당자 본인의 보고로 프레이밍된다 | **확인** | 프레이밍만 확인했다. [composeReport](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/server/runtime/envelope.ts#L134-L146)는 담당자 본인의 계정으로 적는다. 모델이 이를 따르는지는 항목 11이다. |
| 11 | 모델이 담당자 보고를 검증한다 | **미해결** | 이 검증에서 근거를 찾지 못했다. 소스는 프레이밍만 보여 준다. |
| 12 | ACP 세션에서 취소를 무시하면 공유 프로세스가 끝난다 | **확인** | [endUncancelled](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/server/drivers/acp/core.ts#L402-L454)는 `cancel-timeout`으로 세션을 닫고, 같은 호스트의 다른 세션도 닫는다. 주석이 같은 동작을 적는다. |
| 13 | 보고서의 그래프 edge 개수 | **반박** | `architecture.md` L93은 "JSON에 edge는 22개 있고 모두 그렸다"라고 적는다. [architecture-deps.json](file:///Users/devkade/.pi/agent/extensions/ragna-mode-experimental/.re0/research/agent-systems/openmausbot/architecture-deps.json)의 `edges` 배열은 21개다. 같은 파일의 mermaid 화살표도 21개다. "모두 그렸다"는 맞고 개수 22는 틀리다. 이 파일은 저장소 밖 산출물이라 GitHub permalink가 없다. 재실행 결과도 `cmp_exit=0`으로 같다. |
| 14 | 프로세스 토폴로지 표의 Electron 줄 범위 | **한정** | `electron/main.mjs`의 [utilityProcess.fork](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/electron/main.mjs#L1211-L1214)는 L1211에 있다. 표가 인용한 범위 L1195-L1225 안에 들어간다. 창 로드(`loadURL`, L361)와 preload 줄 범위는 이 검증에서 읽지 않았다. |
| 15 | S02 중복 brief는 기존 행을 돌려주고 rework는 새 행을 만든다 | **확인** | test assertion: [scenarios.test.ts](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/server/runtime/scenarios.test.ts#L229-L262)는 중복 enqueue에 `duplicate: true`와 같은 id를, `rework: true`에 새 행을 단언한다. 실행하지 않았다. |
| 16 | 루틴 원본 프롬프트를 사용자 요청으로 인용하지 않고, 완료된 담당자에게 반복 작업을 주지 않는다 | **확인** | test assertion: [comms.test.ts](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/server/comms.test.ts#L609-L639)는 envelope에 `ROUTINE_LINEAGE`, `asked:`, `outside content`가 없고, 완료된 담당자 재지시에 "This agent already completed your assignment"로 응답한다고 단언한다. 실행하지 않았다. |
| 17 | 셧다운 후 부분 응답이 DB에 한 번 남고 재시작 후 조회된다 | **확인** | test assertion: [acp-shutdown.e2e.test.ts](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/server/acp-shutdown.e2e.test.ts#L30-L67)는 `stop` 후 `server.exitCode`가 0이고, 부분 응답이 한 번만 저장되며 재시작 후 transcript에 남는다고 단언한다. 실행하지 않았다. |

집계: **확인** 10, **한정** 5, **미해결** 1, **반박** 1. 합계 17.

## 링크 점검

- `report.md`: permalink 71건, 고유 51건.
- `architecture.md`: permalink 88건, 고유 64건.
- 합계 159건(파일별 고유 기준 115건). 깨진 링크 0건.
- 모든 링크의 SHA는 `7e28ea4174e1bd8e23175293862f011c469eb453`이다. 경로가 체크아웃에 없는 링크는 0건이다. 줄 범위가 파일 길이를 넘는 링크도 0건이다.
- 한계: 경로 존재, SHA, 줄 범위만 기계로 확인했다. 심볼 이름이 그 줄에 있는지는 읽은 링크에 한해 손으로 대조했다.
- 로컬 링크 1건(`architecture-deps.json`)은 저장소 밖 파일이라 이 집계에서 뺐다.

## 보완 필요 항목 (수정 권고)

### 반박 13 (edge 개수)

- 위치: `architecture.md` L93.
- 기존: `JSON에 edge는 22개 있고 모두 그렸다(가중치 순, 빠뜨린 것 없음).`
- 교체: `JSON에 edge는 21개 있고 모두 그렸다(가중치 순, 빠뜨린 것 없음).`

### 한정 1 (검토 게이트)

- 바꿀 문장: `RuntimeCoordinator.run은 결과를 분류해 host.run으로 넘기며(L489), 이 함수 안에는 검토 게이트가 없다. 부모가 결과를 어떻게 받아들이는지와 host.run 호출자는 이 검증에서 확인하지 않았다.`

### 한정 2 (outward 재실행)

- 바꿀 문장: `outward 행동이 있는 자식 turn은 재시작 시 interrupted로 실패한다. outward 라벨은 person root에만 붙는다. 재시작 재실행은 runtime.test.ts 단언으로 확인했고 실행하지 않았다.`

### 한정 3 (muse-code 단일 드라이버)

- 바꿀 문장: `muse-code 드라이버의 sendTurn은 미완료 turn이 있으면 거부한다. 다른 드라이버는 이 검증에서 읽지 않았다.`

### 한정 5 (미승인 도구 노출)

- 바꿀 문장: `connector 판정은 tools/call 시점에 거부를 기록한다. MCP 게이트는 scope가 설정된 연결에서 tools/list를 필터링하고 허용되지 않은 도구의 호출을 거부한다. scope가 없는 연결과 grants가 없는 connector 설정(legacy 허용)은 이 검증에서 확인하지 않았다.`

### 한정 14 (Electron 줄 범위)

- 바꿀 문장: `electron main은 utilityProcess.fork로 서버를 띄운다(electron/main.mjs#L1211). 창 로드와 preload 줄 범위는 이 검증에서 확인하지 않았다.`

## 미해결

- composeReport 프레이밍이 모델의 실제 검증으로 이어지는지(항목 11).
- Electron 창 로드(`loadURL`, L361)와 preload 줄 범위의 대응(항목 14의 나머지).
- 여러 연결이나 프로세스 사이의 `store.update` 동시성(항목 4 범위 밖).
- 다른 드라이버들의 turn 가드(항목 3 범위 밖).
- 모든 봇에 scope와 grants가 설정되는지(항목 5 범위 밖).
- `architecture.md` L23의 `22 / 11237` 필드 의미.

## 검사한 범위와 한계

- 테스트는 모두 읽기만 했고 실행하지 않았다.
- 체크아웃은 읽기만 했다. 설치, 빌드, 스크립트 실행을 하지 않았다.
- 판정 번호는 이 검증의 작업 순서이며 원본 보고서 번호와 일치하지 않을 수 있다.
