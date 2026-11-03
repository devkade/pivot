# Pi의 core·plugin 분리 방식

상태: **읽기 기록.** 설계 결정이 아니다. 근거는 설치본 `@earendil-works/*` 1.4.0의 문서(`pi-coding-agent/docs/extensions.md`, `packages.md`, `sdk.md`), `npm pack`으로 받은 `@earendil-works/pi-durable` 1.4.0의 README와 타입 정의(`dist/types.d.ts`의 `Storage`, `dist/harness/types.d.ts`의 `Extension`), `@earendil-works/chord` 1.4.0의 `docs/guide.md`(Registries, Plugins, Durable 절)다. 소스 본체는 읽지 않았고 아무것도 실행하지 않았다. `pi-durable`은 README가 experimental로 표시한다.

## 1. 패키지 층

```text
chord (객체·상태·레지스트리·hot reload)   pi-ai (모델)
        └───────────┬──────────────┘
              pi-durable (대화·task·commit)        ← Pivot의 기반
              pi-agent-core (메모리 에이전트 루프)
                    └── pi-coding-agent (CLI 제품)
```

`pi-durable`의 의존은 `chord`, `pi-ai`, `pi-codemode`, `pi-telemetry`다. `pi-coding-agent`에 의존하지 않는다.

core는 메커니즘만 가진다. `pi-durable` core에는 도구가 없고, `read`·`write`·`edit`·`bash`도 `CodingTools` **확장**으로 설치한다. CLI의 codemode·tool_search·MCP도 builtin extension이며 같은 이름을 다른 확장이 등록하면 빠진다(`replaceable`).

## 2. 세 가지 구분 (pi-durable)

| 구분 | 무엇 | 시점·개수 | 예 |
| --- | --- | --- | --- |
| 포트 (호스트 주입) | 환경마다 다른 기반 | `Harness.open()` 때 하나씩 | `Storage`(Memory, SQLite, JSONL, IndexedDB, Cloudflare DO), `env`(실행 환경), `models`, `now`·`setTimer`, `onWake`, `telemetry` |
| 확장 (레지스트리 설치) | 기능 묶음 | 프로세스가 여럿 설치 | `defineExtension({ name, tools, sections, hooks, wraps, tasks })` |
| 선택 (대화별) | 이 대화가 쓰는 확장·도구 | 대화마다 | `configure({ extensions: { add, remove }, tools, modelTools })` |

확장 계약의 규칙:

1. **선언형.** 확장은 데이터 객체다(`Extension` 인터페이스: `name`, `tools`, `sections`, `hooks`, `wraps`, `tasks`).
2. **이름만 저장.** 레지스트리는 저장되지 않고 대화는 확장 이름만 저장한다. 확장을 지우면 그 대화가 기능을 잠시 못 쓸 뿐 데이터는 깨지지 않는다. 정의가 없는 task는 확장이 다시 설치될 때까지 기다린다.
3. **사용 시점 해석.** 이름은 쓸 때마다 현재 레지스트리에서 해석한다.
4. **고정 훅 지점.** `GenerationTask`(`beforeRequest`, `afterResponse`, `onYield`, `afterTools`)와 `ToolTask`(`beforeTool`, `afterTool`). 확장은 core가 정한 자리에만 끼어든다.
5. **충돌.** 같은 이름의 도구는 나중 확장이 이기고 `wrapTool`은 이긴 쪽을 감싼다.
6. **확장 자신의 상태.** `defineDoc` 문서를 core와 같은 commit에서 쓴다. 없으면 기본값으로 읽는다.

## 3. Chord

- plugin은 기능 하나이고 host 종류(server, worker, web)마다 facet 하나를 가진다.
- `defineRegistry`가 기여 테이블이다(`conflict: "error"` 선택 가능). 코드 버전마다 완전한 테이블이 있고, 시작한 작업은 옛 테이블을 계속 쓴다.
- Durable 확장도 Chord 레지스트리에 등록하는 방식으로 기여한다(`durableRegistry(host, Extensions)`). 진행 중인 Durable phase는 옛 snapshot, 다음 phase는 새 snapshot을 쓴다.

## 4. pi-coding-agent 확장 (다른 계약)

factory가 `ExtensionAPI`를 받아 `registerTool`, `pi.on(event)` 등으로 명령형 등록한다. factory 안에서 프로세스·소켓·타이머를 시작하지 않고 `session_start`에서 시작해 멱등 `session_shutdown`에서 닫는다. 배포는 npm·git·로컬 경로의 Pi package, 신뢰는 project trust로 관리한다. Pivot은 Durable 위에 서므로 따를 계약은 Durable 쪽이고, 이쪽은 수명 규칙과 배포 방식만 참고한다.

## 4.1 두 런타임은 Pi 안에서 이어지지 않는다

pi-durable 1.4.0에는 skills, prompt templates, MCP 연결, Pi package 로딩이 없다(README와 `dist` 검색. skill 문자열은 `dist/testing/env-conformance.js`에만 나온다). 반대로 pi-coding-agent의 `package.json`과 `dist`에는 pi-durable 참조가 없다. 따라서 Pi package의 자원(extensions, skills, prompts, themes)은 coding-agent 런타임에서만 그대로 동작하고, Durable 하네스에 실으려면 종류별로 바꿔야 한다. Pi package 형식은 `package.json`의 `pi` 키(`extensions`, `skills`, `prompts`, `themes`)이고, 설정에서 자원 종류별로 고를 수 있다(`packages.md`).

## 5. Pivot에 대한 시사점 (제안)

- Store·시계·모델·실행 환경은 **포트**, Source·Channel·Executor는 **plugin**이다. 이전 대화에서 넷을 모두 포트로 부른 것은 Pi 방식과 다르다.
- core 명령은 호스트 모듈 + 그것을 도구로 노출하는 Durable 확장 두 겹이 Pi 방식이다(`CodingTools`와 같은 모양).
- 기본 구현(Discord, Pi 대화 Executor, 허용 목록 검사)은 builtin plugin으로 두고 core에 넣지 않는다.
- Watchdog은 `defineTask` + `sleepUntil` 확장으로 core 변경 없이 붙일 수 있다.
- Worker 측 완료 확인은 Executor 대화에만 선택한 확장의 `onYield` 훅으로 표현할 수 있다(미실험).
- plugin이 없을 때 데이터는 유지하고 기다린다. superagent의 `source_not_installed`와 같은 결론이다.
- hot reload와 facet은 1st에 필요 없다. "시작한 작업은 옛 snapshot을 쓴다"는 규칙은 나중을 위해 기억한다.
