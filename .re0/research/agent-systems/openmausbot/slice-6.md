# OpenMausBot slice 6 — profiles-isolation-observability-resources

고정 SHA `7e28ea4174e1bd8e23175293862f011c469eb453`의 로컬 체크아웃만 근거로 씁니다. 이 slice는 격리, 승인/권한, 관측(decision log, usage ledger), 리소스 제한 축만 다룹니다. 테스트는 읽기만 했고 실행하지 않았습니다. 문서는 문서화된 의도로, 소스 호출 경로는 실제 경로로, 테스트는 읽힌 호출과 단언으로 구분합니다. 부정 주장은 "inspected paths에서 확인되지 않음"으로만 씁니다. 구조와 README에서 RAM, 성능, 보안 보장을 끌어내지 않습니다.

## 책임 지도

- 승인 모드 값과 드라이버 지원: `shared/approval-mode.ts` (`APPROVAL_MODES`, `supportsApprovalMode`), [L5](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/shared/approval-mode.ts#L5-L5), [L18](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/shared/approval-mode.ts#L18-L18)
- 위임된 승인 레벨: `server/auto-approve.ts` (`approvalModeForOrigin`, `delegatedApprovalMode`), [L30-L33](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/server/auto-approve.ts#L30-L33), [L40-L59](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/server/auto-approve.ts#L40-L59)
- 권한 브로커 프록시: `server/permission-proxy.ts` (MCP stdio 서버, 도구 범위 env), [L9-L12](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/server/permission-proxy.ts#L9-L12)
- 자동 답변 가능 여부: `server/drivers/permission-command.ts` (`answersAlone`), [L29-L32](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/server/drivers/permission-command.ts#L29-L32), 안전 바닥 판정은 `server/safety-floor-gate.ts` (`safetyFloorClears`, [L88-L90](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/server/safety-floor-gate.ts#L88-L90))
- 결정 기록: `server/decision-log.ts` (`appendDecision`, `writeDecision`, `pruneDecisions`)
- 사용량 기록: `server/usage-ledger.ts` (`appendUsage`), 추적 읽기는 `server/usage-trace/recorder.ts`, `server/usage-trace/ledger.ts`
- 작업 공간 디렉터리: `server/workspace.ts` (`ensureTaskWorkspace`, `ensureWorkspace`)
- 컨테이너 PID 상한: `server/container-limits.ts` (`raisePidsLimit`)
- 커넥티드 앱 grant 노출: `server/cloud-connections-prompt.ts`, `server/bot-overview.ts` (`grantsSummary`)
- 엔진 한도 시 백업 전환: `server/limit-failover.ts` (`limitBackupAllowed`)

## 실제 호출 흐름

1. Claude 드라이버가 턴에 `toolScope`가 있을 때만 `OMB_PERMISSION_TOOL_SCOPE`를 env로 넘깁니다. [`server/drivers/claude.ts` L1173](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/server/drivers/claude.ts#L1173-L1173)
2. 프록시 `server/permission-proxy.ts`는 그 env를 파싱해 `ask_user` 허용 여부를 정합니다 ([L9-L12](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/server/permission-proxy.ts#L9-L12)). 대기 중인 요청은 unix socket 브로커로 넘어갑니다.
3. 브로커 연결이 `error` 또는 `close`로 끊기면 `dead` 핸들러가 대기 중인 모든 요청을 `deny`로 해결합니다 ([L26-L31](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/server/permission-proxy.ts#L26-L31)). 거부 메시지는 [L28](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/server/permission-proxy.ts#L28-L28)에 있습니다.
4. 결정이 나면 호출자가 `appendDecision(DATA_DIR, row)`를 부릅니다. 예는 [`server/index.ts` L9396](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/server/index.ts#L9396-L9396)입니다.
5. `appendDecision` ([L119-L135](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/server/decision-log.ts#L119-L135))는 secret을 redact하고 디렉터리별 큐에 넣은 뒤 바로 반환합니다. 쓰기 실패는 `.catch(() => {})`로 삼킵니다. 주석은 "A full disk must not turn into denied tools."입니다 ([L118](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/server/decision-log.ts#L118-L118)).
6. `writeDecision` ([L108-L116](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/server/decision-log.ts#L108-L116))가 `<data>/decisions/YYYY-MM.ndjson`에 mode 0o600으로 append합니다. 한 시간 간격으로 `pruneDecisions` ([L142-L154](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/server/decision-log.ts#L142-L154))를 부릅니다.
7. 사용량은 [`server/index.ts` L1409](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/server/index.ts#L1409-L1409)의 `appendUsage(DATA_DIR, booked)`가 기록합니다. `appendUsage` ([L102-L128](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/server/usage-ledger.ts#L102-L128))는 `Promise<boolean>`을 반환하고, 파일 쓰기는 [L130-L133](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/server/usage-ledger.ts#L130-L133)에서 mode 0o600입니다.
8. PID 상한: [`server/container-computer.ts` L583](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/server/container-computer.ts#L583-L583)과 [`server/vps-computer.ts` L563](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/server/vps-computer.ts#L563-L563)이 `raisePidsLimit`를 부릅니다. 함수는 현재 값이 512일 때만 `docker update --pids-limit 4096`을 컨테이너당 한 번 시도합니다 ([L11-L19](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/server/container-limits.ts#L11-L19), 상수 [L3](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/server/container-limits.ts#L3-L3)).

## 세 종류 근거 분리

**문서화된 의도 (docs/comments)**
- 새 봇과 새 스레드는 Full access로 시작하고, 호스팅 회사 워크스페이스의 기본값은 Ask입니다 ([`docs/approval-levels.md` L12-L19](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/docs/approval-levels.md#L12-L19)).
- 커넥티드 앱 도구 grant는 봇마다 적용되고, grant 없는 도구는 모델에 제공되지 않으며, 허용과 거부는 decision log에 기록된다고 씁니다. 가져온 봇은 grant 없이 시작합니다 ([`apps/docs/content/docs/security/permissions-and-secrets.mdx` L25-L27](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/apps/docs/content/docs/security/permissions-and-secrets.mdx#L25-L27)).
- decision log 헤더는 파일 권한 0600, redact, fire-and-forget을 명시하고, ask_bot 피어 승인 카드는 포함하지 않는다고 적습니다 ([`server/decision-log.ts` L1-L3](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/server/decision-log.ts#L1-L3)).
- 작업 공간 주석은 "Directory organization, not a shell sandbox."라고 스스로 밝힙니다 ([`server/workspace.ts` L20](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/server/workspace.ts#L20-L20)).

**실제 소스 경로 (call chain)**
- 커넥티드 앱 프롬프트 목록은 `bot.composio === false`이면 빈 배열, 아니면 `Object.keys(bot.connectorTools ?? {})`입니다 ([`server/cloud-connections-prompt.ts` L61](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/server/cloud-connections-prompt.ts#L61-L61)). 목록의 단위가 서비스 키입니다.
- 커넥티드 앱 도구 호출은 서버 MCP 경로에서 `connectorCallFromFrame`으로 분류하고 `evaluateConnectorTools(call.names, currentSender.connectorTools, serviceSlugs)`로 판정합니다. 거부 판정은 `appendDecision`에 `decision: "auto-denied"`, `source: "connector-scope"`로 기록됩니다 ([`server/index.ts` L14866-L14900](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/server/index.ts#L14866-L14900)). 디스패치 직전에 같은 판정을 한 번 더 합니다 ([`server/index.ts` L14990-L15005](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/server/index.ts#L14990-L15005)).
- `ensureWorkspace`는 memory 디렉터리를 0o700, `MEMORY.md`를 0o600으로 만듭니다 ([L70-L77](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/server/workspace.ts#L70-L77)).
- `ensureTaskWorkspace`는 id를 `^[A-Za-z0-9_-]{1,128}$`로 검증하고 0o700으로 mkdir합니다 ([L21-L28](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/server/workspace.ts#L21-L28)). 이 함수의 호출자는 inspected paths에서 확인되지 않음.
- 엔진 간 백업 전환은 같은 엔진, 그리고 같은 구독 엔진의 다른 로그인을 막습니다. 종량제 키가 있으면 허용합니다 ([`server/limit-failover.ts` L18-L25](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/server/limit-failover.ts#L18-L25)).
- 자동 승인이 `unreadable` 명령이면 판정을 `approve: null`로 바꿔 사람 카드로 넘깁니다 ([`server/safety-floor-gate.ts` L98-L100](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/server/safety-floor-gate.ts#L98-L100)).

**테스트 단언 (읽기만, 실행하지 않음)**
- [`server/approval-mode.test.ts` L44-L46](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/server/approval-mode.test.ts#L44-L46): 모든 built-in driver에서 `full` 지원을 단언합니다.
- [`server/decision-log.test.ts` L61](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/server/decision-log.test.ts#L61-L61)은 `STRIPE_API_KEY` 형태의 secret 문자열을 넣는 호출입니다. 단언 본문은 이번 범위에서 읽지 않았습니다.
- [`server/usage-ledger.test.ts` L80](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/server/usage-ledger.test.ts#L80-L80)은 음수와 NaN 입력을 넣는 호출입니다. 단언 본문은 읽지 않았습니다.

## 확인되지 않은 것과 한계

- 문서의 "grant 없는 도구는 모델에 제공되지 않음"은 확인되지 않았습니다. 확인한 것은 호출 시점 판정(`evaluateConnectorTools`)뿐이고, 모델에 보내는 도구 목록에서 그 도구를 빼는 경로는 inspected paths에서 확인되지 않음.
- `ensureTaskWorkspace` 호출자, 도구 grant 저장 경로는 inspected paths에서 확인되지 않음.
- 격리 강도는 코드로 보장되지 않습니다. 소스 주석이 셸 샌드박스가 아니라고 말합니다.
- PID 상한 4096과 메모리 파일 상한(200줄, 24,000 bytes)은 설정 값입니다. 실제 자원 사용량은 이 slice에서 측정하지 않았고, 성능이나 안정성 보장으로 읽지 않습니다.
- 로그 위치(`logs.mdx`)와 `docs/runtime-contract.md`는 이번 파일에서 인용하지 않았습니다.
