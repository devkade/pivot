# 슈퍼에이전트형 코딩 에이전트의 구조적 한계 (색인)

상태: 분석 기록. 2026-11-06. 이 문서는 색인이다. 한계는 시스템별로 나눠 적었다.

| 대상 | 문서 | 버전 |
|---|---|---|
| dsh-superagent 프로토타입 | [limits-dsh.md](limits-dsh.md) | `/tmp/dsh-sa` `8c32a9d` |
| Pivot (+ Pi 하네스) | [limits-pivot.md](limits-pivot.md) | 이 저장소 `32e1fa5`, `pi-durable` 1.5.0 |

두 시스템은 서로의 코드를 쓰지 않는다. dsh는 Cordis와 `@deepseek-ai/dsh-*` 패키지, 자체 SQLite 저장소(`/tmp/dsh-sa/src/app/store.ts`)를 쓴다. Pivot은 pi-durable 위에 서고 Watchdog 플러그인을 따로 둔다. 그래서 한계의 이름이 같아도 근거가 다르다. 섞어 요약하면 틀린 서술이 된다.

## 두 시스템에 같은 모양으로 나타나는 것

1. 완료는 주장이다. 두 시스템 모두 Executor의 report가 티켓을 끝낸다. 검사하는 코드는 없다.
2. 진척을 정의한 코드가 없다. dsh에는 정체 감지가 아예 없고, Pivot은 마지막 Report 시각을 잰다.
3. 작업 항목 사이에 의존 엣지가 없다. `priority`, `dependsOn`이 양쪽 코어에 없다.
4. 조정점이 하나의 컨텍스트다. dsh는 Main Session 하나, Pivot은 Main Session 하나다.

## 갈리는 곳

| 축 | dsh | Pivot |
|---|---|---|
| 후속 메시지 판단 | Worker에게 넘긴다 (fan-out) | Main이 판단한다 (ADR 0002) |
| 그 대가 | 소유권 프로토콜, 모델 기준 가드 8개 | 후속마다 Main 턴 |
| 작업 공간 | 티켓마다 workspace 디렉터리 하나 (`src/executor/dsh.ts:1`) | 티켓마다 pi-durable 대화와 worktree |
| 내구성 | 자체 SQLite 저장소 | pi-durable 커밋, 아웃박스, 결정론적 압축 |
| 정체 판정 | 없음 | Watchdog, 마지막 Report 이후 30분 |

## 판정 규칙

한계를 둘로 나눈다. 해결 불가(구조를 바꾸지 않으면 보장할 수 없음)와 측정 불가(잴 수단이 없어서 한계인지 모름). 이 구분이 없으면 "아직 안 만듦"이 "구조적으로 불가능"으로 읽힌다.

## 참고: Dori

세 번째 참조다. Dori는 진척 신호를 에이전트 밖에서 얻는다. herdr가 pane 상태를 알려 주고, duty 루프가 조용한 lane을 nudge한다(`~/src/github.com/sisyphuslabs/dori-superagent/src/harness.ts:213-253`). 이 사실은 "진척은 에이전트가 아니라 환경이 아는 것"이라는 공통 결론의 근거로만 쓴다. Dori 자체의 한계 분석은 이 문서 범위 밖이다.
