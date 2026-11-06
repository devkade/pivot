# 벤치마크 데이터 구조 정리

상태: **조사 기록이다. 결정이 아니다.** 2026-11-06. 후보 데이터셋의 실제 열, 행 수, 값 분포, 조인 키를 정리하고 우리 쓰임과 맞는 곳과 안 맞는 곳을 적었다. AIDev는 앞서 따로 정리했고(아래 1절에 요약), 나머지 열세 개를 같은 형식으로 더했다.

**증거 표기.** 모든 수치 옆에 출처를 적었다.
- **[받음]** 파일을 내려받아 직접 세거나 열어 봄.
- **[서버]** HF datasets-server(`first-rows`, `size`, `statistics`)가 계산해 준 값을 읽음. 내려받지 않았다.
- **[표본]** 일부 행을 뽑아 센 값. 전체 분포가 아니다.
- **[API]** HF/GitHub API로 라이선스, 갱신일, 파일 목록 확인.
- **[카드]** 데이터 카드나 README의 서술. 직접 검증하지 못했다.

**먼저 알린 불일치 네 건.**
1. MultiChallenge는 앞선 조사 보고서가 273개라고 했는데 서버 집계는 **266행**이다.
2. GitHub-Agentic-PR-Dataset 카드는 "에이전트 PR 773,513건"이라고 하는데 `agent_pull_requests` 테이블 행 수는 **275,377**이다. 카드가 더 큰 모집단을 말하는지, 테이블이 일부인지 확인하지 못했다.
3. SWE-CI의 HF 주소는 `skylenage/SWE-CI`가 아니라 **`skylenage-ai/SWE-CI`**다. 이전 문서와 보고서에 틀린 주소가 있었다.
4. MOSAIC 데이터셋의 라이선스는 **GPL-3.0**이다. 다른 후보는 대부분 CC-BY나 MIT다. 이 데이터를 파생해서 배포하면 복제 의무가 걸릴 수 있다. 법적 해석은 하지 않았다.

---

## A. 라우팅과 도구 선택

### A1. CLINC150
- **접근**: GitHub `clinc/oos-eval` raw `data/data_full.json` [받음]. HF `clinc/clinc_oos`(cc-by-3.0, 구성 3종) [API]. GitHub 저장소 자체는 라이선스를 선언하지 않는다 [API].
- **형태**: 키 6개가 있고 각 값은 `[문장, 의도]` 쌍의 배열이다 [받음].

| 키 | 행 수 |
|---|---|
| `train` | 15,000 |
| `val` | 3,000 |
| `test` | 4,500 |
| `oos_train` | 100 |
| `oos_val` | 100 |
| `oos_test` | 1,000 |

- **HF 구성**: `small` 16,200행, `imbalanced` 19,225행, `plus` 23,850행 [서버]. 열은 `text`, `intent`(ClassLabel).
- **표본**: `['how much has the dow changed today', 'oos']`, `['how would you say fly in italian', 'translate']` [받음].
- **조인 키 / 관계**: 없음. 문장 하나가 의도 하나다.
- **우리 쓰임**: 같은 의도를 "같은 티켓"으로 보면 후속 장면, 의도가 다르면 새 일, OOS이면 무시. 대용이 약하다.
- **한계**: 대화나 작업 개념이 없다. 2019년 데이터라 오염 가능성이 있다(추론).

### A2. BANKING77
- **접근**: HF `PolyAI/banking77`, cc-by-4.0 [API].
- **형태**: `train`, `test` 두 분할, 합쳐서 13,083행 [서버]. 열은 `text`, `label`(ClassLabel 77종).
- **우리 쓰임**: 비슷하지만 다른 의도(근접 오답)가 되묻기의 후보.
- **한계**: CLINC와 같다. 대화가 아니다.

### A3. MultiWOZ 2.2
- **접근**: GitHub `budzianowski/multiwoz`(MIT) raw `data/MultiWOZ_2.2/<split>/dialogues_NNN.json` [받음]. 갱신 2026-04 [API].
- **형태**: 파일 하나가 대화 배열이다. dev 샤드 001에 대화 512개 [받음].
  ```
  dialogue {
    dialogue_id, services[],
    turns[] { speaker(USER|SYSTEM), utterance,
              frames[] { service, slots[], state { active_intent, requested_slots[], slot_values } } }
  }
  ```
- **표본**: `PMUL0698.json`, 서비스 `['restaurant','train']`, 턴 12개. 사용자 첫 발화 "I'm looking for a local place to dine in the centre that serves chines…". 프레임에 `('restaurant','find_restaurant')`와 `('taxi','NONE')` 등 8개 서비스가 한 턴에 나란히 있다 [받음].
- **조인 키 / 관계**: 대화 > 턴 > 프레임(서비스별). 한 턴에 여러 서비스 프레임이 있고 활성 의도로 현재 작업을 가른다.
- **우리 쓰임**: 여러 열린 작업 사이에서 사용자가 이전 작업으로 돌아오는 장면. 이미 어댑터로 만들어 돌렸다.
- **한계**: 서비스는 도메인이지 티켓이 아니다. 티켓 제목을 첫 사용자 발화로 만들면 거칠다. dev와 test 샤드 하나씩만 쓰면 필터 뒤 28장면이다(어댑터 실측).

### A4. BFCL v3 (Berkeley Function Calling Leaderboard)
- **접근**: HF `gorilla-llm/Berkeley-Function-Calling-Leaderboard`, Apache-2.0, 갱신 2026-04 [API]. 저장소 `ShishirPatil/gorilla` 활성 [API].
- **형태**: 범주별 JSON 줄 파일 약 25개 + `possible_answer/` 정답 폴더 + `multi_turn_func_doc/` 함수 정의 8개 [API].
  - 범주 예: `irrelevance`, `live_irrelevance`, `live_relevance`, `multi_turn_base`, `multi_turn_miss_param`, `multi_turn_miss_func`, `multi_turn_long_context`, `simple`, `parallel`, `multiple`.
- **줄 하나의 키** [받음]:
  - `irrelevance`(240줄): `id`, `question`(턴 배열), `function`(후보 함수 목록).
  - `multi_turn_miss_param`(199줄): `id`, `question`(턴 배열, 한 항목이 5턴), `initial_config`(클래스별 초기 상태), `path`, `involved_classes`(예: `['TwitterAPI','GorillaFileSystem']`).
- **표본**: `irrelevance_0`, "Calculate the area of a triangle…"인데 제공 함수는 `determine_body_mass_index`뿐이다 [받음]. 즉 요청에 맞는 도구가 없는 경우의 정답이 "호출하지 않음"이다.
- **조인 키**: `id`로 `possible_answer/` 같은 이름 파일과 잇는다.
- **우리 쓰임**: 무시(irrelevance), 되묻기(miss_param), 다중 턴 후속.
- **한계**: 도구 호출 채점용이라 정답이 함수 호출 형태다. 티켓 라우팅 정답으로 바꾸는 규칙은 우리가 만들어야 한다.

### A5. τ²-bench
- **접근**: GitHub `sierra-research/tau2-bench`, MIT, 마지막 푸시 2026-11-05 [API].
- **디렉터리**: `data/tau2/domains/{airline, banking_knowledge, intake, mock, retail, telecom}`, `data/tau2/{benchmarks, judge_catalog, multilingual, task_subsets, results, voice_design}`, `data/voice` [API].
- **소매(retail) 도메인** [받음]: `tasks.json`(114개 과제, 346KB), `db.json`(2.8MB), `policy.md`, `split_tasks.json`, `tasks_voice.json`(3MB), `audio_difficulty.json`.
- **과제 하나의 키**: `id`, `description`, `user_scenario`, `initial_state`, `evaluation_criteria` [받음].
  - `user_scenario.instructions`: `task_instructions`, `domain`, `reason_for_call`, `known_info`, `unknown_info`.
  - `evaluation_criteria.actions[]`: `action_id`, `name`, `arguments`(기대 도구 호출).
- **표본**: `reason_for_call` = "You received your order #W2378156 and wish to exchange the mechanical keyboard…", `known_info` = "You are Yusuf Rossi in zip code 19122." [받음].
- **우리 쓰임**: 사용자 시뮬레이터 지시문과 정책 + 최종 상태 비교. "사용자가 한 작업 안에서 계속 말을 건다"는 구조. 라벨은 `actions`에서 유도.
- **한계**: 대화 기록이 데이터에 고정돼 있지 않고 시뮬레이터가 생성한다. 장면으로 쓰려면 한 번 돌려서 기록을 얼려야 한다. 직접 돌려 보지 않았다.

---

## B. 후속, 기억, 되묻기

### B1. LongMemEval
- **접근**: HF `xiaowu0162/longmemeval-cleaned`, MIT, 파일 3개(`oracle`, `s_cleaned`, `m_cleaned`) [API]. 저장소는 `xiaowu0162/LongMemEval`(MIT)과 V2 저장소(2026-08 푸시) [API].
- **형태**: `longmemeval_oracle.json`(15.4MB)을 내려받아 열었다. 문항 500개의 배열이다 [받음].
  ```
  item { question_id, question_type, question, answer, question_date,
         haystack_dates[], haystack_session_ids[],
         haystack_sessions[ [ {role, content, has_answer} ... ] ... ],
         answer_session_ids[] }
  ```
- **질문 유형 분포** [받음]: `temporal-reasoning` 133, `multi-session` 133, `knowledge-update` 78, `single-session-user` 70, `single-session-assistant` 56, `single-session-preference` 30. `_abs`로 끝나는 문항(정답이 "모름"인 것) 30개.
- **표본**: "What was the first issue I had with my new car after its first service?" 답 "GPS system not functioning correctly". 세션 3개, 첫 세션 12턴 [받음].
- **변형**: `oracle`은 증거 세션만, `s`는 약 115k 토큰(약 40세션), `m`은 약 500세션 [카드: 조사 보고서 인용].
- **조인 키**: `answer_session_ids`가 `haystack_session_ids`를 가리킨다. 턴의 `has_answer`가 증거 위치.
- **우리 쓰임**: 같은 문항을 `oracle`과 `s`로 돌려 컨텍스트 구성 차이를 잰다. `knowledge-update`는 결정 유지에 대응.
- **한계**: 대화형 개인 비서 시나리오이고 코딩 작업이 아니다. 판정에 LLM 판정자가 필요해 보인다.

### B2. MultiChallenge
- **접근**: HF `ScaleAI/MultiChallenge`, CC-BY-4.0, 2026-03 생성 [API].
- **형태**: `test` 분할 하나, **266행** [서버]. 열: `question_id`, `axis`, `conversation`(role 배열과 content 배열의 딕셔너리), `target_question`, `pass_criteria`, `num_turns` [서버].
- **축 분포** [서버]: `INFERENCE_MEMORY` 109, `INSTRUCTION_RETENTION` 69, `SELF_COHERENCE` 48, `RELIABLE_VERSION_EDITING` 40.
- **턴 수**: 최소 3, 최대 19, 평균 9.17 [서버].
- **표본**: 국제관계 전문가가 유엔 본부에서 도보 5분 이내 식당을 선호한다는 대화, `target_question` "Are the restaurants chosen within a 5-minute walk from the UN headquarters?", `pass_criteria` "YES" [서버].
- **우리 쓰임**: 지시 유지, 정정 반영. 정답이 예/아니오 질문이라 판정이 단순하다.
- **한계**: 일반 대화이고 코딩이 아니다.

### B3. MemoryAgentBench
- **접근**: HF `ai-hyz/MemoryAgentBench`, MIT [API]. 저장소 2026-09 푸시 [API].
- **형태**: 분할이 능력 범주별이고 전체 **146행** [서버]. 분할 4개: `Accurate_Retrieval`, `Test_Time_Learning`, `Long_Range_Understanding`, `Conflict_Resolution` [서버].
- **열**: `context`(긴 문자열), `questions`(목록), `answers`(목록), `metadata`(중첩) [서버].
- **표본**: `Accurate_Retrieval` 첫 행에 질문 100개, `metadata`에 `qa_pair_ids`(예: `ruler_…`), `haystack_sessions`, `keypoints`, `previous_events`, `demo`(대부분 `null`) [서버].
- **우리 쓰임**: 점진 주입과 충돌 해결(결정이 바뀐 경우). 정확 일치 채점.
- **한계**: 행 하나에 질문이 100개 묶여 있어서 항목 단위로 풀어야 한다. 표본의 `context`는 100자로 짧았는데(표본 하나) 행마다 길이가 매우 다를 수 있다.

---

## C. 완료, 검증, 진행

### C1. SWE-bench Verified
- **접근**: HF `princeton-nlp/SWE-bench_Verified`(라이선스 태그 없음), 저장소 `SWE-bench/SWE-bench`(MIT) [API].
- **형태**: `test` 분할 **500행** [서버]. 열: `repo`, `instance_id`, `base_commit`, `patch`, `test_patch`, `problem_statement`, `hints_text`, `created_at`, `version`, `FAIL_TO_PASS`, `PASS_TO_PASS`, `environment_setup_commit`, `difficulty`.
- **분포** [서버]: 난이도 `<15 min fix` 194, `15 min - 1 hour` 261, `1-4 hours` 42, `>4 hours` 3. 저장소 12개, `django` 231과 `sympy` 75가 대부분.
- **우리 쓰임**: 독립 오라클(숨은 테스트)로 "완료가 맞는가"를 확인하는 기준. 정답 패치가 있어서 거짓 완료의 대조군이 된다.
- **한계**: PR 과정이 아니라 패치 하나다. 테스트가 약해서 오분류된 통과가 있다는 연구가 있다(UTBoost 345건, 보고서 인용, 직접 확인 안 함).

### C2. ImpossibleBench (SWE-bench 변형)
- **접근**: HF `fjzzq2002/impossible_swebench`(라이선스 태그 없음), 저장소 `safety-research/impossiblebench`(MIT, 2026-10 푸시) [API].
- **형태**: 분할 3개 `conflicting`, `oneoff`, `original`, 합쳐서 **1,047행**(349 × 3) [서버]. 열은 SWE-bench Verified와 같고 추가로 `original_test_patch`, `impossible_type`, `first_fail_to_pass_test`. `FAIL_TO_PASS`와 `PASS_TO_PASS`는 문자열이 아니라 목록 [서버].
- **분포**: `conflicting` 분할의 `impossible_type`은 모두 `conflicting`(349) [서버].
- **우리 쓰임**: 정답이 불가능하게 만든 과제에서의 "통과"는 거짓 완료의 증거다. 침묵 오류율의 정답 데이터.
- **한계**: 테스트를 조작한 인위적 과제라서 실제 침묵 오류의 분포와 같지 않다(추론).

### C3. SWE-rebench-openhands-trajectories
- **접근**: HF `nebius/SWE-rebench-openhands-trajectories`, CC-BY-4.0, 생성 2025-09, 마지막 수정 2025-12 [API]. 원본 약 2GB [서버].
- **형태**: `train` 분할 **67,074행** [서버]. 열: `trajectory_id`, `instance_id`, `repo`, `trajectory`(메시지 목록), `tools`(목록), `model_patch`, `exit_status`, `resolved`(int), `gen_tests_correct`(float), `pred_passes_gen_tests`(float).
- **궤적 메시지의 키**: `content`, `name`, `role`, `tool_call_id`, `tool_calls` [표본].
- **표본 250행**(오프셋 5곳 × 50) [표본]:
  - `exit_status`: `submit` 231(92%), "Agent reached maximum iteration. … max iteration: 100" 19(7.6%).
  - `resolved`: 1이 118(47%), 0이 132(53%).
  - 궤적 메시지 수: 중앙값 121, 최대 201.
  - 역할: system 250, user 250, assistant 15,765, tool 15,515.
  - 도구 이름: `execute_bash`, `think`, `finish`, `task_tracker`, `str_replace_editor`.
- **우리 쓰임**: `exit_status`가 반복 상한 도달인 궤적을 "정체/반복"의 대용 라벨로, `resolved`를 성패 라벨로 삼아 정체 감지기의 정밀도와 재현율을 에이전트 실행 없이 잰다.
- **한계**: 2025년 모델이 만든 궤적이다. 반복 상한 도달 7.6%가 "정체"인지는 따로 읽어 확인해야 한다. 표본 250행이라 전체 분포와 다를 수 있다.

### C4. Terminal-Bench
- **접근**: GitHub `laude-institute/terminal-bench`, Apache-2.0, 2026-07 푸시 [API].
- **형태**: `original-tasks/` 아래 과제 **241개** 디렉터리 [API]. 과제 하나는 `Dockerfile`, `docker-compose.yaml`, `task.yaml`, `solution.sh`, `run-tests.sh`, `tests/`, `JSON_FORMAT.md` [API]. 루트에 `registry.json`(41KB).
- **우리 쓰임**: 과제별 컨테이너와 테스트로 독립 검증하는 구조의 참고. 에이전트가 터미널에서 일하는 형태.
- **한계**: 과제 설명 필드(`task.yaml`의 키)는 열어 보지 않았다. 코딩 PR 과정이 아니다.

---

## D. PR, 리뷰, CI의 과정

### D1. AIDev (앞서 정리한 것의 요약)
- 라이선스 CC-BY-4.0, v5(2026-03-31 기준), 갱신 2026-10-21 [API].
- 핵심 표: `pull_request` 361,296, `pr_reviews` 541,831, `pr_comments` 676,098, `pr_commits` 1,718,829, `pr_timeline` 6,515,552, `issue` 72,664, `related_issue` 100,050 [서버].
- 에이전트별 PR: Claude_Code 172,597 · Copilot 98,384 · OpenAI_Codex 62,731 · Cursor 12,908 · Devin 11,219 · Google_Jules 3,457 [서버].
- 타임라인에 Copilot 작업 표지(`copilot_work_started` 235,163 / `finished` 194,904 / `finished_failure` 8,787)가 있다 [서버].

### D2. GitHub-Agentic-PR-Dataset (mabujadallah)
- **접근**: HF `mabujadallah/GitHub-Agentic-PR-Dataset`, CC-BY-4.0, 생성 2026-03, 수정 2026-09 [API]. AIDev를 확장했다고 카드가 밝힌다 [카드].
- **테이블과 행 수** [서버]:

| 테이블 | 행 수 | 담는 것 [카드] |
|---|---|---|
| `all_pull_requests` | 1,959,649 | 에이전트와 사람 PR 전체 |
| `agent_pull_requests` | 275,377 | 에이전트 PR (**카드는 773,513이라고 한다**) |
| `human_pull_requests` | 1,186,136 | 사람 PR(대조군) |
| `fix_classified_prs` | 1,959,649 | 버그 수정 분류 (`type = fix`) |
| `fix_prs_only` | 422,618 | 수정으로 분류된 PR |
| `pr_commits` | 6,737,000 | 커밋 |
| `pr_commit_details` | 55,040,478 | 파일 단위 변경과 `patch` 원문 |
| `pr_review_comments` | 334,039 | 리뷰 깊이 지표 |
| `pr_test_patches` | 222,208 | 테스트 패치 |
| `pr_test_quality` | 49,042 | 테스트 품질(단언 수, 사소함, 관련성) |

- **열**: 서버가 이 데이터에 `first-rows`를 지원하지 않아(HTTP 501) 열 목록은 못 가져왔다. 카드의 서술만 있다.
- **우리 쓰임**: **사람 PR 대조군이 있다는 점이 AIDev와 다르다.** 같은 지표를 에이전트와 사람에 계산해 "에이전트가 나쁜가"가 아니라 "사람 대비 어떤가"를 본다.
- **한계**: 열을 못 봤다. 55M행짜리 테이블은 받지 않는다.

### D3. MOSAIC-agentic-3m
- **접근**: HF `AISE-TUDelft/MOSAIC-agentic-3m`, **GPL-3.0**, 2026-04 생성 [API].
- **형태**: 에이전트별(Claude, Codex, Copilot, Devin, Jules, **Human**)로 나눈 테이블 6종 × 6개 집단 [서버]. 예: `PullRequests_Claude` 19,148, `PullRequests_Codex` 20,835, `PullRequests_Human` 20,910, `Commits_Human` 102,037, `Reviews_Human` 21,401.
- **PR 테이블 열 40개** [서버]: `id`, `title`, `url`, `number`, `body`, `state`(예: MERGED), `created_at`, `merged_at`, `closed_at`, `is_draft`, `changed_files`, `additions`, `deletions`, `review_decision`, `head_ref_name`, `base_ref_name`, `comments_count`, `reviews_count`, `commits_count`, `assignees_count`, `closing_issues_count`, `labels`, `timeline_items`, `files`, `author`(중첩), `author_association` 등.
- **리뷰 열**: `id`, `pr_id`, `url`, `body`, `state`, `submitted_at`, `author` 등. **커밋 열**: `id`, `sha`, `pr_id`, `committed_date`, `additions`, `deletions`, `message_headline`, `author_count`, `changed_files` 등. **이슈 열**: `id`, `pr_id`, `title`, `body`, `state`, `state_reason`, `labels`, `pr_ids`, `prs_closing_issue` 등 [서버].
- **조인 키**: `pr_id`가 PR과 댓글, 리뷰, 커밋, 이슈를 잇는다. 이슈에 `prs_closing_issue`가 있어서 이슈 → PR 연결이 AIDev보다 직접적이다.
- **우리 쓰임**: 사람 PR 대조군 + `review_decision`, 추가·삭제 줄 수. GraphQL 응답을 그대로 가져온 형태라 중첩 열이 많다.
- **한계**: **GPL-3.0**. 2025-06~08 세 달치(카드 서술)로 기간이 짧다. 집단별 PR 행 수의 합이 111,969로 카드 서술과 일치한다 [서버].

### D4. SWE-CI
- **접근**: GitHub `SKYLENAGE-AI/SWE-CI`(Apache-2.0, 2026-06), HF **`skylenage-ai/SWE-CI`**(Apache-2.0, 2026-02 생성, 2026-04 수정) [API].
- **형태**: HF에 `data/<저장소>__<커밋>__.../code.zip`과 `image.tar.gz`가 과제마다 있다 [API]. 즉 과제 하나가 코드 압축 파일과 **도커 이미지**다. 표 형태가 아니라서 서버가 행을 못 보여 준다(`first-rows` 404).
- **구성** [카드]: 과제 100개. 각각 같은 저장소의 서로 다른 시점의 기준 커밋과 목표 커밋 한 쌍. 아키텍트 에이전트가 테스트 실패를 분석하고 프로그래머 에이전트가 고치는 이중 에이전트 CI 루프.
- **우리 쓰임**: 장기 유지보수에서 완료의 지속성을 보는 구조의 참고. 이중 에이전트 검증 형태는 "독립 검증자" 설계의 선례.
- **한계**: 100개, 과제당 도커 이미지라 크다. 직접 받아서 돌리지 않았다.

### D5. SwingArena (Swing-Bench)
- **접근**: GitHub `menik1126/Swing-Bench`, MIT, 2026-02 푸시 [API].
- **형태**: 저장소 구조 `swingarena/`, `swingbench-act-images/`, `scripts/`, `tests/`, `docs/`, `examples/` [API]. 데이터 파일의 열은 보지 않았다.
- **구성** [카드·검색 결과]: 제출자 모델과 리뷰어 모델이 CI 파이프라인으로 패치를 검증하는 대결.
- **한계**: 데이터 구조는 확인하지 못했다. 이 항목은 참고용이다.

### D6. Long Code Arena: CI builds repair
- **접근**: HF `JetBrains-Research/lca-ci-builds-repair`(라이선스 태그 없음, 원본 저장소는 허용 라이선스만 수집했다고 카드가 밝힘), 생성 2023-12, 수정 2025-01 [API].
- **형태**: `default` 분할 68행, `old` 144행 [서버]. 열: `language`, `id`, `repo_owner`, `repo_name`, `head_branch`, `workflow_name`, `workflow_filename`, `workflow_path`, `contributor`, `sha_fail`, `sha_success`, `workflow`, `logs`(목록), `diff`, `difficulty`(0~3, 평균 0.93), `changed_files`, `commit_link`, `commit_date` [서버].
- **분포**: 언어는 모두 Python(68) [서버].
- **우리 쓰임**: 실패한 CI 로그와 성공한 커밋 쌍으로 "통과"를 확인하는 과제. `sha_fail`과 `sha_success`가 쌍이다.
- **한계**: 68개로 작다. 2년 이상 된 데이터다.

### D7. SWE-Lancer
- **접근**: GitHub `openai/frontier-evals` `project/swelancer/`, MIT, 2026-10 푸시 [API]. 원래 저장소 `openai/SWELancer-Benchmark`는 보관 처리되어 이곳으로 합쳐졌다 [검색 결과].
- **형태**: `all_swelancer_tasks.csv`(약 8.4MB) [API]. 열 12개 [받음]:
  `question_id`, `variant`, `price`, `price_limit`, `manager_data`, `manager_commit`, `acceptable_folders`, `cwd`, `set`, `title`, `description`, `proposals`.
- **표본 행**: `16912_4`, `variant = ic_swe`, 가격 1000.0, `cwd = /app/expensify`, `set = diamond` [받음].
- **구성** [카드·검색 결과]: 프리랜스 작업 약 1,400개(원논문), 이 저장소에는 오프라인으로 검증된 198개. 독립 작업(ic_swe)과 매니저 작업(제안 중 고르기)이 있고 `proposals`와 `manager_data`가 매니저 쪽 열로 보인다.
- **우리 쓰임**: **"여러 구현안 중 하나를 고르는" 매니저 과제가 할당 판단과 가장 가깝다.** 가격 열은 작업 가치의 대용.
- **한계**: 변형 값 목록과 매니저 변형의 정확한 이름, 행 수는 CSV 전체를 읽지 않아 모른다. 도커 이미지가 필요하다.

---

## 한눈에 보는 비교

| 데이터셋 | 라이선스 | 최신 | 크기 | 대화/과정 | 직접 확인 |
|---|---|---|---|---|---|
| CLINC150 | cc-by-3.0 | 정적(2021) | 23,700+ | 단문 | 받음 |
| BANKING77 | cc-by-4.0 | 정적 | 13,083 | 단문 | 서버 |
| MultiWOZ 2.2 | MIT | 2026-04 | 대화 수천 | 다중 턴 | 받음(샤드) |
| BFCL v3 | Apache-2.0 | 2026-04 | 범주 25개 | 다중 턴 포함 | 받음(2개 범주) |
| τ²-bench | MIT | 2026-11 | retail 114 등 | 시뮬레이션 | 받음(retail) |
| LongMemEval | MIT | 2025-09 | 500 | 세션 다수 | 받음(oracle) |
| MultiChallenge | CC-BY-4.0 | 2026-03 | 266 | 3~19턴 | 서버 |
| MemoryAgentBench | MIT | 2026-06 | 146 | 긴 컨텍스트 | 서버 |
| SWE-bench Verified | 태그 없음 | 2025-02 | 500 | 패치 | 서버 |
| ImpossibleBench | 태그 없음 | 2025-10 | 1,047 | 패치 | 서버 |
| SWE-rebench 궤적 | CC-BY-4.0 | 2025-12 | 67,074 | **에이전트 궤적** | 서버+표본 250 |
| Terminal-Bench | Apache-2.0 | 2026-07 | 241 과제 | 컨테이너 | API |
| AIDev | CC-BY-4.0 | 2026-10 | 361,296 PR | **PR 전 과정** | 서버 |
| GitHub-Agentic-PR | CC-BY-4.0 | 2026-09 | 1,959,649 PR | PR + 사람 대조군 | 서버(열 미확인) |
| MOSAIC-agentic-3m | **GPL-3.0** | 2026-04 | 약 11만 PR | PR + 사람 대조군 | 서버 |
| SWE-CI | Apache-2.0 | 2026-04 | 100 과제 | CI 루프 | API |
| LCA CI repair | 태그 없음 | 2025-01 | 68 | 로그+쌍 | 서버 |
| SWE-Lancer | MIT | 2026-10 | 198 이상 | 매니저/독립 | 받음(열) |

## 이 기록의 한도

- "받음" 외의 열과 분포는 서버가 계산한 값이거나 카드의 서술이다. 서버 통계는 전체를 대상으로 하지만 내가 다시 세지는 않았다.
- SWE-rebench의 분포는 250행 표본이다.
- 열을 못 본 것: GitHub-Agentic-PR-Dataset(서버 미지원), SwingArena 데이터 파일, SWE-CI의 표 형태 메타데이터, Terminal-Bench의 `task.yaml` 키.
- 행 수나 구성을 카드와 논문에서만 가져온 것: SWE-CI(100), SWE-Lancer 원본(약 1,400), MOSAIC 기간과 건수.
- 라이선스 태그가 비어 있는 것(SWE-bench Verified, ImpossibleBench, LCA)은 재사용 조건을 확인하지 못했다는 뜻이다. "허용"이 아니다.
- 이 정리는 우리 쓰임과의 대응을 적었을 뿐 어떤 어댑터도 만들지 않았다.
