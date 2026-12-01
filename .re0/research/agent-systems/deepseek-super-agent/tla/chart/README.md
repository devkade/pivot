# 상태 차트: 동작을 사람이 읽는 단계로

`../DshRouting.tla`의 전체 상태 공간은 차트로 그리기에 너무 크다(3개 메시지에서 약 4,300만 상태, 차트 한도는 500). 그래서 **사람이 읽는 단계로 투영한 작은 모델** 둘을 따로 만들었다.

| 모델 | 보여 주는 것 |
|---|---|
| `TicketLife.tla` | Ticket 하나의 수명주기(8개 단계, 15개 전이) |
| `MessageJourney.tla` | 사람의 요청 메시지 한 건이 거치는 위치(10개 단계, 16개 전이) |

## 투영이 정확한지 확인하는 법

`project.py`는 검증 모델의 **전체 상태 그래프**(TLC `-dump dot,actionlabels`)를 같은 방식으로 투영해, 투영된 전이 집합이 차트의 전이 집합과 양방향으로 같은지 비교한다. 이 비교가 검증 모델의 오류 세 건을 찾아냈다(`../README.md`의 "모델 수정" 절).

```bash
# 1. 검증 모델 덤프 (Tk={t1}, 크래시 1, 정책 무효화 허용). base.cfg를 복사해 Msg={1,2}, Tk={t1}로 바꾼다
java -cp tla2tools.jar tlc2.TLC -deadlock -dump dot,actionlabels dumpA.dot -config dumpA.cfg DshRoutingMC.tla   # TypA: 메시지 종류 모두 work
java -cp tla2tools.jar tlc2.TLC -deadlock -dump dot,actionlabels dumpB.dot -config dumpB.cfg DshRoutingMC.tla   # TypB: 두 번째가 stop
python3 project.py        # 두 덤프를 읽어 "identical"이면 일치

# 2. 차트 만들기 (statechart 스킬)
export TLA2TOOLS="${TLA2TOOLS_JAR:?Set TLA2TOOLS_JAR to the TLC JAR path}" JAVA="$(command -v java)"
statechart TicketLife.tla --config ticket-life.cfg --view ticket-life.view.js --out out-ticket
statechart MessageJourney.tla --config message-journey.cfg --view message-journey.view.js --out out-message
```

## 한계
- 두 차트는 투영이다. 한 Ticket과 메시지 한 건의 이동만 보이고, 여러 Ticket 사이의 상호작용(한 메시지를 두 Ticket이 소유하는 경우 등)은 보이지 않는다.
- 차트의 "규칙이 성립한다"(`StoppedIsFinal` 등)는 작은 모델이 **그렇게 만들어져 있어서** 성립하는 것이다. 코드에 대한 증거는 `../run.sh`의 검사들이다.
- 정체한 Worker(멈춤)는 이 차트에 없다. 모델의 `Hang`과 정체 감지기는 `../README.md`의 F1을 본다.

## 차트 파일과 렌더링

| 파일 | 내용 |
|---|---|
| `ticket-life.mmd` / `.svg` | Ticket 하나의 수명주기 |
| `message-journey.mmd` / `.svg` | 사람의 요청 메시지 한 건의 여정 |

SVG는 Pele 1.9.0으로 렌더링했고, 라이트/다크 설정을 따르며 배경을 자체 포함한다.

```bash
chart_dir="$PWD" # Run from the chart directory.
render_dir=$(mktemp -d)
cp render.mjs "$render_dir/"
(cd "$render_dir" && npm init -y && npm install pele@1.9.0 && node render.mjs "$chart_dir/ticket-life.mmd" "$chart_dir/message-journey.mmd")
```
