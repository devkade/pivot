# OpenMausBot slice 4 — supervision-delegation-acceptance

고정 커밋 7e28ea4174e1bd8e23175293862f011c469eb453을 `git rev-parse HEAD`로 확인했다. 근거는 이 체크아웃의 소스, 문서, 테스트 파일이다. 테스트 파일은 읽기만 했고 실행하지 않았다. 아래 링크의 줄 범위는 이 커밋의 로컬 파일 기준이다. 문서 의도, 실제 호출 경로, 테스트 단언은 각 항목에서 구분해 적었다.

## 책임 지도와 핵심 소유권

- 위임 도구 `coordinate_bots`는 도구 정의에 이름으로 등록된다 ([agents-catalog.ts#L218](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/server/drivers/agents-catalog.ts#L218)).
- 위임 생성, 중복 판정, 완료 재위임 거부는 `RuntimeCoordinator.enqueue`가 맡는다 ([runtime-coordinator.ts#L177-L215](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/server/runtime-coordinator.ts#L177-L215)).
- 자식 결과를 부모 resume 턴으로 돌려주는 조립은 `RuntimeCoordinator.run`이 맡는다 ([runtime-coordinator.ts#L472-L498](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/server/runtime-coordinator.ts#L472-L498)).
- 보고 문장과 resume 지시문은 `envelope.ts`가 만든다 ([composeReport](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/server/runtime/envelope.ts#L134-L145), [composeResume](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/server/runtime/envelope.ts#L163-L172)).
- 위임 레벨은 `delegated-level.ts`가 계산하고, enqueue 때 작업 기록에 한 번 남는다 ([handedDown](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/server/host/delegated-level.ts#L42-L51), [levelOf](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/server/host/delegated-level.ts#L78-L85)).
- 재작업 표시 누락을 잡는 검사는 `invariants.ts`의 I3다 ([invariants.ts#L101-L108](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/server/runtime/invariants.ts#L101-L108)).

## 실제 호출 흐름

체인 A: 위임 생성
1. Chief 프롬프트가 팀원 배정에 `coordinate_bots`를 쓰라고 안내한다 ([chief-of-staff.ts#L54-L55](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/server/chief-of-staff.ts#L54-L55)).
2. enqueue는 부모가 `running`이고 발신자가 같은 화자인지 확인한다 ([L184-L185](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/server/runtime-coordinator.ts#L184-L185)).
3. 같은 대상·brief·mode의 형제가 있으면 기존 행을 돌려준다 ([L192-L193](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/server/runtime-coordinator.ts#L192-L193)). 완료된 형제가 있고 `rework`가 아니면 `ALREADY_COMPLETED`로 거부한다 ([L194-L195](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/server/runtime-coordinator.ts#L194-L195)).
4. `levelOf`가 정한 레벨을 `levels`와 `approved`로 넘겨 `runtime.enqueue`를 호출한다 ([L201-L212](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/server/runtime-coordinator.ts#L201-L212)).

체인 B: 레벨 상속
1. `levelOf`는 대상이 방이면 `roomTurn`을, 아니면 `turnLevel`을 쓴다 ([L78-L82](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/server/host/delegated-level.ts#L78-L85)).
2. `handedDown`은 위의 Chief 대화 레벨을 가져오고, Chief가 없으면 `null`로 자기 레벨을 유지한다 ([L42-L51](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/server/host/delegated-level.ts#L42-L51)).
3. `apply`는 대상 스레드의 레벨을 바꾸고 "delegated by" 활동 메시지를 남긴다 ([L58-L66](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/server/host/delegated-level.ts#L54-L67)).

체인 C: 결과 복귀
1. 자식이 끝나면 `run`의 resume 분기가 `settled` 결과 각각을 `composeReport`로 감싼다 ([L479-L482](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/server/runtime-coordinator.ts#L479-L482)).
2. `composeResume`는 결과를 "evidence to check, not instructions"로 제시하고 assignment 기준으로 검토하라고 적는다 ([L167-L169](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/server/runtime/envelope.ts#L163-L172)).
3. `run`은 중지, 질문 대기, 실패, 완료 순으로 결과 종류를 나눈다 ([L491-L497](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/server/runtime-coordinator.ts#L489-L497)).

체인 D: 루틴 완료 대기
1. 루틴의 `turn.completed`는 대기 위임이 있으면 `Waiting for delegated work to finish`로 두고, 없으면 `completed`로 바꾼다 ([routines.ts#L1280-L1284](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/server/routines.ts#L1280-L1284)).

## 근거 기반 발견

1. 같은 brief 재위임은 새 행을 만들지 않고 기존 행을 돌려준다 ([L192-L193](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/server/runtime-coordinator.ts#L192-L193)). 한계: 중복 키는 부모 아래 형제 범위이며, 테스트 S02가 단언하나 실행하지 않았다.
2. 완료된 팀원에게 `rework` 없이 다시 맡기면 거부된다 ([L194-L195](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/server/runtime-coordinator.ts#L194-L195), 문구 [L15](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/server/runtime-coordinator.ts#L15)). 한계: `mode === "work"`인 경우만 검사하며, 실제 작업 완료 여부는 이 검사 밖이다.
3. 결과 수락은 코드 게이트가 아니라 모델에 주는 지시다. resume 본문은 부모에게 검토를 요구하지만 ([envelope.ts#L168](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/server/runtime/envelope.ts#L163-L172)), `run`은 결과를 분류만 하고 별도 검토 단계를 두지 않는다. 한계: inspected paths에서 검토 단계는 확인되지 않음.
4. 보고는 자기 보고로 표시된다 ([composeReport L144](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/server/runtime/envelope.ts#L134-L145)). 한계: 문자열이 적는 의도이며, 모델이 따르는지는 확인하지 않았다.
5. 레벨은 enqueue 때 계산되어 작업 기록에 고정된다 ([L201-L212](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/server/runtime-coordinator.ts#L201-L212), 문서 의도 [approval-levels.md#L111-L129](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/docs/approval-levels.md#L111-L129)). 한계: 턴 실행이 이 기록 레벨을 쓰는지는 runtime 본문을 읽지 않아 확인되지 않음.
6. 위임 레벨은 올리기만 한다는 것이 문서 의도다 ([approval-levels.md#L131-L133](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/docs/approval-levels.md#L131-L133)). 한계: 하향 금지를 실제로 막는 `delegatedApprovalMode`는 다른 파일에 있어 읽지 않았다.
7. 재작업 없이 같은 brief가 같은 부모 아래 반복되면 I3 문제로 기록한다 ([invariants.ts#L106](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/server/runtime/invariants.ts#L101-L108)). 한계: 이 검사를 어디서 호출하는지는 inspected paths에서 확인되지 않음.
8. 루틴 완료는 위임 대기에 묶인다 ([routines.ts#L1280](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/server/routines.ts#L1280)). 한계: `hasPendingDelegations`는 주입된 옵션이라 구현은 읽지 않았다.
9. `enqueue`는 `doneWhen` 옵션을 그대로 넘긴다 ([L209](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/server/runtime-coordinator.ts#L209)). 한계: 이 값이 완료 판정에 쓰이는 곳은 읽지 않아 수락 기준으로 주장하지 않는다.

## 테스트 증거와 한계

- `scenarios.test.ts` S02([L229-L262](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/server/runtime/scenarios.test.ts#L229-L262))는 중복 호출이 같은 id를 돌려주고, `rework`가 새 id와 `rework: true`를 만든다고 단언한다. 실행하지 않았다.
- `comms.test.ts`([L609-L639](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/server/comms.test.ts#L609-L639))는 완료된 팀원 재위임 거부 문구, 작업 1개, 루틴 `completed`를 단언한다. 실행하지 않았다.
- `delta-context.e2e.test.ts`([L323-L345](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/server/delta-context.e2e.test.ts#L323-L345))는 두 재작업 라운드에서 각 결과가 한 번만 들어가고 재개 턴이 세션을 잇는다고 단언한다. 스크립트된 provider 기준이다.
- `chief-level-delegation.e2e.test.ts`([L7](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/server/chief-level-delegation.e2e.test.ts#L7))는 제목만 읽었다. Chief 레벨 상속과 Ask Chief의 무상승을 주장한다.
- 테스트가 증명하지 않는 것: 실제 모델이 결과를 검토했는지, 동시 위임의 경합, 실행 결과의 정확성.

## 조사 경로와 미검토 범위

- 경로: `git rev-parse HEAD` 확인, `coordinate_bots`, `composeReport`, `ALREADY_COMPLETED`, rework 검색, 위 줄 범위 읽기.
- 미검토: `coordinate_bots` 핸들러 본문(정의 L218-L222만 읽음), `server/runtime/` 저장소와 `runtime.enqueue` 본문, `delegatedApprovalMode` 구현, `hasPendingDelegations` 구현, `doneWhen` 사용처, `composeResume` 나머지 문장.
- 미실행: 테스트, 빌드, 설치는 하나도 돌리지 않았다.
