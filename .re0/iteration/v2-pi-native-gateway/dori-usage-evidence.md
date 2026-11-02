# Dori 사용 기록 분석: 실제 사용 증거

상태: **증거 기록.** 설계 결정이 아니라 관찰이다. 분석 시점의 `~/.dori` 로컬 기록을 읽었다. 개인 메시지 원문은 이 저장소에 복사하지 않았고 집계와 짧은 설명만 적는다.

## 읽은 것과 읽지 않은 것

- 읽음: lane 기록 165건(`state/lanes/*.json`), Discord 수신 메시지 1,053건(`state/discord-inbox.json`), `state/alerts.log`, `state/supervisor.json`, `config.json`, brief 샘플 2건(`briefs/ragna-pain-points.md`, `.dori-reliability-brief.md`), `state/discord-startup.md`, `state/discord-session-handoff.md`.
- 읽지 않음: lane 내부의 omo 세션 대화(`~/.omo/agent/sessions`), Dori가 사용자 메시지를 어떻게 이해하고 답했는지의 품질, 비용·토큰.
- 기간: 2026-10-09 ~ 11-01.
- 분류 방법의 한계: 작업 유형은 lane 제목 키워드, 메시지 의도는 키워드 규칙이다. 근사치이며 정확하지 않다.

## 관찰

### 작업 유형 (lane 165건, 제목 키워드 근사)
| 유형 | 건수 | 예 |
| --- | --- | --- |
| 논문·코드·자료 조사와 분석 | 약 47 | 논문 deep read, 봇 내부 구조 조사, 세션 실패 분석 |
| 대량 추출·변환 (fan-out) | 약 32 | "lane 1~4", 태깅, 강의 가이드 일괄 변환 |
| 코드 작성·수정 | 약 31 | 벤치 러너, 프록시, 런처 수정 |
| 시각 자료·페이지·덱 | 약 14 | 구조도 HTML, 슬라이드 |
| 기타 | 약 41 | |

제목에 draft가 들어간 lane은 3건이고 모두 조사 결과물의 일부였다. "초안 작성 요청"은 별도 사용 유형이 아니었다.

### 병렬성
- 동시 lane 최대 11. 하루 최다 46개(10-29), 22개(10-19). 같은 주제를 "lane 1/2/3/4 (recovery)"로 나눠 돌림.
- Lead 수준의 fan-out(여러 lane 동시 개설)이 흔하다.

### 대화
- 메시지 1,053건 / 3주, 길이 중앙값 27자, 80분위 약 112자. 첨부 4건.
- 73%(767건)가 lane 스레드 안. lane 165개가 19개의 장기 스레드에서 나왔고 한 스레드에서 42개까지.
- 새벽 0~3시 메시지 약 20%. 자리에 없는 비동기 사용.
- 의도(키워드 근사): 질문 381, 지시 352, 상태 확인 158, 방향 수정 109, 취소·중단 3.

### 위임과 검증
- 모든 lane에 완료 신호(`done`)가 위임 시점에 붙음: 파일 존재 156건, 명령 stdout 패턴 9건.
- 이력: done-claimed 139, verified-done 63, not-done 4, Lead의 반박(objection) 3.
- brief 틀: 목표, 사용자 맥락, 제약(예: 읽기 전용, 특정 경로 수정 금지), 산출물 경로, 완료 신호, 보고 규칙. 보고 태그는 `[REPORT] <key> | milestone|blocker|question|done | <내용>`.
- "lane은 모든 신호가 실제로 읽힐 때만 닫힌다" 규칙(`done-protocol`).

### 시간
- 위임 → 완료 주장: 중앙값 6.3분, 25분위 4.0, 75분위 12.7, 90분위 24.7.
- 위임 → 종료: 중앙값 10.5분, 90분위 154.6.
- 설정: 15분 넛지, 20분 보고, 5분 후 종료(`config.json`). lane의 27%(45건)가 넛지를 받음.
- 모델: sonnet(medium) 약 100, haiku 21, opus 11. 작업마다 고름.

### 운영 구조
- Lead 세션은 하나(OMO, 단일 `lead-session-id`). 수신 리스너와 감시자는 별도 프로세스(LaunchAgent). 메시지는 배치로 Lead에 전달됨(INBOUND_BATCH 68).
- 감시 유닛: watch(lane 완료 신호), dead-panes, host guard(부하·메모리·디스크), freshness, inbound. 알림 로그의 LANE_DONE_CLAIMED 119, NUDGED 45.
- Lead 교체 절차가 별도 runbook(`discord-session-handoff.md`)과 handoff 백업 파일로 존재: Lead의 대화 맥락이 교체되는 일이 실제로 있다.
- 첫 lane 제목이 "Make Dori answer owner messages quickly": 응답성이 초기 관심사였음.

## 설계에 주는 함의 (추론)

1. 1st 대표 시나리오를 "초안 작성"에서 "조사·분석·변환을 맡기고 완료 신호를 정하는" 흐름으로 바꾼다.
2. 완료 신호는 위임 시점에 정한다 → **사용자가 1st에 포함하기로 결정함.**
3. 방향 수정(109)이 취소(3)보다 훨씬 많으므로 revise를 일급으로 다룬다.
4. 동시 lane과 Lead 수준 fan-out이 일상적이다 → "한 번에 하나(D2)"와 어긋남. 미결.
5. 주제 스레드가 장기 맥락 단위처럼 쓰인다 → Lead conversation의 단위가 질문으로 남는다. 미결. ([1st 시나리오 재정렬](1st-design/scenario-realigned.md) 참조)
6. 침묵 기준의 기본값 후보: 넛지 15분, 보고 20분, 완료 시간 분포(중앙값 6분, 90분위 25분).
7. 보고 태그가 Up 메시지 종류(progress/ask/blocker/result)와 거의 일치한다.
8. 운영 감시 유닛이 이미 분리되어 있다 → multi-bot의 "인프라 감독 봇" 후보의 실제 형태.
