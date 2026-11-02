# supervisor-bot 3종이 Ragna 미결 질문에 주는 증거

## 범위

이 문서는 OpenBot(`5a3d0806`), OpenMausBot(`7e28ea41`), Rakazo(`ee157300`)의 고정 커밋에서 확인한 내용이 Ragna의 열린 설계 질문에 어떤 근거가 되는지 정리한다. 채택 계획이나 순위가 아니다. 근거는 각 저장소의 `report.md`, `verification.md`, `architecture.md`가 고정 SHA에서 다시 읽은 줄 범위만 쓴다. 근거는 세 종류로 나눠 적는다. **[문서]**는 docs·주석·프롬프트에 적힌 의도, **[경로]**는 소스에서 따라간 호출, **[테스트]**는 읽기만 하고 실행하지 않은 assertion이다. "확인되지 않음"은 inspected paths 안에서만 한 말이며 저장소 전체에 없다는 주장이 아니다. RAM·성능·보안 보장은 하지 않는다.

## Ragna 현재 합의 요약

- **M1:** 대화와 작업 하나를 함께 진행하고 기본 관측성을 갖춘다. 메모([`iteration/v2-pi-native-gateway/re0-memo.md`](../../../iteration/v2-pi-native-gateway/re0-memo.md))는 상태를 "진행·답변 대기·blocked·완료·실패·취소"로 구분하고, "로그/trace는 업무 상태 정본을 대신하지 않"는다고 적는다.
- **M2 lead–lane:** 같은 메모에 따르면 "lead가 검증기준을 갖춰야 lane에 맡길 수 있다." 또 "lane의 완료 보고는 완료 확정이 아니라 검증 요청이다." 방향이 바뀌면 "lead가 목표·제약·검증기준을 함께 갱신해 lane에 전달"하고 "결과는 변경된 기준으로 검증한다." 기본 구조는 Lead → lane supervisor → 선택적 subagents다.
- **잠정 M3:** profile별 독립 lightweight gateway다([`comparison.md`](../comparison.md) 범위 절). 통합 기능을 M2와 M3 중 어디에 둘지는 정하지 않았다.
- **보류:** 위임 시점과 대상의 선택 기준, 맥락 전달 범위, lane의 추가 맥락 요청 계약, 반복 검증 실패의 재시도 한도와 에스컬레이션, 스케줄링과 동시성 한도, 프로세스와 Durable 배치([`plan.md`](../../../iteration/v2-pi-native-gateway/plan.md), [`story-cases.md`](../../../iteration/v2-pi-native-gateway/story-cases.md)). 아래 증거로 보류 정책을 대신 확정하지 않는다.

## 질문별 새 증거

### Q1. M1에서 결과를 전달했다는 최소 근거와 정본

- **뒷받침:** Rakazo는 team chat 전달 lease가 만료된 행에 handle이 없으면 다시 보내지 않고 `delivered` + `unconfirmed`로 정산한다. 주석은 "Prefer a lost reply over a duplicate post"다 [경로] ([team-chat-bridge.ts L1524-L1540](https://github.com/elie222/rakazo/blob/ee157300cf5ef2bfc1ae5fd7ba08ea7423a94e08/apps/api/src/team-chat-bridge.ts#L1524-L1540)). 전달됨과 전달 확인을 서로 다른 사실로 남기는 사례다. OpenBot은 이벤트, projection, receipt를 한 트랜잭션으로 쓴다 [경로] ([database-core.ts L108-L166](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/backend/database/database-core.ts#L108-L166)). 롤백은 테스트로만 단언된다 [테스트] ([openbot-database.test.ts L281-L307](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/backend/openbot-database.test.ts#L281-L307)).
- **반례:** OpenBot의 `TraceFile`은 버퍼가 넘치면 줄을 버리는 진단용 기록이다 [경로] ([trace-file.ts L9-L34](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/main/trace-file.ts#L9-L34)). OpenMausBot의 `appendDecision`은 쓰기 실패를 삼킨다 [경로] ([decision-log.ts L118-L135](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/server/decision-log.ts#L118-L135)). 같은 저장소의 작업 뷰는 failed/stalled를 저장값이 아니라 activity에서 파생한다 [경로] ([job-view.ts L118-L123](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/server/job-view.ts#L118-L123)). trace나 결정 로그를 완료 정본으로 쓰면 안 된다는 Ragna 합의와 맞는 반례다.
- **남은 미지:** 세 저장소 모두 provider 도달 여부를 확인하지 못했다. 사용자가 실제로 읽었는지를 기록하는 경로도 inspected paths에서 확인되지 않았다.

### Q2. M2 lane 독립성이 먼저 필요한 이유

- **뒷받침:** Rakazo는 run 실행 상태와 소유권을 Postgres 행의 lease와 fence로 둔다. 진행 중 Promise는 프로세스 메모리에 있어 재시작하면 DB 스캔으로 다시 찾는다 [경로] ([executor.ts L224-L249](https://github.com/elie222/rakazo/blob/ee157300cf5ef2bfc1ae5fd7ba08ea7423a94e08/packages/adapters/src/executor.ts#L224-L249)). 작업 identity와 실패 경계를 처리 과정과 분리한 사례다.
- **반례:** OpenBot 코드의 "lane"은 agent의 자기 chat 또는 task 하나를 뜻하고 독립 프로세스가 아니다 [경로] ([boot-recovery.ts L146-L150](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/backend/agent/boot-recovery.ts#L146-L150)). OpenMausBot의 ACP `endUncancelled`는 Stop을 무시한 세션 때문에 같은 공유 프로세스의 다른 세션 turn까지 끝낼 수 있다고 적는다 [경로+주석] ([acp/core.ts L402-L454](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/server/drivers/acp/core.ts#L402-L454)). executor 프로세스를 공유하면 Ragna의 "한 lane의 정체가 다른 lane을 막지 않는다"는 전제가 executor 층에서 깨질 수 있다는 직접 증거다. OpenMausBot의 task workspace는 "Directory organization, not a shell sandbox."다 [주석] ([workspace.ts L20-L28](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/server/workspace.ts#L20-L28)).
- **남은 미지:** 사용자가 요구하는 독립성이 무엇인지(context, credential, workspace, 프로세스 장애) 정해지지 않았다. 세 저장소의 동시 경합 동작은 실행으로 확인하지 않았다.

### Q3. Dispatch 전 검증기준의 최소 기록·전달 계약

- **뒷받침:** OpenBot의 `channel_assign`/`channel_transfer`는 `expectedResult`를 필수 필드로 요구한다 [경로] ([channel-service.ts L2209-L2225](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/backend/channel-service.ts#L2209-L2225)). OpenMausBot의 `enqueue`는 `doneWhen`을 전달한다 [경로] ([runtime-coordinator.ts L209](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/server/runtime-coordinator.ts#L209-L209)). 위임 단위에 기준 필드를 붙이는 형태는 두 시스템에 모두 있다.
- **반례:** OpenBot의 `expectedResult`는 공백이 아니고 100,000자 이하인지만 검사되며 담당자 프롬프트의 한 줄로 전달된다. Ragna가 요구하는 "기준이 불명확하면 사용자와 먼저 구체화"하는 게이트에 해당하는 경로는 확인되지 않았다. OpenMausBot의 `doneWhen`이 판정에 쓰이는 곳은 읽지 않았다.
- **남은 미지:** 기준이 바뀌었을 때의 버전과 stale verdict 처리는 세 저장소에서 확인되지 않았다. OpenMausBot은 `rework` 모드가 새 assignment id를 만든다 [테스트] ([scenarios.test.ts L229-L262](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/server/runtime/scenarios.test.ts#L229-L262)). 이것이 기준 변경의 전파인지, 같은 기준으로 다시 시도하는 것인지는 구분되지 않는다.

### Q4. Lead의 결과 검증에 필요한 산출물과 근거

- **뒷받침:** OpenMausBot의 `composeReport`는 보고를 "own account, not verification"으로 표시한다. `composeResume`은 brief 기준으로 검토하라는 문장과 "evidence to check"를 넣는다 [경로, 프롬프트 문구] ([envelope.ts L134-L145](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/server/runtime/envelope.ts#L134-L145), [L163-L172](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/server/runtime/envelope.ts#L163-L172)). Ragna의 "완료 보고 = 검증 요청" 합의와 가장 가까운 표현이다. 불변식 I3는 같은 brief를 rework 없이 반복하면 문제로 기록한다 [경로] ([invariants.ts L101-L108](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/server/runtime/invariants.ts#L101-L108)).
- **반례:** OpenMausBot의 `run`은 `host.run`을 호출하고 반환값을 분류할 뿐이며, 이 함수 안에 검토 게이트는 없다 [경로] ([runtime-coordinator.ts L472-L498](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/server/runtime-coordinator.ts#L472-L498)). OpenBot의 검토는 "회신이 요청에 답하는지 확인하라"는 prompt 지시뿐이다 [문서] ([developer-instructions.ts L253-L254](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/backend/agent/developer-instructions.ts#L253-L254)). Rakazo의 "supervisor"는 컨테이너 관리 서비스이고 결과 판정 경로는 확인되지 않았다. 세 시스템 모두 수락을 모델의 판단에 맡긴다.
- **남은 미지:** 모델이 실제로 근거를 대조하는지는 세 저장소 모두 미확인이다. 반복 실패 한도는 Ragna에서 보류된 정책이므로 OpenBot의 `CHANNEL_ASSIGNMENT_LIMIT` 자동 일시정지를 그 답으로 읽지 않는다.

### Q5. Integration 또는 독립 gateway를 고려할 trigger evidence

- **뒷받침:** OpenBot은 `AgentClient` 아래 Codex app-server와 범용 `AcpConnection`을 둔다 [경로] ([agent-client.ts L15](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/backend/agent-client.ts#L15-L15), [acp-connection.ts L53](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/backend/acp-connection.ts#L53-L53)). OpenMausBot은 driver 목록으로 엔진 CLI를 고른다 [경로] ([builtIn.ts L26-L41](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/server/drivers/builtIn.ts#L26-L41)). 두 시스템 모두 Ragna의 "기존 하네스를 lane supervisor로 연결"하는 가설과 가까운 heterogeneous executor 사례다.
- **반례:** OpenBot은 executor마다 격리 수단이 다르다. 주석에 따르면 일부 실행기의 OS sandbox는 macOS에서만 동작한다 [문서] ([process-confinement.ts L8-L18](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/backend/process-confinement.ts#L8-L18)). Rakazo는 원격 sandbox 키가 없으면 실패하지 않고 `none`으로 떨어진다 [경로+테스트] ([sandbox-factory.ts L47-L56](https://github.com/elie222/rakazo/blob/ee157300cf5ef2bfc1ae5fd7ba08ea7423a94e08/packages/adapters/src/sandbox-factory.ts#L47-L56)). 세 저장소 모두 profile별 독립 gateway 프로세스 모델은 확인되지 않았다. OpenBot의 profile은 개발용 userData 이름 선택이다 [경로] ([development-profile.ts L35-L42](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/main/development-profile.ts#L35-L42)).
- **남은 미지:** executor별 취소, 복구, 결과 계약이 같은지에 대한 증거가 없다. M3의 trigger로 쓸 자원 측정값도 없다.

### v2 열린 항목: 재시작 복구와 lead↔lane 상태 대조

- **뒷받침:** OpenMausBot의 `Runtime.open()`은 상태별로 처리를 나눈다. `needs_input`은 다시 park하고, 자식을 내보낸 노드는 cut 처리한다. 바깥 행위가 있으면 `failed(interrupted)`로 두고, 그 밖의 노드는 한 번만 다시 실행한다 [경로] ([runtime.ts L78-L120](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/server/runtime/runtime.ts#L78-L120)) [테스트] ([runtime.test.ts L339-L346](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/server/runtime/runtime.test.ts#L339-L346)). Ragna SC-07의 "답변 대기 유지, 취소 비부활"과 구조가 가깝다. OpenBot은 provider에서 turn 기록을 복구하지 못하면 delivery를 `interrupted`로 정산하고, 조회가 실패하면 보수적 결과를 유지한다는 주석("never replay side effects")을 둔다. completed/failed로 복구되면 그 결과로 정산한다 [경로] ([boot-recovery.ts L236-L245](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/backend/agent/boot-recovery.ts#L236-L245)).
- **반례:** OpenMausBot은 바깥 행위 포트가 없으면 "the turn reruns once"다 [주석] ([types.ts L299-L300](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/server/runtime/types.ts#L299-L300)). 바깥 행위를 놓치면 재실행으로 이어질 수 있다. Rakazo의 claim where는 fence를 비교하지 않는다 [경로] ([takeover-resume.ts L60-L65](https://github.com/elie222/rakazo/blob/ee157300cf5ef2bfc1ae5fd7ba08ea7423a94e08/packages/adapters/src/takeover-resume.ts#L60-L65)). `assertRunCanWriteHistory`는 run 존재와 cancelled 여부만 본다 ([messages.ts L112-L129](https://github.com/elie222/rakazo/blob/ee157300cf5ef2bfc1ae5fd7ba08ea7423a94e08/packages/db/src/messages.ts#L112-L129)).
- **남은 미지:** 세 저장소 모두 실제 kill/restart 실험은 하지 않았다. "lead 기록과 lane 실제 상태의 불일치" 같은 양방향 대조 모델은 확인되지 않았다.

### v2 열린 항목: 취소 범위와 lead 응답성

- **뒷받침:** Rakazo의 `stopThreadRuns`는 thread를 잠그고 활성 run을 `cancelled`로 쓴다. worker는 이벤트마다 lease를 확인하는 협력형으로 중단한다 [경로] ([thread-target.ts L1431-L1448](https://github.com/elie222/rakazo/blob/ee157300cf5ef2bfc1ae5fd7ba08ea7423a94e08/apps/api/src/thread-target.ts#L1431-L1448), [run-turn.ts L123-L127](https://github.com/elie222/rakazo/blob/ee157300cf5ef2bfc1ae5fd7ba08ea7423a94e08/packages/adapters/src/run-turn.ts#L123-L127)). 취소 요청 기록과 실제 중단이 서로 다른 시점이라는 Ragna 표와 맞는다. OpenBot의 `interrupt_agent`는 대상 turn의 모든 delivery가 호출자에게서 왔을 때만 허용된다 [경로] ([agent-interrupt-tool.ts L95-L103](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/backend/agent/agent-interrupt-tool.ts#L95-L103)). 취소 권한을 위임한 쪽으로 제한한 사례다.
- **남은 미지:** 이벤트가 없는 구간에서 중단 감지가 얼마나 늦는지, 그리고 lead turn 종료가 lane으로 잘못 전파되지 않는지는 확인되지 않았다.

## lead–lane/supervisor 패턴 대조 표

| system | owner/supervisor role | delegation unit | acceptance/rework mechanism | recovery | isolation |
|---|---|---|---|---|---|
| OpenBot | 채널 `leadAgentId`. 검증은 멤버인지 확인뿐이다 ([ipc-chat-channels.ts L185-L189](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/packages/contracts/src/ipc-chat-channels.ts#L185-L189)) | 채널 task(`ownerAgentId`, `expectedResult`, dependencies) ([channel-service.ts L2209-L2225](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/backend/channel-service.ts#L2209-L2225)) | prompt 지시로 후속 질문 하나. pass/fail 기록은 확인되지 않음 ([developer-instructions.ts L253-L254](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/backend/agent/developer-instructions.ts#L253-L254)) | delivery를 `interrupted`로 정산하고 재실행하지 않음 ([boot-recovery.ts L230-L245](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/backend/agent/boot-recovery.ts#L230-L245)) | SECURITY.md는 `danger-full-access`/`approvalPolicy: never`로 적지만(문서), 소스의 turn 인자는 `approvalPolicy: "on-request"`이고 기본 access는 `full`이며 `workspace`이면 provider별 sandbox가 있다 (검증 반영; [SECURITY.md L31-L35](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/SECURITY.md#L31-L35), [drain-scheduler.ts L775-L778](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/backend/agent/drain-scheduler.ts#L775-L778), [ipc-agents.ts L35-L37](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/packages/contracts/src/ipc-agents.ts#L35-L37)) |
| OpenMausBot | Chief of Staff bot. 프롬프트로 정의된 역할 ([chief-of-staff.ts L54-L55](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/server/chief-of-staff.ts#L54-L55)) | `runtime.db` assignment 트리 ([runtime-coordinator.ts L177-L215](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/server/runtime-coordinator.ts#L177-L215)) | "own account, not verification" envelope, `rework` 새 id, I3 ([envelope.ts L134-L145](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/server/runtime/envelope.ts#L134-L145)) | 상태별 park/cut/fail/rerun 1회 ([runtime.ts L78-L120](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/server/runtime/runtime.ts#L78-L120)) | 디렉터리 정리 수준이며 sandbox 아님 ([workspace.ts L20-L28](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/server/workspace.ts#L20-L28)) |
| Rakazo | 결과 판정 supervisor는 확인되지 않음. "supervisor"는 컨테이너 관리 서비스 | `Run` 행과 run 내부 subagent(4개, depth 1) ([pi-runtime-subagent.ts L30-L38](https://github.com/elie222/rakazo/blob/ee157300cf5ef2bfc1ae5fd7ba08ea7423a94e08/packages/adapters/src/pi-runtime-subagent.ts#L30-L38)) | 런타임 acceptance 경로는 확인되지 않음. 수락은 agent 연결 상태 전이뿐 ([messaging.ts L243-L266](https://github.com/elie222/rakazo/blob/ee157300cf5ef2bfc1ae5fd7ba08ea7423a94e08/apps/api/src/routes/messaging.ts#L243-L266)) | lease 만료 후 재claim, fence 증가 ([executor.ts L231-L247](https://github.com/elie222/rakazo/blob/ee157300cf5ef2bfc1ae5fd7ba08ea7423a94e08/packages/adapters/src/executor.ts#L231-L247)) | Space와 sandbox provider. 키가 없으면 `none` ([sandbox-factory.ts L47-L56](https://github.com/elie222/rakazo/blob/ee157300cf5ef2bfc1ae5fd7ba08ea7423a94e08/packages/adapters/src/sandbox-factory.ts#L47-L56)) |

## premature generalization 경고 업데이트

[`comparison.md`](../comparison.md)의 (a)~(g)에 아래 항목을 더한다.

- **(h) 위임 필드에 기준이 있으면 기준 게이트가 있다:** OpenBot의 `expectedResult`와 OpenMausBot의 `doneWhen`은 전달되는 필드일 뿐이며, 판정 경로는 확인되지 않았다.
- **(i) "not verification" 문구가 있으면 검증이 일어난다:** OpenMausBot의 envelope는 프롬프트 문구이고 `run`에는 게이트가 없다.
- **(j) supervisor·lead라는 이름이 결과 판정 역할을 뜻한다:** Rakazo의 supervisor는 컨테이너 관리자이고, OpenBot의 lead는 멤버인지만 검증한다.
- **(k) 재시작 시 rerun 1회는 안전하다:** OpenMausBot에서는 바깥 행위 분류가 놓친 turn이 다시 실행될 수 있다.
- **(l) executor adapter를 통일하면 lane이 서로 격리된다:** OpenMausBot은 공유 ACP 프로세스에서 `session/close`가 확인되지 않으면 다른 세션의 turn이 끝날 수 있고, OpenBot은 executor마다 sandbox가 다르다.

## 사용자 인터뷰로 확인할 질문

1. lane의 결과 보고를 lead가 검증할 때, 모델이 판단하는 것으로 충분합니까? 아니면 기준 대비 pass/fail과 근거를 별도 기록으로 남겨야 합니까? (세 시스템 모두 모델 판단에 맡긴다.)
2. 방향이 바뀌어 기준을 갱신하면, 이미 진행 중인 lane 결과를 "옛 기준 결과"로 표시해야 합니까, 아니면 새 기준으로만 검증하면 됩니까?
3. 재시작 뒤 바깥 효과가 있었는지 확인할 수 없는 lane 작업은 다시 실행하기보다 실패나 "확인 불가"로 두고 알리는 쪽이 맞습니까?
4. 기존 하네스를 lane supervisor로 연결할 때, 하네스 프로세스를 여러 lane이 공유해도 됩니까? 아니면 lane마다 따로 있어야 합니까?
5. 전달이 확인되지 않았을 때 중복 전송보다 유실을 택하는 정책(Rakazo식)이 사용자 기대에 맞습니까?

## 독립 검증 반영

[comparison-v2-verification.md §4](../comparison-v2-verification.md)의 한정 판정을 ragna-delta.md 대상 항목에 반영했다. 각 항목은 pinned SHA에서 인용 줄을 다시 열어 확인했고, 모두 verifier가 맞아 교체 문구를 적용했다.

| ID | claim | action | evidence link |
|---|---|---|---|
| J2 | v2 열린 항목: turn 기록을 찾지 못하면 `interrupted` | 수정 | [boot-recovery.ts L236-L245](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/backend/agent/boot-recovery.ts#L236-L245) |
| J4 | (l): 다른 세션의 turn이 끝날 수 있다 | 수정 | [core.ts L433-L454](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/server/drivers/acp/core.ts#L433-L454) |
| J7 | 대조표 OpenBot 격리 셀: 문서상 sandbox 없음 | 수정 | [drain-scheduler.ts L775-L778](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/backend/agent/drain-scheduler.ts#L775-L778) |
