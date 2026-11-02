# OpenMausBot slice 5 — plugins-integrations-executors

기준 커밋: 7e28ea4174e1bd8e23175293862f011c469eb453 (로컬 checkout HEAD와 일치 확인). 모든 인용은 이 커밋의 permalink입니다. 테스트 파일은 읽기만 했고 실행하지 않았습니다. 구조와 README에서 RAM, 성능, 보안 보장을 끌어내지 않았습니다.

## 책임 지도와 핵심 소유권

- 드라이버 계약: 문서상 의도는 provider 드라이버를 파일 하나로 구현하고 `builtIn.ts`에 한 줄 등록하는 것입니다. https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/CONTRIBUTING.md#L107-L120 (Adding a provider driver)
- 등록 목록: `BUT_IN_DRIVERS`가 Grok, Gemini, Kimi, Droid, Cursor, OpenCode, Qwen, Hermes, Cline, CustomAcp, Pi, OpenAICompat, Claude, Codex 드라이버를 나열합니다. https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/server/drivers/builtIn.ts#L26-L41
- ACP 공통 계층: `createAcpDriver`가 드라이버 객체를 만듭니다. https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/server/drivers/acp/core.ts#L304-L330
- ACP 세션 종료: `closeSession`, `endUncancelled`가 세션과 공유 프로세스의 종료를 맡습니다. https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/server/drivers/acp/core.ts#L402-L432 , https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/server/drivers/acp/core.ts#L435-L454
- Codex 프로세스 슬롯: `spawnHoldingSlot`이 exit 또는 error 때 슬롯을 놓습니다. https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/server/drivers/codex-process.ts#L57-L66
- MCP 클라이언트(pi 확장): `StdioMcp`가 자식 프로세스를 띄우고 `dispose`가 끊습니다. https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/server/drivers/pi-mcp-extension.ts#L90-L120 , https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/server/drivers/pi-mcp-extension.ts#L289-L296
- MCP 게이트와 브리지: `runMcpBridge`와 `createGateInterceptor`. https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/server/mcp-bridge.ts#L132-L150 , https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/server/mcp-bridge.ts#L199-L230
- MCP 레지스트리: 서버 수 상한 `MAX_MCP_SERVERS = 20`. https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/server/mcp-registry.ts#L66-L72
- 커넥터(Composio): `mcpIntegration`, `relayMcp`. https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/server/composio.ts#L238-L278 , https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/server/composio.ts#L280-L300
- 채팅 앱: `createChatAppsMcp`(https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/server/chat-apps-mcp.ts#L101-L101), `hostedSlackManagement`(https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/server/hosted-slack.ts#L4-L14). Slack, Discord, Telegram 어댑터 구현은 이번 조사 경로에서 확인되지 않음.
- 컴퓨터 provider: `containerComputerAction`이 Local VM 생명주기 동작을 처리합니다. https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/server/container-computer.ts#L956-L1006 . `ComputerControl`은 상태 스냅샷 콜백을 관리합니다. https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/server/computer-control.ts#L39-L50

## 실제 호출 흐름

1. ACP 세션 종료: `createAcpDriver` (L304-L330) → 드라이버 `create` (L328) → `closeSession` (L402-L432)가 `session.acp.close()`를 호출한 뒤, `restartOnMcpChange`면 `retireChild`, 아니면 5초 타이머로 `killCliTree`를 부릅니다 (L425-L431). 이 hop 중 `killCliTree`의 내부는 읽지 않았습니다.
2. 커넥터 MCP 마운트: `sendTurn`의 `integrations.composio` → `mcpIntegration` (L238-L278)이 stdio 스펙(`process.execPath`, connectors proxy)과 토큰 env를 만듭니다 (L262-L276). 이 값이 ACP 자식의 `mcp.json`에 실리는 중간 경로는 소스에서 읽지 않았습니다. 대신 테스트가 그 결과를 단언합니다 (acp.test.ts L1117-L1141).
3. 도구 호출 게이트: `runMcpBridge`가 MCP 자식을 띄우고 (L202-L206), 입력 줄을 `intercept`로 넘깁니다 (L225-L228). `createGateInterceptor`는 `tools/call` 프레임만 `check`에 보내고, 나머지는 `forward`합니다 (L148-L149). 확인 결과가 거부면 `refuse` 경로로 갑니다. 거부 분기 본문은 이번 범위에서 확인하지 않았습니다.
4. Local VM 생성: `containerComputerAction("run")` (L956-L1006)이 현재 상태를 `before`로 읽고, 이미 있거나 이미지가 없거나 관리 대상이 아니면 409 오류를 던집니다 (L968-L991). 통과하면 `ensureVmWorkspace`와 `containerRunArgs`를 거쳐 `runner(runtime, args)`를 호출합니다 (L996-L1003). `ensureVmWorkspace`와 `containerRunArgs` 본문은 읽지 않았습니다.

## 근거 기반 발견

1. ACP 종료 정책은 "닫힘" 자체와 "프로세스 종료"를 구분합니다. `closeSession`은 `HEALTHY_CLOSE`에 없는 이유로 닫히면 `host.draining`을 세우고, 공유 프로세스에 다른 링크가 있으면 프로세스를 죽이지 않습니다 (core.ts L402-L421). 한계: 코드 경로만 읽었고, 실제 실행으로 확인하지 않았습니다.
2. 취소 무시 세션의 종료 규칙이 코드 주석으로 명시됩니다. "Only a confirmed session/close or the end of its process stops it" (core.ts L433-L434). `endUncancelled`는 session/close 확인이 없으면 `killCliTree(host.child)`로 넘어갑니다 (L435-L450). 한계: 실패 분기(L450-L453)는 메시지만 보고 흐름은 읽었습니다.
3. Composio stdio 스펙의 토큰 분리: 주석은 브리지에 부팅별 loopback 토큰만 준다고 적습니다 (composio.ts L266-L268). 한계: 이 주석은 의도이며, 토큰 범위를 실행으로 검증하지 않았습니다.
4. 게이트 직렬화: `createGateInterceptor` 주석은 검사가 비동기이므로 응답 순서를 맞추려고 큐를 쓴다고 설명합니다 (mcp-bridge.ts L131-L139). 한계: 큐 동작은 소스로만 확인했고, 동시 부하 시험은 없습니다.
5. 거부된 호출은 상류로 가지 않습니다. `mcp-gate.test.ts`의 "rejects a withheld call before upstream execution" 테스트는 `reply.json.calls` 파일이 없음을 단언합니다 (mcp-gate.test.ts L262-L275). 한계: 테스트 픽스처 상류이며, 실제 MCP 서버에 대한 보장은 아닙니다.
6. 원격 MCP를 가진 ACP 에이전트는 프록시 프로세스 없이 OpenMausBot 자체 서버 URL을 받습니다. 테스트가 `type: "http"` 항목과 `/api/internal/mcp-http/browser` 경로를 단언합니다 (acp.test.ts L1142-L1159). 한계: fake ACP 덤프에 대한 단언이며, 실제 Claude 또는 Codex 동작은 아닙니다.
7. `StdioMcp`는 `error`와 `exit` 모두를 `closeWithError`로 모아 대기 중인 요청을 reject합니다 (pi-mcp-extension.ts L110-L114). `dispose`는 `failAll` 뒤 `child.kill()`을 호출하고 결과를 기다리지 않습니다 (L289-L296). 한계: 자식이 kill 뒤에도 살아 있는지는 확인하지 않았습니다.
8. 레지스트리 목록은 env 값을 노출하지 않습니다. `listMcpServers` 테스트는 `envKeys`만 나오고 토큰 문자열이 없음을 단언합니다 (mcp-registry.test.ts L61-L75). 한계: 렌더러 쪽 소비 코드는 읽지 않았습니다.
9. Codex 재기동은 종료가 확인되지 않아도 재시도합니다. 테스트 제목이 그 동작을 설명하고, `killCliTree`를 `false`를 돌려주도록 모킹합니다 (codex.test.ts L2030-L2044). 한계: 모킹된 경로이며, 실제 프로세스 트리 정리는 확인하지 않았습니다.
10. 컨테이너 생명주기 가드는 상태 기반입니다. 잘못된 상태의 `start`, `stop`, `run`, `remove`는 409로 거절됩니다 (container-computer.ts L965-L991). 한계: 이 가드를 검증하는 테스트는 이번에 읽지 않았고, 실제 Docker 호출은 실행하지 않았습니다.

## 테스트 증거와 한계

- `server/drivers/acp/acp.test.ts` (L1117-L1179): Composio 마운트, 자체 MCP의 HTTP 엔드포인트화, Data MCP의 제외 옵션을 단언합니다. 단언은 fake ACP가 남긴 덤프 파일의 JSON 형태입니다. 실제 에이전트가 그 서버에 연결하는지는 증명하지 않습니다.
- `server/drivers/codex.test.ts` (L2030-L2046): 시작 실패 뒤 재기동 횟수와 `turn.retrying` 이벤트 수를 단언합니다. `killCliTree` 모킹이 있어 실제 종료 실패 경로는 증명하지 않습니다.
- `server/mcp-gate.test.ts` (L262-L275, L284-L301): 목록 페이지 필터, 거부된 호출의 상류 미실행, 예산 0일 때 deny 우선, 잘못된 scope에서 exit 1을 단언합니다. 실행 환경은 테스트 하네스이며, 실제 외부 MCP 서버에 대한 보장이 아닙니다.
- `server/mcp-registry.test.ts` (L13-L24, L56-L75): 명령 등록의 기본 비활성화와 env 값 비노출을 단언합니다. 실제 저장소 파일 쓰기나 암호화 여부는 단언하지 않습니다.
- 읽지 않은 테스트: Slack, Discord, Telegram 어댑터, `containerComputerAction`, `ComputerControl`에 대한 테스트는 이번 조사 경로에서 확인되지 않았습니다.

## 조사 경로와 미검토 범위

- 조사 경로: `CONTRIBUTING.md`, `server/drivers/builtIn.ts`, `server/drivers/acp/core.ts`, `server/drivers/acp/host.ts`(선언만), `server/drivers/codex-process.ts`, `server/drivers/pi-mcp-extension.ts`, `server/mcp-bridge.ts`, `server/mcp-registry.ts`, `server/composio.ts`, `server/chat-apps-mcp.ts`(선언만), `server/hosted-slack.ts`, `server/container-computer.ts`, `server/computer-control.ts`, 그리고 위 테스트 파일들.
- inspected paths에서 확인되지 않음: `server/drivers/index.ts` 경로가 존재하지 않았습니다.
- 미검토: `killCliTree` 본문, `ensureVmWorkspace`, `containerRunArgs`, Slack/Discord/Telegram 어댑터 본문, `mcp-gate.ts`의 거부 분기, 샌드박스 제공자 중 Cua 외 경로.
- 실행하지 않음: 대상 저장소의 테스트, 스크립트, 빌드는 모두 실행하지 않았습니다.
