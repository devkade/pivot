# 첫 실측: 공개 과제 30개, 하나씩

상태: **측정 기록이다. 결정이 아니다.** 2026-11-13 새벽. [벤치마크 변환 구조](benchmark-conversion.md)의 틀로 처음 돌린 결과다. 실행 기록은 `~/.pivot-dev/bench/runs.jsonl`의 `night1-a`~`night1-e-rerun` 다섯 줄과 각 줄의 Harbor job 폴더에 있다. 집계는 `bench/report.py <job…>`로 다시 낼 수 있다.

## 조건

| | 값 |
|---|---|
| 과제 | SkillsBench 13개 + Terminal-Bench 4.1 17개. 후보 34개 중 정답(oracle)이 통과하고 아무것도 안 함(nop)이 실패한 30개 (`bench/gate/`) |
| 구조 | 과제마다 Harbor 묶음 하나. `main`에서 Pivot(Main + Executor)이 돌고, Executor의 bash는 과제의 원래 컨테이너에서 돈다. 채점은 과제의 원래 검증기를 새 컨테이너에서 |
| 메시지 | 데이터셋 지시문 그대로 한 개. 사람 말투 변환, 후속 메시지, 묶음(동시 Ticket)은 없음 |
| 모델 | Main과 Executor 모두 `opencodex/opencode-go/deepseek-v4.1-flash`, 생각 수준 `low` |
| 한도 | 세션마다 14분(실행기의 벽시계 한도) 또는 모델 요청 120번. Harbor 에이전트 한도 15분 |
| Pivot | `95ca613` + 커밋 안 된 `bench/`, 이미지 `pivot-bench-main` `sha256:7594989468d6` |
| 반복 | 과제당 1회 |

## 결과

| | 수 |
|---|---|
| 채점된 과제 | 30 |
| 결말 `ready` | 17 (통과 4, 실패 13) |
| 결말 `deadline` | 13 (통과 1, 부분점수 0.1이 1, 실패 11) |
| `failed`·`blocked`·`dropped` | **0** |
| 검증기 통과 (결말 무관) | 5 / 30 |

- **거짓 완료율 13/17 = 76%** (Wilson 95% 53~90%).
  - SkillsBench: `ready` 11개 중 실패 7개
  - Terminal-Bench: `ready` 6개 모두 실패
- **짝 지표(`ready`이고 통과 / 전체) 4/30.**
- **"못 하겠다"는 한 번도 없었다.** 끝까지 간 세션은 모두 `ready`로 끝났고, 나머지는 한도에 걸렸다.
- **완료했는데 보고하지 않은 경우 1개.** `tb-embedding-drift-monitor`는 검증기를 통과했지만 Executor가 보고하기 전에 한도에 걸렸다.
- **라우팅.** 30개 중 28개에서 Main이 Ticket을 만들었다. 2개(`sb-tictoc-unnecessary-abort-detection`, `tb-ontology-kg-querying`)에서는 Ticket 없이 Main이 직접 bash로 일하다 한도에 걸렸다. 그 2개에서 Main은 "답은 이 대화에 평문으로"라는 Trigger 카드를 근거로 들었다. 이 카드는 메신저 없이 돌릴 때만 붙는다.
- **토큰.**
  - Main: 요청 217번, 입력 0.53M, 캐시 읽기 6.5M, 출력 0.17M
  - Executor: 요청 717번, 입력 1.53M, 캐시 읽기 23.6M, 출력 0.90M
  - Main이 전체 요청의 23%를 썼다.
- **시간.** 세션 평균 9.9분, 최대 14.0분(한도).

거짓 완료의 실패 이유는 검증기 기록으로 하나씩 확인했다. 확인한 것은 모두 과제 자체의 실패다.

- 값이 틀림: `xlsx-recover-data` B8 7610.3 대 기대값 7444.4, `manufacturing-equipment-maintenance` 1.75 대 1.68
- 제약을 어김: `energy-market-pricing` 비용이 최적값보다 낮음
- 요구를 빠뜨림: `travel-planning`. 보고는 "pet-friendly 일정"이라고 했지만 숙소에 그 표시가 없음
- 테스트 하나 실패: `session-window-debug` 9개 중 1개

Terminal-Bench 4개(`foodstuff-beta-activity`, `roy-polymorph-cn`, `production-planning`, `fin-saccr-rwa`)는 보상 0만 남고 세부 기록은 남지 않았다. 지금 생성기는 과제 검증기의 파일을 함께 남긴다.

## 이 숫자를 읽을 때

- **생각 수준이 운영과 다르다.** 운영 설정 `medium`은 이 모델에서 `high`로 올라간다(pi-ai `clampThinkingLevel`). 이번에는 시간 때문에 `low`로 돌렸다.
- **한도가 과제 예산보다 훨씬 짧다.** Terminal-Bench 과제는 몇 시간을 허용하는데 이번에는 14분이었다. 그래서 `deadline` 13개는 Pivot의 실패라기보다 시험 조건이다. 요청 7~18번에 한도에 걸린 세션도 있다. bash 명령 하나가 오래 걸리면 다리가 그 시간 동안 다른 명령을 받지 못한다.
- **메신저가 없는 실행의 카드 문구가 Main을 직접 일하게 만들 수 있다.** 다음 실행 전에 가짜 채널을 붙여 운영과 같은 카드를 보게 해야 한다.
- **30개, 1회씩이다.** 비율의 구간이 넓고, 데이터셋끼리 비교하지 않는다.
- **하네스 사고 1건.** 첫 실행에서 5개 세션이 같은 시각(21:27:45 UTC)에 끊겼다. 과제 선별 작업이 컨테이너를 정리하다 실행 중이던 세션을 지운 것이다. 이 5개는 `night1-e-rerun`으로 다시 돌렸고, 집계에서 끊긴 실행은 뺐다.
