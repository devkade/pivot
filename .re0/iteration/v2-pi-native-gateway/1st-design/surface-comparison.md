# 사용자 표면 비교: agent-messenger(메신저 연결) vs 전용 iOS 앱

상태: **결정됨 (사용자): 1st = Discord, agent-messenger 봇 모드. iOS 앱은 2nd.** 아래는 결정 근거가 된 비교 메모다. 근거:
- agent-messenger 2.34.0(로컬 `~/.bun/install/global/node_modules/agent-messenger`, README와 `src/platforms`)
- Dori의 실제 연결 코드(`~/.dori/discord-inbound.ts`)
- jessfraz/agent의 `ios/README.md`, `docs/notifications.md`, `docs/architecture.md`(클론 위치 `$TMPDIR/jfagent`)

둘 다 1st 설계의 `Surface { start(sink), deliver(out) }` 뒤에 들어간다. core 계약은 바뀌지 않는다. 다만 무엇을 보여 줄 수 있는지, 얼마나 만들어야 하는지는 크게 다르다.

## A. agent-messenger 기반 (Discord 등 메신저)

- **무엇인가:** 12개 메신저(Slack, Discord, Teams, Telegram, WhatsApp, iMessage, KakaoTalk 등)를 하나로 다루는 CLI와 TypeScript SDK. 봇 토큰 모드(`agent-discordbot`, `agent-telegrambot` 등)와 "내 계정으로" 모드가 있다.
- **실시간 수신:** Discord 봇 `DiscordBotListener`, Telegram 봇 listener, Slack·Webex·Teams listener가 소스에 있다.
- **Dori의 사용 방식:**
  - `DiscordBotClient` + `DiscordBotListener`로 받는다.
  - 받은 메시지는 inbox 파일에 기록하고 👀 반응을 단다.
  - 끊겼다 다시 붙으면 놓친 메시지를 채운다(`addMissedOwnerMessages`).
  - 스레드는 owner 채널 아래로만 받는다.
- **Gateway에 넣을 때 할 일:** Surface 플러그인 하나. `receive`는 메시지 ID로 중복이 제거되므로, Dori의 inbox 파일은 Durable의 requestId가 대신한다. 재연결 시 놓친 메시지 채우기만 옮기면 된다.

장점
- 만드는 양이 가장 적다(Dori 코드가 이미 동작한다).
- 폰·데스크톱 앱, 푸시 알림, 스레드, 첨부, 검색을 메신저가 공짜로 준다.
- 실제 사용 증거가 있다(3주간 1,053개 메시지, 19개 스레드).
- 메신저를 바꾸거나 여러 개 붙이기 쉽다(Telegram, Slack 등 같은 SDK).

단점과 한계
- **보여 줄 수 있는 것이 텍스트 위주다.** 진행 중 생각, 도구 호출, 작업 상태판, 작업자(Lane) 대화 들여다보기는 메시지로 흉내만 낼 수 있다.
- **메시지 길이와 형식 제한**(Discord 2000자 등): 긴 결과는 나누거나 파일로 보내야 한다.
- **외부 서비스 의존:** 개인 대화와 작업 내용이 메신저 회사 서버를 거친다. 토큰 관리와 서비스 장애도 우리 밖이다.
- **스레드 = 라우팅 키가 메신저 모델에 묶인다.** 인터로게이트 F4(steer로 두 스레드 입력이 한 답으로 합쳐짐)가 메신저 스레드에서 바로 드러난다.
- **"내 계정으로" 모드는 데스크톱 앱이나 브라우저에서 세션 토큰을 꺼낸다.** 편하지만 보안과 이용 약관 쪽 판단이 필요하다. 봇 모드는 이 문제가 없다.

## B. 전용 iOS 앱 (jessfraz/agent 방식)

- **jessfraz/agent의 구조:**
  - SwiftUI 앱이 코디네이터(우리 Gateway)에 Tailscale로 직접 붙는다(NDJSON 연결, 신원은 Tailscale이 확인).
  - 메인 대화 하나를 그대로 보여 준다.
  - 최근 기록부터 읽고 위로 스크롤하면 이전 기록을 가져온다. 메모리 상한은 500행, 4MB.
  - 생각, 도구 상태, 알림, 요약(compaction) 상태를 네이티브로 그린다. 도구 세부는 필요할 때 읽는다.
  - 보낼 메시지와 첨부를 보호된 로컬 outbox에 먼저 저장하고, 접수 확인까지 다시 보낸다.
  - 첨부는 SHA-256을 확인하며 나눠 보낸다.
  - 알림은 APNs(코디네이터가 Apple로 직접 보냄, 공개 서버 불필요)를 쓴다. 배포는 TestFlight, `main`에서 자동 빌드.
- **Gateway에 넣을 때 할 일:** Surface 플러그인 = 앱용 서버(연결, 인증, 기록 페이지 API, 실시간 스트림, 알림 발송) + iOS 앱 전체.

장점
- **Durable의 구조를 그대로 보여 줄 수 있다.** 작업 목록과 상태(`job_status`), 작업자 대화 들여다보기, 진행 중 생각과 도구, 검증 결과, 대기 중인 질문. CoS 화면을 설계할 수 있다.
- **Durable와 잘 맞는다.** Durable에 대화 상태를 실시간으로 보는 기능(`watch`, `watchEvents`, 스냅샷 + 변경분)이 이미 있어 앱이 그대로 구독할 수 있다.
- **데이터가 내 기계와 내 폰 사이에만 있다**(Tailscale).
- 길이 제한이 없고 첨부와 마크다운을 자유롭게 다룬다.
- **스레드와 답의 대응을 우리가 정한다.** F4 같은 라우팅 문제를 화면 설계로 풀 수 있다.

단점과 한계
- **만드는 양이 가장 크다:** iOS 앱, 앱용 서버 프로토콜, 기록 페이지, 오프라인 outbox, 알림, 배포(Apple 개발자 계정, TestFlight, APNs 키).
- **폰에서만 쓴다**(데스크톱은 별도 클라이언트가 필요하다. jessfraz는 TUI도 있다).
- Tailscale이 필요하다.
- 1st 범위가 크게 늘어난다. memo의 1st는 "첫 입출력 표면 미정"이었고 최소성 원칙이 있다.

## 한눈에

| | agent-messenger | iOS 앱 |
| --- | --- | --- |
| 만드는 양 | 작음 (Dori 코드 재사용) | 큼 (앱 + 서버 + 배포) |
| 1st 적합성 | 높음 | 낮음 (범위 증가) |
| 보여 줄 수 있는 것 | 메시지, 스레드, 첨부 | 작업 상태판, Lane 들여다보기, 생각·도구, 검증 결과 |
| 데이터 경로 | 메신저 서버 경유 | 내 기계 ↔ 내 폰 (Tailscale) |
| 알림 | 메신저 앱이 해 줌 | APNs 직접 구현 |
| 오프라인 입력 | 메신저가 보관 | 앱 outbox 구현 |
| 여러 메신저·기기 | 쉬움 | 기기마다 클라이언트 |
| 실사용 증거 | 있음 (Dori) | 없음 (우리 쪽) |
| Durable 활용 | 메시지 출입구만 | `watch` 스트림까지 직접 활용 |

## 제안 (판단, 결정은 사용자)

- **1st는 agent-messenger(Discord 봇)로 시작하고 iOS 앱은 다음 단계 후보로 둔다.**
  - 이유: 실사용 증거가 있고, 만드는 양이 작고, core의 Surface 계약이 같다. 그래서 나중에 iOS 앱을 같은 자리에 붙여도 core는 바뀌지 않는다.
- **단, iOS 앱을 염두에 둔다면 지금 정해 둘 것이 두 가지 있다.**
  1. Surface 계약이 "텍스트 메시지 출입"만으로 충분한가. 앱은 작업 상태와 Lane 대화를 구독하고 싶어 한다. 상태 구독(`watch`)을 Surface에 열어 줄지, 앱 전용 플러그인 능력으로 둘지 정해야 한다.
  2. 원격 접속 경로(Tailscale)와 신원 확인. jessfraz는 Tailscale 신원 확인과 허용 목록을 쓴다.
- **둘을 동시에 붙일 수도 있다.** Surface를 여러 개 허용하면 된다(지금 설계는 정확히 1개). 그러면 egress 라우팅과 F4가 더 복잡해진다.

## 열린 질문

1. 1st 표면을 무엇으로 할까(제안: Discord 봇)?
2. iOS 앱은 언제 할까: 2nd? 별도 트랙?
3. Surface를 여러 개 허용할까(메신저 + 앱 동시)?
4. agent-messenger의 "내 계정으로" 모드를 쓸까, 봇 모드만 쓸까(제안: 봇 모드)?
