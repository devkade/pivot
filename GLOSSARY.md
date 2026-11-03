# Pivot

Pivot은 메신저로 사람과 대화하면서 일을 받아 격리된 세션에 맡기고, 진행과 결과를 같은 대화로 돌려주는 상주 에이전트다. 이름은 pi + bot이다.

## 구성

**Pivot**:
사람과의 대화, 일의 라우팅, 실행, 감시를 모두 포함한 상주 에이전트 전체.
_Avoid_: Ragna, Super-agent, Gateway

**Router**:
Pivot 안에서 모든 메시지를 받고, 어느 Ticket의 일인지 찾아 연결하거나 새 Ticket으로 나누고, 답을 돌려주는 층. 24시간 7일 멈추지 않고 돌아가는 것을 전제로 하며, Executor Session들이 오가고 Pivot이 다시 켜지는 동안에도 사람에게 닿아 있다. 결정적인 부분과 Main Session을 함께 가리킨다.
_Avoid_: Gateway, Router layer, lead

**Main Session**:
Router 안에서 사람과의 모든 접점을 맡는 하나의 오래 사는 세션. 새 일을 Ticket으로 만들고 답하고 멈추지만, 일을 직접 하거나 완료를 판정하지 않는다.
_Avoid_: Lead, lead agent, orchestrator, Router(Main Session만 가리킬 때)

**Executor**:
Assignment를 실행하는 자리. 어떤 실행기를 쓸지는 plugin이 정한다.
_Avoid_: 실행 계층, lane 실행기

**Executor Session**:
Ticket 하나를 실행하는 격리된 세션. Router가 넘긴 입력을 받고, 완료 여부를 스스로 확인한 뒤 Report를 올린다.
_Avoid_: lane, lane agent, lane supervisor, worker

**Subagent**:
Executor Session이 일을 나눠 맡기는 하위 에이전트. 자기 Executor Session에게만 보고한다.

**Plugin**:
Pivot의 Source, Channel, Executor, Watchdog, 보존 정책 자리를 채우는 교체 가능한 단위. 이름으로 설치하고 고르며, 바꿔 끼워도 core는 바뀌지 않는다.
_Avoid_: Pi plugin, extension, 확장(Pi의 Durable 확장·coding-agent 확장과 구별할 때)

**Watchdog**:
Pivot이 제대로 돌고 있는지, 일이 조용히 멈추지 않았는지 지켜보는 기능.

**Health board**:
Pivot의 각 구성 요소가 자기 항목에만 상태를 써서 만드는 관측면.
_Avoid_: 관측면, health surface

## 메시지와 대화

**Source**:
메신저 같은 외부 이벤트 흐름의 읽기 쪽. 무엇이 한 Thread인지 정하고, 어디까지 읽었는지를 가진다.
_Avoid_: 어댑터, 입력

**Trigger**:
Source가 만든 바뀌지 않는 이벤트 하나. 대개 메시지 하나다.
_Avoid_: 입력, 이벤트, 메시지(Pivot 안에서 단위를 가리킬 때)

**Thread**:
Source가 하나로 묶은, 시간순 Trigger의 흐름. Discord 스레드, Slack 스레드, 답장 사슬이 그 예다.
_Avoid_: 대화(Main Session과의 대화와 섞일 때), 채널, topic

**Channel**:
Thread의 쓰기 쪽. 확인, 답, 결과, 알림이 여기로 나간다.
_Avoid_: outbox(Channel을 가리킬 때)

**Disposition**:
Trigger 하나가 어떻게 처리되었는지의 기록. 걸러졌는지, Main Session으로 갔는지, 어느 Ticket으로 갔는지를 남긴다.

## 일

**Ticket**:
사람이 맡긴 일 하나. 끝난 뒤에도 그 Thread에 사람이 다시 말하면 Resume될 수 있다.
_Avoid_: lane, job, task, 작업(단위를 가리킬 때)

**Assignment**:
Ticket을 Executor가 한 번 실행하는 시도. 처음 맡길 때, 다시 시킬 때, Resume될 때마다 새로 생긴다.
_Avoid_: attempt, lane run

**Subscription**:
Ticket과 Thread 사이의 연결. 한 Ticket이 여러 Thread에, 한 Thread가 여러 Ticket에 연결될 수 있다.
_Avoid_: 구독 테이블

**Start Thread**:
Ticket이 시작된 Thread. Ticket과 함께 연결되고 끊을 수 없다.

**Attached Thread**:
메시지가 어떤 Ticket을 명시적으로 가리켜서 나중에 그 Ticket에 연결된 Thread. 비슷한 주제라는 이유만으로는 생기지 않는다.

**Resume**:
끝난 Ticket이 연결된 Thread의 사람 메시지로 다시 열리는 것. 같은 Ticket이고 같은 Executor Session의 맥락을 잇는다. 사람이 멈춘 Ticket은 다시 열리지 않는다.
_Avoid_: revive, reopen, 재오픈, 되살리기

**Recovery**:
Pivot이 꺼졌다 다시 켜진 뒤 하던 일을 끊긴 자리에서 이어 가는 것. 다시 설명하게 하지 않고, 멈춘 Ticket은 다시 시작하지 않는다.
_Avoid_: resume(Ticket의 Resume과 섞일 때), 재개, 재시작 연속성

## 보고와 끝

**Report**:
Executor Session이 Main Session에 올리는 상태 알림. 상태는 progress, idle, ready, blocked, failed, dropped 중 하나다.
_Avoid_: 중간 보고(형식 없이 쓸 때)

**Ready**:
Executor Session이 스스로 확인한 뒤 내는 완료 보고. Pivot은 이를 판정하지 않고 Ticket을 Completed로 끝낸다.
_Avoid_: 검증 통과, verified, 완료 주장(판정이 따르는 것처럼 쓸 때)

**Idle**:
질문도 막힘도 없지만 지금 할 일이 없어 다음 메시지나 백그라운드 결과를 기다리는 Report 상태. 답을 기다리는 질문이 있으면 Idle이 아니다.
_Avoid_: waiting

**Attention**:
Ticket에 걸린, 사람의 답을 기다리는 질문. 답이 없어도 할 수 있는 일은 계속된다.
_Avoid_: 답변 대기, waiting

**Blocked**:
사람이 무언가 하기 전에는 더 진행할 수 없는 Ticket의 상태. Attention과 다르다.
_Avoid_: 막힘(Attention까지 포함해 쓸 때)

**Completed**:
Ready 보고로 끝난 Ticket의 결과.

**Dropped**:
사람이 할 일이 없어서 끝난 Ticket의 결과. 재현되지 않음, 이미 해결됨 같은 경우다. 사람의 다음 메시지로 Resume될 수 있다.
_Avoid_: 취소

**Stopped**:
사람이 멈춰서 끝난 Ticket의 결과. Resume되지 않는다.
_Avoid_: 취소됨(Dropped와 섞일 때), aborted

## 아직 쓰지 않는 말

아래 말은 뜻만 정해 두었다. 해당 기능을 들일 때 이 뜻 그대로 쓴다.

**Eval**:
사람이 지목하지 않은 Trigger를 보고 새 일을 시작해도 되는지 정하는 입장 심사. 완료 확인이 아니다.

**Gate**:
Eval의 결정적인 첫 단계. 누가 어느 강도로 일을 시작할 수 있는지 정한다.

**Mandate**:
일을 시작하도록 허락받은 근거와 범위. 한 번 정해지면 바뀌지 않고 사람의 멈춤만 거둔다.

**Policy**:
일을 시작할 수 있는 조건을 담은, 버전이 있는 규칙.

**Fan-out**:
연결된 Thread의 새 Trigger를 Main Session을 거치지 않고 Ticket의 Executor Session에 바로 전달하는 것. 1st는 모든 입력이 Router를 거치므로 쓰지 않는다.
_Avoid_: pass-through, 후속 직결

**Followed Thread**:
Ticket이 만든 산출물(예: Pull Request)의 Thread로, 그 Thread가 닫히면 Ticket도 끝난다.

**Context Thread**:
참고만 하려고 연결한 Thread. 메시지는 전달되지만 Ticket을 Resume하지 않는다.

**Correlation**:
한 Trigger가 여러 Thread에 속할 때 생기는 Thread 사이의 관계. 맥락만 더하고 라우팅하지 않는다.
