# pi-chat 연결부: 참고 구현 조사 메모

상태: 소스 조사로 확인한 동작과 참고 후보. 채택·구현·마일스톤 배치 결정이 아니다. 사용자 방향과 사용 이야기는 [re0 memo](re0-memo.md)가 정본이다.

조사 기준: `earendil-works/pi-chat` 커밋 [`9adbd29b40ee27ff1decf0fc87cbe180b40924f5`](https://github.com/earendil-works/pi-chat/tree/9adbd29b40ee27ff1decf0fc87cbe180b40924f5). Explore 서브에이전트가 연결부를 추적하고 메인 세션에서 worker 기동·VM 생성/mount·경로·로그 읽기를 대조했다. 설치·실행·빌드·장애 실험은 하지 않았다. 라이선스는 저장소 LICENSE 기준 Apache-2.0이며 이번에는 코드를 반입하지 않았다. 외부 의존성인 Gondolin 자체의 구현·안전성·복구 의미를 검증한 조사는 아니다.

## 1. 전체 연결 구조

```text
로컬 Pi의 /chat-spawn-all
  → 설정된 conversation마다 tmux 세션 생성
  → 별도 pi 프로세스 (--session, --session-dir, --chat-conversation)
      → conversation 식별 복원
      → 채널 로그·lock 초기화
      → Gondolin VM + 채팅 서비스 연결
      → 입력 필터·트리거 → job 큐 → idle일 때 Pi에 입력
      → 도구 실행은 VM으로 위임
      → 응답 전송 → 로컬 outbound/완료 기록
```

**두 dispatch를 구분한다.** 첫째는 multiplexer에 worker 프로세스를 기동하는 것, 둘째는 worker 내부에서 메시지 기반 job을 Pi turn에 제출하는 것이다. pi-chat은 설정된 채팅 대화별 worker를 실행한다. 이것을 곧바로 lead가 작업마다 lane worker를 생성하는 구현이라고 부르면 안 된다. 우리 Gateway의 lane dispatch로 적용하려면 작업·대화·worker identity 관계를 별도로 정해야 한다.

## 2. tmux worker와 Herdr 검토 지점

이번 조사에서 코드상 확인한 경로:

- [index.ts:240–383](https://github.com/earendil-works/pi-chat/blob/9adbd29b40ee27ff1decf0fc87cbe180b40924f5/index.ts#L240-L383): tmux 세션 이름, 존재 검사, 종료·대시보드, worker 기동. `SessionManager.continueRecent()`로 세션을 선택하고 conversation ID를 custom entry에 저장한 뒤 명시적인 세션 경로와 대화 플래그로 Pi를 실행한다. restart는 기존 tmux 세션을 종료한 뒤 다시 만드는 동작이다.
- [index.ts:824–864](https://github.com/earendil-works/pi-chat/blob/9adbd29b40ee27ff1decf0fc87cbe180b40924f5/index.ts#L824-L864): PID·Pi 세션·큐 길이·active 여부·모델·최근 record ID 등을 worker-status JSON에 주기적으로 기록한다. 실제 tmux 세션 조회와 이 스냅샷을 함께 보여준다.
- [index.ts:1075–1099](https://github.com/earendil-works/pi-chat/blob/9adbd29b40ee27ff1decf0fc87cbe180b40924f5/index.ts#L1075-L1099): active job과 Pi idle 여부를 확인하고 다음 입력을 `sendUserMessage()`로 전달한다.

참고 후보는 **안정된 worker key, 실행 명령과 세션 경로, 중복 실행 방지, 상태 조회, 종료·재접속·관찰 화면의 분리**다. tmux 전용 부분은 `new-session`, `has-session` 등에 해당하는 CLI와 세션 이름·attach/dashboard 구현이다.

Herdr를 추가 또는 대체 multiplexer로 붙여 lane worker를 dispatch하는 것은 **사용자가 제안한 검토 방향**이다. pi-chat의 구현이나 이미 결정된 공통 adapter가 아니다. 추후 비교할 항목은 생성·식별·관측·입력 전달·종료·재접속 계약이며, generic pane 관측을 agent의 입력 수락·완료 증거로 확대하지 않는다. 이번 조사에서는 Herdr를 실행하거나 호환성을 시험하지 않았다.

## 3. VM과 workspace는 서로 다른 경계

[ConversationSandbox, gondolin.ts:61–113](https://github.com/earendil-works/pi-chat/blob/9adbd29b40ee27ff1decf0fc87cbe180b40924f5/src/gondolin.ts#L61-L113)는 `VM.create()`에 host directory mount, secret 환경과 HTTP hooks를 전달한다.

```text
호스트의 채널별 workspace ─mount→ VM의 /workspace
호스트의 계정별 shared    ─mount→ VM의 /shared

Pi worker: 모델 대화와 도구 호출 조율
VM: read/write/edit/bash의 실행 환경
```

[도구 선택, index.ts:482–500](https://github.com/earendil-works/pi-chat/blob/9adbd29b40ee27ff1decf0fc87cbe180b40924f5/index.ts#L482-L500)과 [sandbox 도구, gondolin.ts:183–234](https://github.com/earendil-works/pi-chat/blob/9adbd29b40ee27ff1decf0fc87cbe180b40924f5/src/gondolin.ts#L183-L234)에서 도구 실행 연결을 볼 수 있다. 파일 도구의 guest 경로 변환은 mount 경계를 검사한다. 이것만으로 bash 전체나 모든 외부 의존성을 포함한 보안 보장을 증명하지는 않는다.

파일의 지속성은 host mount에서 오며 VM 프로세스의 지속성과 다르다. `gondolin/session.json`에 VM ID를 기록하지만, 이 파일을 읽어 같은 VM을 재개하는 흐름은 확인되지 않았다. 보유한 VM은 close하며 다음 생성 경로는 `VM.create()`다. workspace 파일 유지, Pi 세션 재사용, 같은 VM 재개, 미완료 작업 재개를 별도 계약으로 다룬다.

## 4. Workspace·memory·로그·세션의 구분

[경로 구성, config.ts:53–85](https://github.com/earendil-works/pi-chat/blob/9adbd29b40ee27ff1decf0fc87cbe180b40924f5/src/config.ts#L53-L85) 기준의 개념적 배치:

```text
계정 저장 경로/
├─ shared/memory.md                    # 계정 공용 기억
└─ channels/<channel>/
   ├─ workspace/
   │  ├─ memory.md                     # 채널별 기억
   │  └─ incoming/                     # 들어온 파일
   ├─ channel.jsonl                    # 메시지 + 런타임 이벤트
   ├─ gondolin/session.json            # VM 식별 메타데이터
   └─ .lock                            # 연결 소유권

별도 Pi chat 경로/
├─ tmux-sessions/<worker>/             # Pi 세션
└─ worker-status/                      # 운영 스냅샷
```

- **Memory:** 공용·채널별 Markdown 내용을 프롬프트에 읽어 넣는다([index.ts:528–543](https://github.com/earendil-works/pi-chat/blob/9adbd29b40ee27ff1decf0fc87cbe180b40924f5/index.ts#L528-L543)). 기억할 내용을 파일에 쓰라는 지침이 있으며, 파일은 mount된 write 대상이다. 별도의 자동 기억 추출·승인·정합성 엔진이 구현됐다는 뜻은 아니다. scope 분리가 참고 포인트이며 공용 memory 동시 수정 정책은 추가 검토 대상이다.
- **Chat log:** `channel.jsonl`은 inbound/outbound뿐 아니라 job queued/completed/failed, checkpoint, error를 담는다. 순수 사용자 대화 transcript와 같지 않다.
- **Pi session:** Pi 자체의 모델 대화·세션 연속성 영역이다. 채팅 transport 이벤트나 앱 작업 큐와 같지 않다.
- **운영 상태:** worker-status JSON은 최근 스냅샷이다. 시계열 로그나 작업 정본을 대신하지 않는다.
- **Gateway/application log:** 이 커밋에서는 독립된 구조화 Gateway 로그 sink나 Pi telemetry 연동을 확인하지 못했다. UI 알림·chat log·status JSON·VM 메타데이터를 통틀어 Gateway 로그가 구현됐다고 표현하지 않는다. 우리는 향후 서비스 로그, 사용자 대화, 업무 상태, trace/span의 경계를 정해야 한다.

[log.ts:57–90](https://github.com/earendil-works/pi-chat/blob/9adbd29b40ee27ff1decf0fc87cbe180b40924f5/src/log.ts#L57-L90)에서 파일 초기화·읽기·append를 확인했다. 로그 읽기는 읽기/파싱 오류를 잡아 빈 배열을 반환한다. 이 동작은 로그가 비어 있는 경우와 손상된 경우를 구분하는 복구 설계로 그대로 차용하지 않는다.

## 5. Remote control은 두 경로다

1. **원격 채팅을 통한 제어:** 허용 사용자·역할·bot 정책 검사 후 `stop`, `new`, `compact`, `status`를 일반 입력과 구분한다([runtime.ts:129–177](https://github.com/earendil-works/pi-chat/blob/9adbd29b40ee27ff1decf0fc87cbe180b40924f5/src/runtime.ts#L129-L177)). `stop`은 현재 Pi turn을 abort한다. `new`/`compact`는 실행 중 turn을 중단한 뒤 대기 액션으로 처리하고, `status`는 Pi 사용량·문맥 상태를 응답한다([index.ts:703–746](https://github.com/earendil-works/pi-chat/blob/9adbd29b40ee27ff1decf0fc87cbe180b40924f5/index.ts#L703-L746)). 별도 네트워크 관리 API가 아니다.
2. **로컬 운영 제어:** `/chat-spawn-all`, `/chat-workers`, `/chat-open-all`, `/chat-kill-all` 등은 로컬 Pi extension 명령으로 worker 프로세스들을 관리한다([index.ts:1180–1241](https://github.com/earendil-works/pi-chat/blob/9adbd29b40ee27ff1decf0fc87cbe180b40924f5/index.ts#L1180-L1241)).

대화 입력 권한과 서비스 운영 권한을 같은 것으로 가정하지 않는다. 또한 현재 turn 중단은 특정 위임 작업만 취소한다는 우리 도메인 계약과 동일하지 않다. 원격 입력을 허용된 도구로 제한하는 추가 경계도 존재한다([index.ts:1123–1133](https://github.com/earendil-works/pi-chat/blob/9adbd29b40ee27ff1decf0fc87cbe180b40924f5/index.ts#L1123-L1133)).

## 6. 보존할 후보와 검증 게이트

현재는 모두 **설계규칙 참고 후보**로 보존한다. 실코드 복사나 실행 워크플로 채택은 하지 않았다.

| 후보 | 해결하려는 문제 | 채택 전 검증 |
| --- | --- | --- |
| multiplexer worker lifecycle | 대화·작업을 실제 실행 프로세스에 연결 | worker/작업/대화/세션 ID 구분, 중복 기동·재접속·입력 수락 근거 |
| VM과 persistent workspace 분리 | 실행 환경 교체와 산출물 지속성 양립 | mount·공유 범위·권한·종료 후 파일/프로세스 상태 |
| 공용/대화별 memory | 지속 기억의 공유 범위와 문맥 조립 | 쓰기 주체·동시 수정·갱신 근거·다른 대화로의 노출 |
| chat/runtime/session/운영 관측 분리 | 기록의 책임과 복구 근거 구분 | 각 기록의 정본·보존·조회·상관관계와 오류 진단 |
| remote control 분기 | 사용자 대화와 실행 제어의 구별 | 인가·제어 대상·중단 영향·실제 수행 확인 |

로그 읽기와 작업 복구는 별개다. [runtime.ts:67–103](https://github.com/earendil-works/pi-chat/blob/9adbd29b40ee27ff1decf0fc87cbe180b40924f5/src/runtime.ts#L67-L103)에서는 pending/active job을 메모리에 두고 초기화 시 로그를 읽지만, 저장된 queued job을 실행 큐로 복원하는 경로는 이번 조사에서 확인하지 못했다. checkpoint의 입력 구간 관리 기능을 미완료 작업 복구 보장으로 표현하지 않는다.

[응답 전송 경로, index.ts:1396–1465](https://github.com/earendil-works/pi-chat/blob/9adbd29b40ee27ff1decf0fc87cbe180b40924f5/index.ts#L1396-L1465)는 외부 전송 뒤 로컬 완료 기록을 남긴다. 그 사이 종료에 대한 전송 대조·중복 방지는 별도 검증 대상이다. 채택 시에는 이 후보들과 Durable·Chord·Telemetry의 책임 중복 여부를 비교해야 한다.

조사한 pi-chat 구현에서 필수 세 패키지의 활용은 확인하지 못했다. 테스트 파일도 이번 탐색에서는 찾지 못했으며 검사 설정만으로 동작 검증을 주장하지 않는다. **참고 가치, 기능 채택, 구현 방식, 적용 마일스톤은 서로 다른 결정**이다.
