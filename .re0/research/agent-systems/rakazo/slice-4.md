# Rakazo slice 4 — supervision-delegation-acceptance

대상 SHA는 `ee157300cf5ef2bfc1ae5fd7ba08ea7423a94e08`로 고정했다. 실행 전 `git rev-parse HEAD`가 같은 값을 반환함을 확인했다. 아래 링크는 모두 이 SHA의 blob이며, 줄 범위는 로컬 파일에서 읽은 번호다. 소스와 테스트를 읽기만 했고 실행하지 않았다. 이 체크아웃에서 "supervision-delegation"에 해당하는 코드는 에이전트 간 연결 요청 수락과 채널 초대 수락으로 나타났다. `infra/sandboxes/supervisor`의 supervisor는 프로세스 감독자이므로 위임 경로가 아니다.

## 책임 지도와 핵심 소유권

- 에이전트 연결 수락 HTTP 경계: [connections.respond](https://github.com/elie222/rakazo/blob/ee157300cf5ef2bfc1ae5fd7ba08ea7423a94e08/apps/api/src/routes/messaging.ts#L227-L296). 수락 대상은 `targetBotId`가 내 봇이고 `status: "pending"`인 행으로 한정된다([L229-L239](https://github.com/elie222/rakazo/blob/ee157300cf5ef2bfc1ae5fd7ba08ea7423a94e08/apps/api/src/routes/messaging.ts#L229-L239)).
- 수락 시 교차 공간 허용 재검사: [crossSpaceCommunicationAllowed 호출](https://github.com/elie222/rakazo/blob/ee157300cf5ef2bfc1ae5fd7ba08ea7423a94e08/apps/api/src/routes/messaging.ts#L243-L253). 함수 import는 [L6](https://github.com/elie222/rakazo/blob/ee157300cf5ef2bfc1ae5fd7ba08ea7423a94e08/apps/api/src/routes/messaging.ts#L6-L6)에 있다.
- 상태 전이 원자성: [updateMany where status pending](https://github.com/elie222/rakazo/blob/ee157300cf5ef2bfc1ae5fd7ba08ea7423a94e08/apps/api/src/routes/messaging.ts#L255-L262). 0건이면 revoke와의 경쟁으로 보고 NOT_FOUND를 던진다.
- 요청자 확인 메시지: [messagingOutbound 기록](https://github.com/elie222/rakazo/blob/ee157300cf5ef2bfc1ae5fd7ba08ea7423a94e08/apps/api/src/routes/messaging.ts#L266-L285). 같은 트랜잭션에서 쓰고, 트랜잭션 밖에서 deliver job을 enqueue한다.
- 채널 초대 수락: [channels.respond](https://github.com/elie222/rakazo/blob/ee157300cf5ef2bfc1ae5fd7ba08ea7423a94e08/apps/api/src/routes/messaging.ts#L162-L196). 초대 상태가 `invited`일 때만 approved/declined로 바꾼다.
- 채팅 명령 경로의 수락: [writeConfirmation 호출](https://github.com/elie222/rakazo/blob/ee157300cf5ef2bfc1ae5fd7ba08ea7423a94e08/apps/api/src/messaging-inbound.ts#L520-L545). 승인자와 요청자에게 같은 트랜잭션에서 확인 행을 쓴다.

## 실제 호출 흐름

1. **HTTP 연결 수락.** [connections.respond](https://github.com/elie222/rakazo/blob/ee157300cf5ef2bfc1ae5fd7ba08ea7423a94e08/apps/api/src/routes/messaging.ts#L227-L239) 대상 조회 → [트랜잭션 안 교차 공간 검사](https://github.com/elie222/rakazo/blob/ee157300cf5ef2bfc1ae5fd7ba08ea7423a94e08/apps/api/src/routes/messaging.ts#L243-L253) → [pending→approved 조건부 갱신](https://github.com/elie222/rakazo/blob/ee157300cf5ef2bfc1ae5fd7ba08ea7423a94e08/apps/api/src/routes/messaging.ts#L255-L262) → [요청자 outbox 기록](https://github.com/elie222/rakazo/blob/ee157300cf5ef2bfc1ae5fd7ba08ea7423a94e08/apps/api/src/routes/messaging.ts#L266-L285) → 커밋 뒤 [deliver job enqueue](https://github.com/elie222/rakazo/blob/ee157300cf5ef2bfc1ae5fd7ba08ea7423a94e08/apps/api/src/routes/messaging.ts#L286-L296).
2. **채널 초대 수락.** [channels.respond](https://github.com/elie222/rakazo/blob/ee157300cf5ef2bfc1ae5fd7ba08ea7423a94e08/apps/api/src/routes/messaging.ts#L162-L174)가 invited 멤버십을 찾고 → [updateMany invited→approved/declined](https://github.com/elie222/rakazo/blob/ee157300cf5ef2bfc1ae5fd7ba08ea7423a94e08/apps/api/src/routes/messaging.ts#L177-L184)로 갱신한다. 주석에 따르면 leave 또는 sweep과의 경쟁에서 떠난 멤버를 되살리지 않는다.
3. **채팅 명령 수락.** [writeConfirmation](https://github.com/elie222/rakazo/blob/ee157300cf5ef2bfc1ae5fd7ba08ea7423a94e08/apps/api/src/messaging-inbound.ts#L520-L545)이 claim 트랜잭션 안에서 승인자 확인과 요청자 확인을 쓰고, 0건이면 false를 반환한 뒤 [enqueueDeliverJob](https://github.com/elie222/rakazo/blob/ee157300cf5ef2bfc1ae5fd7ba08ea7423a94e08/apps/api/src/messaging-inbound.ts#L520-L545)을 호출한다.

## 근거 기반 발견

1. **수락은 조건부 쓰기로 보호된다.** [updateMany where status pending](https://github.com/elie222/rakazo/blob/ee157300cf5ef2bfc1ae5fd7ba08ea7423a94e08/apps/api/src/routes/messaging.ts#L255-L262)이 0건이면 NOT_FOUND다. 한계: 동시 revoke와의 실제 경합은 실행하지 않았다.
2. **교차 공간 재검사는 승인 쓰기와 같은 트랜잭션에 있다.** [L243-L253](https://github.com/elie222/rakazo/blob/ee157300cf5ef2bfc1ae5fd7ba08ea7423a94e08/apps/api/src/routes/messaging.ts#L243-L253) 주석은 revoke가 행 잠금에서 기다린다고 설명한다. 한계: `crossSpaceCommunicationAllowed`의 본문은 inspected paths에서 확인되지 않았고, 잠금 동작은 DB 격리 수준에 달려 있어 검증하지 않았다.
3. **수락 권한은 대상 쪽 소유자에게만 있다.** 요청자 쪽 respond 거부는 [테스트 615-625](https://github.com/elie222/rakazo/blob/ee157300cf5ef2bfc1ae5fd7ba08ea7423a94e08/apps/api/src/router-messaging.test.ts#L615-L625)로 확인된다. 한계: 테스트를 읽기만 했다.
4. **거절은 상태만 바꾸고 요청자에게 알리지 않는다.** [L266](https://github.com/elie222/rakazo/blob/ee157300cf5ef2bfc1ae5fd7ba08ea7423a94e08/apps/api/src/routes/messaging.ts#L266-L266)의 `if (!input.accept)` 분기가 확인 행을 만들지 않고 반환한다. 한계: 거절 알림이 다른 경로에 없는지는 inspected paths 밖이라 확인하지 못했다.
5. **요청자 확인은 idempotency key로 중복을 막는다.** [delete 후 createMany](https://github.com/elie222/rakazo/blob/ee157300cf5ef2bfc1ae5fd7ba08ea7423a94e08/apps/api/src/routes/messaging.ts#L266-L285)는 이전 주기의 행이 새 확인을 가리지 않도록 한다. 한계: outbox 소비자와 실제 전달 성공은 검토하지 않았다.
6. **채널 초대 수락에는 교차 공간 검사가 보이지 않는다.** [channels.respond](https://github.com/elie222/rakazo/blob/ee157300cf5ef2bfc1ae5fd7ba08ea7423a94e08/apps/api/src/routes/messaging.ts#L162-L196)에는 해당 검사가 없다. 한계: 초대 생성 시 권한 검사는 검토하지 않아, 그 검사가 없다고 단정하지 않는다.
7. **채팅 명령 경로는 HTTP 경로와 확인 로직을 따로 가진다.** [messaging-inbound.ts L520-L545](https://github.com/elie222/rakazo/blob/ee157300cf5ef2bfc1ae5fd7ba08ea7423a94e08/apps/api/src/messaging-inbound.ts#L520-L545)는 HTTP 경로와 같은 의미를 다른 파일에서 구현한다. 한계: claim 함수 시작부(520행 이전)는 읽지 않았다.
8. **"supervisor" 검색 결과는 위임과 무관하다.** `infra/sandboxes/supervisor/Dockerfile`과 [supervisor 테스트 목록](https://github.com/elie222/rakazo/blob/ee157300cf5ef2bfc1ae5fd7ba08ea7423a94e08/infra/sandboxes/supervisor/src/computer-spec.test.ts#L1942-L1942)은 프로세스 재시작과 컴퓨터 제어를 다룬다. 한계: grep 결과 기준이며, 위임 수락 로직이 없다고 단정하지 않는다.

## 테스트 증거와 한계

테스트는 읽기만 했고 실행하지 않았다.

- 연결 수락 승인과 확인 생성: [테스트 590-614](https://github.com/elie222/rakazo/blob/ee157300cf5ef2bfc1ae5fd7ba08ea7423a94e08/apps/api/src/router-messaging.test.ts#L590-L614).
- 요청자 측 respond 거부: [테스트 615-625](https://github.com/elie222/rakazo/blob/ee157300cf5ef2bfc1ae5fd7ba08ea7423a94e08/apps/api/src/router-messaging.test.ts#L615-L625).
- 채널 초대 승인과 거절: [테스트 449-482](https://github.com/elie222/rakazo/blob/ee157300cf5ef2bfc1ae5fd7ba08ea7423a94e08/apps/api/src/router-messaging.test.ts#L449-L482).
- revoke와 respond 경합: [테스트 845-880](https://github.com/elie222/rakazo/blob/ee157300cf5ef2bfc1ae5fd7ba08ea7423a94e08/apps/api/src/router-messaging.test.ts#L845-L880). 주석 [L922-L924](https://github.com/elie222/rakazo/blob/ee157300cf5ef2bfc1ae5fd7ba08ea7423a94e08/apps/api/src/router-messaging.test.ts#L922-L924)에 따르면 트랜잭션 delegate를 별도로 추적한다.
- 확인 쓰기의 트랜잭션 원자성: [테스트 919-960](https://github.com/elie222/rakazo/blob/ee157300cf5ef2bfc1ae5fd7ba08ea7423a94e08/apps/api/src/router-messaging.test.ts#L919-L960).

한계: 테스트 mock은 상태를 가진 모델을 흉내 낸다([주석 L256](https://github.com/elie222/rakazo/blob/ee157300cf5ef2bfc1ae5fd7ba08ea7423a94e08/apps/api/src/router-messaging.test.ts#L256-L256)). 따라서 이 테스트들은 실제 DB 잠금이 아니라 mock 순서를 검증한다. 실제 동시성 보장은 이 증거로 입증되지 않는다.

## 조사 경로와 미검토 범위

- 검색 경로: `apps/api/src`와 `infra/sandboxes/supervisor`에서 `accept`, `delegat`, `supervis`를 grep했다. 결과 파일은 `routes/messaging.ts`, `router-messaging.test.ts`, `messaging-inbound.ts`가 핵심이다.
- 미검토: `crossSpaceCommunicationAllowed` 본문, outbox 소비자와 deliver job, `messaging-inbound.ts` claim 함수 시작부, 초대 생성 경로, Prisma 스키마의 유니크 제약, 실제 실행 결과.
- `thread-target.test.ts`의 "accept" 문자열은 사용자 선택지 테스트이므로 이 축과 무관하다고 판단했다.
- 이 축에 대한 "기능 없음" 주장은 inspected paths에서 확인되지 않음으로만 쓴다.
