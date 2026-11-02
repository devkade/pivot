# Rakazo slice 5 — plugins-integrations-executors

고정 커밋: `ee157300cf5ef2bfc1ae5fd7ba08ea7423a94e08` (로컬 checkout `git rev-parse HEAD`와 일치 확인). 링크는 같은 SHA의 blob permalink이며 줄 범위는 로컬 파일 기준이다. 테스트는 읽기만 했고 실행하지 않았다.

## 책임 지도와 핵심 소유권

- 어댑터 슬롯: `AdapterRegistry`가 slot 문자열로 어댑터를 저장하고 조회한다 (`register`/`get`/`tryGet`, https://github.com/elie222/rakazo/blob/ee157300cf5ef2bfc1ae5fd7ba08ea7423a94e08/packages/adapter-kit/src/registry.ts#L4-L18). slot 목록은 `slots`에 있다 (https://github.com/elie222/rakazo/blob/ee157300cf5ef2bfc1ae5fd7ba08ea7423a94e08/packages/adapter-kit/src/registry.ts#L21-L40).
- 실행 의존성 묶음: `ExecutorDeps`가 `runtime`, `sandbox`, `messaging`, `mcpStdio`, `cloudAgent`를 한 객체로 주입한다 (https://github.com/elie222/rakazo/blob/ee157300cf5ef2bfc1ae5fd7ba08ea7423a94e08/packages/adapters/src/executor-deps.ts#L28-L77).
- Sandbox 선택: `createSandboxProvider`가 kind 문자열을 switch한다 (https://github.com/elie222/rakazo/blob/ee157300cf5ef2bfc1ae5fd7ba08ea7423a94e08/packages/adapters/src/sandbox-factory.ts#L56-L92). 키가 없으면 `missingRemoteKey`가 `NoneSandboxProvider`를 돌려준다 (https://github.com/elie222/rakazo/blob/ee157300cf5ef2bfc1ae5fd7ba08ea7423a94e08/packages/adapters/src/sandbox-factory.ts#L47-L54).
- MCP stdio 정책: `McpStdioPolicy`, `mcpStdioAvailable`, `mcpStdioRefusal`이 같은 블록에 있다 (https://github.com/elie222/rakazo/blob/ee157300cf5ef2bfc1ae5fd7ba08ea7423a94e08/packages/adapters/src/mcp-transport.ts#L275-L287).
- Chat 채널 inbound: `createMessagingInboundHandler`가 direct와 channel 이벤트를 나눈다 (https://github.com/elie222/rakazo/blob/ee157300cf5ef2bfc1ae5fd7ba08ea7423a94e08/apps/api/src/messaging-inbound.ts#L86-L94).
- Executor 종류: Codex app server, Claude Code, ACP CLI 실행기 코드는 inspected paths에서 확인되지 않음. Codex는 `openai-codex` 모델 provider 카탈로그로만 확인된다 (https://github.com/elie222/rakazo/blob/ee157300cf5ef2bfc1ae5fd7ba08ea7423a94e08/apps/api/src/router.test.ts#L5087-L5087).

## 실제 호출 흐름

1. MCP stdio 실행 경계: 등록 시 `mcpStdioRefusal`이 호출된다 (https://github.com/elie222/rakazo/blob/ee157300cf5ef2bfc1ae5fd7ba08ea7423a94e08/apps/api/src/mcp-servers.ts#L99-L99) → 정책 검사 (https://github.com/elie222/rakazo/blob/ee157300cf5ef2bfc1ae5fd7ba08ea7423a94e08/packages/adapters/src/mcp-transport.ts#L282-L287) → 실행 전 `stdioParams`가 allowlist를 다시 확인하고 throw한다 (https://github.com/elie222/rakazo/blob/ee157300cf5ef2bfc1ae5fd7ba08ea7423a94e08/packages/adapters/src/mcp-transport.ts#L289-L292). 같은 refusal은 connector에서도 호출된다 (https://github.com/elie222/rakazo/blob/ee157300cf5ef2bfc1ae5fd7ba08ea7423a94e08/packages/adapters/src/mcp-connector.ts#L1013-L1013).
2. Sandbox 공급: `ExecutorDeps.sandbox`에 주입된다 (https://github.com/elie222/rakazo/blob/ee157300cf5ef2bfc1ae5fd7ba08ea7423a94e08/packages/adapters/src/executor-deps.ts#L34-L34) ← `host-aware-sandbox`가 `createSandboxProvider`를 호출한다 (https://github.com/elie222/rakazo/blob/ee157300cf5ef2bfc1ae5fd7ba08ea7423a94e08/packages/adapters/src/host-aware-sandbox.ts#L41-L41) → kind switch (https://github.com/elie222/rakazo/blob/ee157300cf5ef2bfc1ae5fd7ba08ea7423a94e08/packages/adapters/src/sandbox-factory.ts#L56-L92).
3. Run 위임: `executor.ts`가 `deps.runtime.run(...)`을 호출하고 `onUsage`에서 `recordUsage`를 건다 (https://github.com/elie222/rakazo/blob/ee157300cf5ef2bfc1ae5fd7ba08ea7423a94e08/packages/adapters/src/executor.ts#L1369-L1385). `runtime` 구현체의 정의와 등록 위치는 inspected paths에서 확인되지 않았다.
4. Inbound chat: direct 이벤트는 `messagingIdentity`를 provider와 address로 조회한다 (https://github.com/elie222/rakazo/blob/ee157300cf5ef2bfc1ae5fd7ba08ea7423a94e08/apps/api/src/messaging-inbound.ts#L96-L108). installation space가 다르면 조용히 return한다 (같은 범위).

## 근거 기반 발견

1. Sandbox kind가 알 수 없는 값이면 throw한다 (`sandbox-factory.ts` `createSandboxProvider` default 분기, https://github.com/elie222/rakazo/blob/ee157300cf5ef2bfc1ae5fd7ba08ea7423a94e08/packages/adapters/src/sandbox-factory.test.ts#L70-L70 에서 assert). 한계: 테스트 이름과 assert 줄만 읽었고 실행하지 않았다.
2. 원격 sandbox 키가 없으면 실패 대신 `none` provider로 폴백한다 (`missingRemoteKey`, https://github.com/elie222/rakazo/blob/ee157300cf5ef2bfc1ae5fd7ba08ea7423a94e08/packages/adapters/src/sandbox-factory.ts#L47-L54). 테스트 L28-L31이 e2b, daytona, createos, boat에서 `describe().id`가 `none`임을 assert한다. 한계: 상위 호출자가 이 폴백을 어떻게 처리하는지는 미확인이다.
3. MCP stdio는 두 겹으로 막힌다: 정책 (`enabled` 그리고 allowlist 비어있지 않음, https://github.com/elie222/rakazo/blob/ee157300cf5ef2bfc1ae5fd7ba08ea7423a94e08/packages/adapters/src/mcp-transport.ts#L277-L279)과 command allowlist (`stdioParams`, https://github.com/elie222/rakazo/blob/ee157300cf5ef2bfc1ae5fd7ba08ea7423a94e08/packages/adapters/src/mcp-transport.ts#L289-L292). 한계: 모든 연결 경로를 전수 확인하지 않았다.
4. stdio 환경변수 키는 정규식 `^[A-Za-z_][A-Za-z0-9_]*$`로 거른다 (https://github.com/elie222/rakazo/blob/ee157300cf5ef2bfc1ae5fd7ba08ea7423a94e08/packages/adapters/src/mcp-transport.ts#L298-L299). 한계: 값은 검사하지 않으며, 보안 보장으로 읽으면 안 된다.
5. `ExecutorDeps.mcpStdio`는 "absent runs none"이라고 문서화되어 있다 (https://github.com/elie222/rakazo/blob/ee157300cf5ef2bfc1ae5fd7ba08ea7423a94e08/packages/adapters/src/executor-deps.ts#L70-L71). 이것은 문서화된 의도이며, 기본값 주입 코드는 이 slice에서 확인하지 않았다.
6. `messaging`이 없으면 identity 조회가 0번이라는 주석이 있다 (https://github.com/elie222/rakazo/blob/ee157300cf5ef2bfc1ae5fd7ba08ea7423a94e08/packages/adapters/src/executor-deps.ts#L59-L60). 한계: 이 주석을 실행 경로에서 확인하지 않았다.
7. 어댑터 조회는 없으면 throw한다 (`get`, https://github.com/elie222/rakazo/blob/ee157300cf5ef2bfc1ae5fd7ba08ea7423a94e08/packages/adapter-kit/src/registry.ts#L8-L14). 한계: 어느 slot이 실제로 등록되는지는 `apps/api/src/app.ts` 등을 읽지 않아 미확인이다.
8. Codex 관련 테스트 블록은 "codex catalog auth"와 "codex live catalog"로 나뉜다 (https://github.com/elie222/rakazo/blob/ee157300cf5ef2bfc1ae5fd7ba08ea7423a94e08/apps/api/src/router.test.ts#L5175-L5175). 한계: 이 블록은 모델 노출 테스트이며, executor 실행 테스트가 아니다. 본문은 읽지 않았다.

## 테스트 증거와 한계

- `sandbox-factory.test.ts` (https://github.com/elie222/rakazo/blob/ee157300cf5ef2bfc1ae5fd7ba08ea7423a94e08/packages/adapters/src/sandbox-factory.test.ts#L15-L70): `fake`, `none`, 빈 문자열이 `none`이 되는 것, 원격 키 누락 시 `none` 폴백, `desktop` throw, `kubernetes` 생성, `bogus` throw를 assert한다. 키 `test-createos-key`와 `test-boat-key`로 생성 시 id가 바뀌는 것도 본다 (L39-L41). 한계: 읽기만 했고 실행하지 않았다. 실제 원격 provider 호출은 증명하지 않는다.
- `mcp-transport.test.ts` (https://github.com/elie222/rakazo/blob/ee157300cf5ef2bfc1ae5fd7ba08ea7423a94e08/packages/adapters/src/mcp-transport.test.ts#L31-L31): describe 이름 "MCP transport seam"만 확인했다. assert 본문은 읽지 않았다.
- `sandbox-conformance.test.ts` (https://github.com/elie222/rakazo/blob/ee157300cf5ef2bfc1ae5fd7ba08ea7423a94e08/packages/adapters/src/sandbox-conformance.test.ts#L37-L37): describe 이름만 확인했다. 어떤 provider를 대상으로 하는지는 미확인이다.
- 증명하지 않는 것: 실제 MCP 서버 연결, 샌드박스 격리, 실행기 lifecycle, 메모리와 성능, 보안 경계.

## 조사 경로와 미검토 범위

- 확인 명령: `git rev-parse HEAD`, `git ls-files` 필터, `git grep`으로 `app-server|codex|acp|claude-code`를 `packages`와 `apps/api/src`에서 검색했다. 결과는 상위 70줄에서 잘렸다. 그 범위에서 app-server, ACP, Claude Code 실행기 매칭은 확인되지 않았다.
- 호출자 검색: `createSandboxProvider(`, `mcpStdioRefusal`, `mcpStdioAvailable`의 호출 위치를 `git grep`으로 확인했다.
- 미검토: `pi-runtime.ts`, `pi-session.ts`, `remote-mcp.ts`, `messaging-webhook.ts`, `plugin-catalog.ts`, `plugin-marketplace.ts`, `railway-sandbox.ts`, `AgentRuntime` 인터페이스 정의. `export interface AgentRuntime` 검색은 `packages/adapter-kit/src`에서 결과가 없었다. 다른 경로의 정의는 미확인이다.
