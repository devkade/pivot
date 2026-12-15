// Cases taken from the pivot-dev session history, for the routing eval's real-model run
// (`run.ts`). Each case is one message Main actually received with a candidate card, the card as Main
// saw it, and the action the #717 rule asks for. `extract.ts` cuts them out of a snapshot of the live
// session database; this file is the committed result, because the snapshot itself is machine-local.
//
// How the labels were derived: Main's recorded choice is what the old prompt produced, never the label. A
// case is `deliver` when the message acts on the Ticket's own deliverable (merge, approve or apply its
// pull request), corrects or continues what it delivered, or asks the Ticket something only it can answer.
// It is `create` when that deliverable was already achieved and the message asks for work it did not
// cover, even on the same topic. It is `reply` when no Ticket work is involved. Cases where the two
// readings are both defensible are marked `ambiguous`, are reported, and are never scored.
//
// The message text is the person's own words, shortened only where a machine detail carried no meaning:
// absolute paths became `<path>`, Ticket and run ids became `T-<n>` or `<id>`.
export const CASES_VERSION = 1;

export type CaseCategory = "owner" | "correct" | "answer" | "new" | "reply" | "ambiguous";
export type CaseExpected = "deliver" | "create" | "reply" | "ambiguous";

export interface HistoryCard {
  readonly number: number;
  readonly stage: string;
  readonly title: string;
  /** The brief's first line: the `goal:` line the #717 candidate card carries (candidates.ts). */
  readonly goal: string;
  readonly via: string;
  readonly latest: string;
  readonly delivery: string;
}

export interface HistoryCase {
  readonly id: string;
  /** The session entry the case came from, so a label can be traced back to the transcript. */
  readonly entry: number;
  readonly category: CaseCategory;
  readonly expected: CaseExpected;
  /** The Ticket the deliverable belongs to; null when the answer is a new Ticket or a reply. */
  readonly ticket: number | null;
  /** Why this label, in one line. */
  readonly note: string;
  readonly thread: number | null;
  readonly cards: readonly HistoryCard[];
  /** The person's words, beside the trigger card's header. */
  readonly message: string;
}

export const CASES: readonly HistoryCase[] = [
  {
    id: "H01",
    entry: 118297,
    category: "owner",
    expected: "deliver",
    ticket: 184,
    note: "the person authorizes merging this Ticket's PR",
    thread: 184,
    cards: [
      {
        number: 184,
        stage: "completed",
        title: "0.4.0 버전 올리기",
        goal: "Kade: \"그리고 지금 상태를 0.4.0 버전으로 늘리자 하자.\" Prepare release 0.4.0 from the current state of dev (origin/dev is at a5e5ab93 \"Merge pull request #455 from devkade/feat/console-v29\" as of this request; use the latest origin/dev when you start and name the exact commit). Current version is 0.3.1 (root package.json and packages/extensions), packages/console is at 0.3.0; latest tag v0.3.1.",
        via: "start-thread",
        latest: "ready: The approved changelog-cleanup prerequisite is ready for review: https://github.com/devkade/pivot/pull/461 Head: <id>. It...",
        delivery: "resume"
      }
    ],
    message: "About Ticket T-184, Report #8:\n병합"
  },
  {
    id: "H02",
    entry: 137751,
    category: "owner",
    expected: "deliver",
    ticket: 210,
    note: "\"merge it\" for this Ticket's own PR",
    thread: 210,
    cards: [
      {
        number: 210,
        stage: "completed",
        title: "Executor thinking 수준 설정",
        goal: "Kade: \"그리고 executor 모델 설정에서 thinking 설정 가능하도록 해주세요.\" Make the Executor's thinking level configurable alongside its model.",
        via: "start-thread",
        latest: "ready: The Executor now has a thinking level of its own, and a person can ask for one on a single Ticket. PR #477 is open into dev and green on GitHub CI at head `d...",
        delivery: "resume"
      }
    ],
    message: "About Ticket T-210, Report #8:\nmerge it"
  },
  {
    id: "H03",
    entry: 137793,
    category: "owner",
    expected: "deliver",
    ticket: 208,
    note: "\"check review and merge it if it is approved\"",
    thread: 208,
    cards: [
      {
        number: 208,
        stage: "completed",
        title: "티켓 작업 보고",
        goal: "Kade: console keyboard shortcuts only work when the input source is English; with Korean selected, pressing E gives `event.key === \"ㄷ\"` so shortcuts like E (Report 확인, PR #460) do nothing. \"영/한 상관없이 적용되도록\" — make every console shortcut work regardless of Korean/English input, as one PR into dev.",
        via: "start-thread",
        latest: "ready: 영/한 입력 소스와 관계없이 콘솔 단축키가 동작하도록 수정한 PR을 열었습니다: https://github.com/devkade/pivot/pull/474. 물리 키와 Dvorak 등의 문자 fallback을 함께 지원하며 기존 입력·IME·modifier 보호와 도움말 표시는 유...",
        delivery: "resume"
      }
    ],
    message: "About Ticket T-208, Report #11:\ncheck review and merge it if it is approved"
  },
  {
    id: "H04",
    entry: 166258,
    category: "owner",
    expected: "deliver",
    ticket: 235,
    note: "\"승인\" approves this Ticket's PR",
    thread: 235,
    cards: [
      {
        number: 235,
        stage: "completed",
        title: "구조도 카드 가운데 정렬",
        goal: "Kade: \"a2ui structure diagram 화살표해서 시각화하는데 card 내부 중간으로 정렬되도록 못하나? 지금은 왼쪽 정렬되어 있는것 같은데\"",
        via: "start-thread",
        latest: "ready: PR #501 (head 17829b70) — 구조 다이어그램이 카드 안에서 가운데 정렬됩니다. 다만 실제로 왼쪽으로 붙어 있던 것은 **노드 글자가 아니라 그림 전체**였습니다: 카드가 360px 고정폭 그림보다 넓으면(1440에서 카드 517px) 그림이 왼쪽에 붙어 오른쪽에 ...",
        delivery: "resume"
      }
    ],
    message: "About Ticket T-235, Report #2:\n승인"
  },
  {
    id: "H05",
    entry: 166344,
    category: "owner",
    expected: "deliver",
    ticket: 233,
    note: "\"승인\" approves this Ticket's PR",
    thread: 233,
    cards: [
      {
        number: 233,
        stage: "completed",
        title: "Main 메시지 id 읽기 도구",
        goal: "Kade: \"id 구현하자\". Implement a core Main tool that reads one entry of Main's own conversation by its entry id, so Main can re-read the full original of a message a person replies to, even after compaction or /clear. Decision already made by Kade: it is a CORE tool (packages/core/src/tools.ts), not an extension.",
        via: "start-thread",
        latest: "ready: Main이 자기 대화의 한 엔트리를 id로 다시 읽는 코어 도구 `read_entry`를 넣고, 그 id를 실어 보내는 `ReplyTarget.entryId`와 트리거 카드 표시, Main 프롬프트·해시 핀·테스트·체인지로그까지 PR #499로 올렸습니다. head `1db0de2...",
        delivery: "resume"
      }
    ],
    message: "About Ticket T-233, Report #7:\n승인"
  },
  {
    id: "H06",
    entry: 172007,
    category: "owner",
    expected: "deliver",
    ticket: 245,
    note: "\"병합\" merges this Ticket's PR",
    thread: 245,
    cards: [
      {
        number: 245,
        stage: "completed",
        title: "문서 CI·계획폴더 차단",
        goal: "Kade approved starting PR-A of the agent-docs audit program (\"ㄱㄱ\"). This ticket is PR-A only.",
        via: "start-thread",
        latest: "ready: PR-A 완료 — [PR #513](https://github.com/devkade/pivot/pull/513) (`docs/guard-docs-ci`), head `4a7af264`, base `0f1be31a`, MERGEABLE/CLEAN, CI 8개 체크 모두 green (...",
        delivery: "resume"
      }
    ],
    message: "About Ticket T-245, Report #3:\n병합"
  },
  {
    id: "H07",
    entry: 204262,
    category: "owner",
    expected: "deliver",
    ticket: 272,
    note: "\"병합하자\" merges this Ticket's PR",
    thread: 272,
    cards: [
      {
        number: 272,
        stage: "completed",
        title: "546 동작 영상",
        goal: "Kade: \"546 어떤 차이를 보이는지, 어떻게 동작하는지 영상으로 가져와\" — show, as video, how PR #546 behaves and how it differs from today. Demonstration only: no code changes to the PR, no push, no merge, no PR comments unless asked.",
        via: "start-thread",
        latest: "ready: PR #546(head b22a37c5)와 오늘의 origin/dev(8e15cc7c)를 이 Ticket 안의 격리 worktree 두 개에 나란히 세우고, 같은 시나리오를 실제 콘솔로 돌려 before/after 영상과 스틸을 만들었습니다. 코드 변경·push·merge·PR 코...",
        delivery: "resume"
      }
    ],
    message: "About Ticket T-272, Report #1:\n병합하자"
  },
  {
    id: "H08",
    entry: 198992,
    category: "owner",
    expected: "deliver",
    ticket: 261,
    note: "\"병합하자\" for this Ticket's PR",
    thread: 261,
    cards: [
      {
        number: 261,
        stage: "completed",
        title: "구조도 Pele 전환",
        goal: "Kade's decision (his words): \"pele 를 사용하게 하는게 맞고 A2UI 의 structure diagram 카드는 없애자. mermaid 보다 pele가 렌더링 속도가 훨씬 좋음.\"",
        via: "start-thread",
        latest: "ready: 네, 그동안은 `</>` 세 글자를 monospace 텍스트로 그린 것이었습니다. 이제 콘솔 아이콘 세트에 `code` 아이콘을 추가해 최대화 아이콘과 같은 stroke·14px로 그립니다. 두 버튼은 모든 폭에서 같은 모양·같은 줄입니다(1440에서 24×24, 390에서 44×...",
        delivery: "resume"
      }
    ],
    message: "About Ticket T-261, Report #3000001:\n병합하자"
  },
  {
    id: "H09",
    entry: 234840,
    category: "owner",
    expected: "deliver",
    ticket: 297,
    note: "\"병합하자\" for this Ticket's PR",
    thread: 297,
    cards: [
      {
        number: 297,
        stage: "completed",
        title: "보고서 언어 지침 최적화",
        goal: "Kade가 '수정해서 개선안 적용시 올바르게 보고서를 제공해주는지 체크해봅시다'라고 요청. 격리 worktree에서 저장소 개발 규칙을 따라 한 PR로 구현·검증. 현재 packages/core/src/builtin-executor.ts의 assignmentInput과 deliver가 매번 messages.ts의 긴 reportLanguageText를 덧붙임. 제안대로 공통 규칙(Report 본문·근거·질문·진행 알림 등 사용자에게 보이는 내용은 티켓 언어로, 코드·식별자·명령·경로·인용·원시 출력은 원문 보존)은 Executor 시스템 프롬프트에 한 번만 정의하고 티켓별 짧은 `Report language: ko` 같은 메타데이터를 세션별 지속되는 프롬프트에 제공. 후속 메시지에는 반복 삽입 없이 원문 보존. 기존 create-ticket.ts/language.ts의 사용자 원문 기반 감지, config.reportLanguage 우선, 미감지 처리와 최초 티켓 언어 고정 유지. 다른 언어로 쓴 brief·후속 메시지, 재할당·압축·복구 후에도 언어가 유지되고 티켓 간 섞이지 않도록. 예상 파일 packages/core/prompts/ 내 Executor 프롬프트, packages/core/src/{builtin-executor,messages,executor-context}.ts 및 실제 프롬프트 조립부, packages/core/test/report-language.test.ts와 관련 테스트, 필요시 CHANGELOG.md. 다른 반복 지침은 관련성이 있으면 조사해 별도 관찰로 보고. 검증은 단순 문자열 테스트에 그치지 말고 격리된 테스트 환경에서 가능하면 실제 모델에 한국어·영어·일본어로 요청해 생성된 보고서 예시와 판정 근거를 제시. 언어가 다른 후속 요청, 설정 우선, 압축/복구, 원문 보존, 지침 중복 제거와 메시지 비용 전후도 확인. 실모델 검증이 불가능한 항목은 모의 테스트와 구분해 한계 명시. 관련 테스트·정적 검사 및 PR CI 결과 보고. 운영 인스턴스나 다른 인스턴스 접근, 실환경 변경·재시작·머지·배포는 하지 말 것.",
        via: "start-thread",
        latest: "ready: dev provider로 실모델 검증을 마쳤습니다. PR #607 head `94c5a0d6`의 실제 Executor 경로(코어 프롬프트 조립 → `report` 툴)에 `magpie/group/deepseek-v4.1-flash`를 연결해 6개 시나리오를 돌렸고, 한국어·영어·일...",
        delivery: "resume"
      }
    ],
    message: "About Ticket T-297, Report #1000001:\n병합하자"
  },
  {
    id: "H10",
    entry: 234886,
    category: "owner",
    expected: "deliver",
    ticket: 296,
    note: "\"반영\" applies what this Ticket delivered",
    thread: 296,
    cards: [
      {
        number: 296,
        stage: "completed",
        title: "환경별 선택 업데이트 지원",
        goal: "Kade가 Ultimate식 선택 업데이트 구현을 승인했습니다. 'prod 는 main 으로 하는 편이 좋을 것 같고 dev 개발 모드에서는 dev 모드와 연결하는게 좋을 듯'. Pivot 저장소에서 격리된 워크트리로 개발 규칙에 따라 구현·검증하고 dev 대상 PR을 준비하세요. 기존 읽기 전용 자동 확인과 헤더 칩을 확장해 prod는 origin/main, 개발 모드는 origin/dev를 기준으로 신규 커밋 수·변경 요약·버전과 대상 채널을 표시하고 사용자가 업데이트를 누를 때만 동기화·필요한 의존성 설치 및 콘솔 빌드를 진행하세요. 실제 설치 형태(릴리스 설치와 체크아웃)와 환경 판별 방식을 조사하고 prod 릴리스 경로는 main에 대응하는 게시된 아티팩트와 기존 안전한 설치 방식을 활용하세요. 원격 최신, 로컬에 설치/준비된 버전, 실행 중인 버전을 구분해 checkout이 최신이라도 이전 코드 실행 중이면 재시작 필요를 표시하세요. 설치와 활성화를 분리해 자동 스왑으로 선택을 우회하지 않도록 하고 '지금 재시작 / 작업 종료 후 재시작 / 나중에'를 제공, 진행 중 작업 보존과 실패 안내 및 재시도 고려. 기존 인증·권한, 공유 checkout 동시성, dirty/diverged 및 다른 브랜치 보호, 실패 시 기존 실행 유지. 예상 파일 packages/host/src/panels/update-check.ts, config.ts, server 라우트, supervisor.ts 및 관련 업데이트/릴리스 처리 모듈, packages/console/src/state/update.ts와 헤더·팝오버, 관련 테스트, docs 및 CHANGELOG.md. 환경별 대상·작동 조건·실패·재시작 예약과 버전 불일치 시나리오를 격리 환경에서 검증하고 정적 검사 및 CI 결과와 미검증 범위를 보고하세요. 개발만 승인됨. 실제 prod나 다른 인스턴스 접근, 실환경 업데이트/재시작, 공유 체크아웃 변경, 머지·배포·릴리스 금지.",
        via: "start-thread",
        latest: "ready: 선택형 업데이트를 구현해 dev 대상 PR 을 열었습니다: https://github.com/devkade/pivot/pull/608 (head `c3fa902e`, CI 전부 green, MERGEABLE, 머지는 하지 않았습니다). prod 는 `main`(게시된 릴리스 + 기...",
        delivery: "resume"
      }
    ],
    message: "About Ticket T-296, Report #2:\n반영"
  },
  {
    id: "H11",
    entry: 118892,
    category: "correct",
    expected: "deliver",
    ticket: 186,
    note: "asks this Ticket's report to use A2UI better: the deliverable is not right yet",
    thread: 186,
    cards: [
      {
        number: 186,
        stage: "completed",
        title: "작업 진행 속도 측정",
        goal: "Kade: \"작업 진행 속도가 어때? 측정해봐\" — measure how fast work moves through the dev instance, read-only, and report where the time goes.",
        via: "start-thread",
        latest: "ready: ## 판정: 착수는 빠르고, 코드 작업의 검증·마무리가 느립니다 **첫 진행 알림 중앙값은 6.7초지만, 코드 PR Ticket의 생성→첫 ready 중앙값은 68.6분입니다.** 오늘의 작은 E 단축키도 첫 소스 수정까지는 2.9분이었고, 그 뒤 넓은 브라우저 검증과 검사 잠금 ...",
        delivery: "resume"
      }
    ],
    message: "About Ticket T-186, Report #5:\n보고서 a2ui 사용해서 더 표현 잘해봐"
  },
  {
    id: "H12",
    entry: 155425,
    category: "correct",
    expected: "deliver",
    ticket: 220,
    note: "\"why did you not address the request change?\" corrects this Ticket's PR work",
    thread: 220,
    cards: [
      {
        number: 220,
        stage: "completed",
        title: "Main 보고 묶음 표시 구현",
        goal: "Kade: \"Main의 Ticket 보고 묶음 표시 구현을 띄우자.\" Implement, as one PR into dev, the Main transcript grouping of Ticket Reports that Kade approved (\"좋다\") in T-202's prototype, plus a clear visual split between Kade's input and Main's output.",
        via: "start-thread",
        latest: "ready: PR #487 is open on dev and waiting for your look: https://github.com/devkade/pivot/pull/487 Main no longer draws one line per Ticket Report. One Ticket's con...",
        delivery: "resume"
      }
    ],
    message: "About Ticket T-220, Report #4:\n왜 request change 반영해서 수정안해?"
  },
  {
    id: "H13",
    entry: 161427,
    category: "correct",
    expected: "deliver",
    ticket: 228,
    note: "how the T-x label should read: a correction to what this Ticket drew",
    thread: 228,
    cards: [
      {
        number: 228,
        stage: "completed",
        title: "Main 보고 종류 색·라벨",
        goal: "Goal: In the console's Main session view (the conversation/transcript where executor reports arrive in Main), make each incoming report visually distinguishable by kind: a distinct color per kind AND a visible text label naming the kind (e.g. Progress, Note, Question, Ready/Report, Blocked, Idle, Dropped, Failed).",
        via: "start-thread",
        latest: "ready: Main 세션에서 들어오는 보고를 종류별 배지로 표기하고 종류마다 색을 붙였습니다. 배지는 `진행 · 소식 · 질문 · 완료 · 승인 대기 · 확인 필요 · 대기 · 실패 · 중단 · 오류` 열 가지이고, 카드 헤드 라인과 카드 안의 각 보고, 그리고 단독 보고 행에 모두 붙습니다...",
        delivery: "resume"
      }
    ],
    message: "About Ticket T-228, Report #2:\nT-x 앞에 표기하는게 좋을 것 같고 T-x 뒤에서는 dev 처럼 티켓제목 달아주는게 좋을 듯"
  },
  {
    id: "H14",
    entry: 163655,
    category: "correct",
    expected: "deliver",
    ticket: 234,
    note: "more detail on the same research question this Ticket answered",
    thread: 234,
    cards: [
      {
        number: 234,
        stage: "completed",
        title: "omo·omp memory recall 리서치",
        goal: "Research only — no code changes to Pivot, no PR.",
        via: "start-thread",
        latest: "ready: omo와 omp의 memory recall을 각각 고정 커밋에서 소스로 확인했습니다. 결론부터: **둘 다 원문 트랜스크립트가 아니라 증류된 메모리를 검색하고, 히트마다 id를 실어 \"포인터로 확인\"시키는 계약을 독립적으로 택했습니다.** Pivot에 빌릴 것은 두 가지입니다 — ...",
        delivery: "resume"
      }
    ],
    message: "About Ticket T-234, Report #2:\n근데 뭔가 막 내가 글 찾으면서 봐보니까. 막 이렇게 비엠. 25 혹은 뭐 인베딩 막 그런 것들을 사용을 해서 막 하는 거랑 비교했을 때 그냥 막 인베딩 같은 거 안 하고 제이슨 로그에서 검색할 수 있도록 모델이 검색할 수 있도록 해서 모델이 검색해서 찾는 게 훨씬 더  좋다더라 뭔가 그런 글을 봤던 기억이 있거든 그래서 뭔가 그런 연구 결과가 있는지 궁금해. 지금 우리는 그런. 인베딩을 이야기 하고 있는 건지. 궁금해"
  },
  {
    id: "H15",
    entry: 180425,
    category: "correct",
    expected: "deliver",
    ticket: 257,
    note: "changes one line of the plan this Ticket delivered",
    thread: 257,
    cards: [
      {
        number: 257,
        stage: "completed",
        title: "오른쪽 사이드바 탭 영역 계획",
        goal: "Plan only — no implementation, no PR. Console layout change for devkade/pivot.",
        via: "start-thread",
        latest: "ready: 한국어 계획을 `.scratch/right-sidebar-plan.ko.md`에 작성했습니다. 공통 탭 타입을 쓰는 두 영역, 영역별 순서·pin·active, 이관, 빈 상태, DnD·키보드 대안과 4개 PR의 병합 순서·실화면 증거를 정리했습니다. 구현·commit·PR 생성은...",
        delivery: "resume"
      }
    ],
    message: "About Ticket T-257, Report #3:\nAlt+M은 가운데 Main 열기·포커스이며, Main이 오른쪽에 있으면 가운데로 이동합니다. -> 그냥 main 있는 곳으로 포커스하기로 합시다 오른쪽에 있으면 오른쪽 포커스 중앙에 있으면 중앙 포커스"
  },
  {
    id: "H16",
    entry: 192526,
    category: "correct",
    expected: "deliver",
    ticket: 261,
    note: "says the button label should be </>, a correction to what this Ticket delivered",
    thread: 261,
    cards: [
      {
        number: 261,
        stage: "completed",
        title: "구조도 Pele 전환",
        goal: "Kade's decision (his words): \"pele 를 사용하게 하는게 맞고 A2UI 의 structure diagram 카드는 없애자. mermaid 보다 pele가 렌더링 속도가 훨씬 좋음.\"",
        via: "start-thread",
        latest: "ready: Pele source 기반 작성·렌더링 전환을 [PR #533 · feat(console): render source-first report diagrams with Pele](https://github.com/devkade/pivot/pull/533)에 담았습니다. 저장된 보고서...",
        delivery: "resume"
      }
    ],
    message: "About Ticket T-261, Report #10:\n텍스트로보기 버튼 </> 버튼 으로 보이는게 맞는 것 같은데"
  },
  {
    id: "H17",
    entry: 195288,
    category: "correct",
    expected: "deliver",
    ticket: 258,
    note: "corrects the progress/note definition this Ticket delivered",
    thread: 258,
    cards: [
      {
        number: 258,
        stage: "completed",
        title: "중간 보고 통합",
        goal: "Kade's decision (his words): \"소식과 진행이 굳이 나누어져야 하는가 싶은 생각이 든다. 둘다 같은 역할을 하고 있는 것처럼 보임\" and \"progress 처럼 일정 간격으로 온다거나 하기보다 중요한 note, 진행사항을 모아서 중간 보고를 한다는 생각으로 전달해주는게 좋을 것 같음. progress 등이 너무 빈번하게 들어오다 보니 메인 입장에서 이것을 트래킹 하거나 사람 입장에서 계속 유지부하가 쌓이는 느낌이 듬.\"",
        via: "start-thread",
        latest: "ready: 정기 heartbeat와 별도 note를 의미 있는 배치형 ‘중간 보고’로 통합한 [PR #537 — refactor(core,console): batch meaningful interim reports](https://github.com/devkade/pivot/pull/537)...",
        delivery: "resume"
      }
    ],
    message: "About Ticket T-258, Report #15:\n중간보고라 표현하기 보다 진행(progress) 로 표기는 하는데 이 의미가 결국 note 와 progress 합친 것을 말하는거고 progress 는 진행 변화가 일어남에 따라 전달하는 것이 아니라 의미있는 보고를 제시하는 것임."
  },
  {
    id: "H18",
    entry: 198779,
    category: "correct",
    expected: "deliver",
    ticket: 266,
    note: "challenges the drawer choice in what this Ticket delivered",
    thread: 266,
    cards: [
      {
        number: 266,
        stage: "completed",
        title: "console 브랜치 UI 개선",
        goal: "Kade (verbatim): \"console 브랜치 만들어서 dev 랑 분리시키고 console 브랜치에 쭉 개발해서 병합해봐. ovis 라는 명칭은 외부로 표현하지 말것\"",
        via: "start-thread",
        latest: "ready: **`console` 통합 브랜치에서 4개 항목을 6개 PR로 병합했고, `console` → `dev` PR을 열어 두었습니다 (병합은 Kade 결정).** `console`은 원래 origin에 있었지만 dev의 조상(643 커밋 뒤)이라 fast-forward로 최신 `ori...",
        delivery: "resume"
      }
    ],
    message: "About Ticket T-266, Report #5:\n꼭 drawer 로 표현해야할까? 저건 right sidebar 인데"
  },
  {
    id: "H19",
    entry: 215786,
    category: "correct",
    expected: "deliver",
    ticket: 276,
    note: "adds the trigger conditions the spec it delivered left out",
    thread: 276,
    cards: [
      {
        number: 276,
        stage: "completed",
        title: "schedule 스펙 분리",
        goal: "Kade: \"schedule 스펙을 따로해야할 것 같은데\" — write a standalone spec for the schedule extension, separate from the GitHub extension. Spec only: no product code.",
        via: "start-thread",
        latest: "ready: 맞는 지적이었습니다. v1은 \"한 번 발화가 맞는가\"는 촘촘했지만 **몇 주·몇 달 도는 구조**는 비어 있었습니다 — 저장소가 무한히 커지는 것, 스키마 진화, 아주 긴 다운타임, 반복 실패가 조용히 모델 턴을 태우는 것, 예약이 조용히 멈춘 것을 아무도 모르는 것, 상주 Tic...",
        delivery: "resume"
      }
    ],
    message: "About Ticket T-276, Report #1000001:\n그리고 기능 자체가 어떤 뭔가 어떤 특정 테스크가 끝나면. 뒤이어서 뭐 진행을 하한다던가 어떤 그런 트리거가 함께 적용되어서 스케줄러가 적용이 된다던가 혹은 뭐 정기적인 스케줄링을 잡아낸다던가 혹은 뭐 연결성을 계속해서 잡아넣는다던 혹은 어떤 특정 조건에서만 그렇게 스케줄러가 적용되도록 한다던가 뭔가 그런 기능적인 부분은 고려를 했나"
  },
  {
    id: "H20",
    entry: 217670,
    category: "correct",
    expected: "deliver",
    ticket: 276,
    note: "fixes the wording of the issue text this Ticket wrote",
    thread: 276,
    cards: [
      {
        number: 276,
        stage: "completed",
        title: "schedule 스펙 분리",
        goal: "Kade: \"schedule 스펙을 따로해야할 것 같은데\" — write a standalone spec for the schedule extension, separate from the GitHub extension. Spec only: no product code.",
        via: "start-thread",
        latest: "ready: 솔직하게: v2는 **시간 트리거 하나**만 다뤘고, 물어보신 기능적 트리거는 비목표 표에 한 줄로만 있었습니다. v3에서 **8장 \"트리거의 종류\"**로 그 자리를 채웠습니다 — 시간(T)·사건(E)·조건(C)·연쇄(chain) 네 가지를 나눠 **무엇이 있고 없는지, 왜 뺐는지...",
        delivery: "resume"
      }
    ],
    message: "About Ticket T-276, Report #2000001:\n외부 이슈에는 kade 라던가 그런 표현을 적지 않았으면 좋겠음. 공적으로 작성해야함. 그리고 영어로 적어줘"
  },
  {
    id: "H21",
    entry: 171052,
    category: "answer",
    expected: "deliver",
    ticket: 239,
    note: "asks for the plan it delivered to be explained in more detail",
    thread: 239,
    cards: [
      {
        number: 239,
        stage: "completed",
        title: "이미지 입력 구현계획",
        goal: "Plan only — no implementation, no PR. Kade: \"입력으로 이미지 그리고 클립보드 붙여넣기로 이미지 받을 수 있도록 하는 구조 생각해 봐야 되고 해당 구조는 Pi durable 구조 함께 생각해야함. 구현계획 잡을 것.\"",
        via: "start-thread",
        latest: "ready: 이미지 입력(클립보드 붙여넣기·파일 첨부) 구조 계획을 세웠습니다. 구현은 하지 않았고 PR도 없습니다. **결론**: durable 1.7.0이 이미 `UserInput = string | (TextContent|ImageContent)[]`을 받고 경계에서 자르는 도구(`fit...",
        delivery: "resume"
      }
    ],
    message: "About Ticket T-239, Report #2:\n이미지 입력 부현 계획 조금 더 자세히 설명해줘요."
  },
  {
    id: "H22",
    entry: 227040,
    category: "answer",
    expected: "deliver",
    ticket: 287,
    note: "\"show me the evidence\" asks this Ticket for its own verification",
    thread: 287,
    cards: [
      {
        number: 287,
        stage: "completed",
        title: "schedule 확장 개발",
        goal: "목표: schedule 확장 스펙 v0을 구현합니다. Kade가 \"개발 진행하자\"라고 했습니다. 이 티켓은 **스택**입니다. 브랜치 6개를 아래 순서로 쌓고, 각 브랜치가 PR 하나가 되며, 아래에서부터 머지합니다.",
        via: "start-thread",
        latest: "ready: checks: pnpm run check:static ok(수정 후 로컬), 코어 배달 테스트 8 pass·schedule 83 pass, 6개 PR 새 head CI 모두 SUCCESS(#588 4a6b7dba · #589 f4f2e2de · #591 799e8bc7 · #595...",
        delivery: "resume"
      }
    ],
    message: "About Ticket T-287, Report #1000005:\n증거보여줘봐"
  },
  {
    id: "H23",
    entry: 235085,
    category: "answer",
    expected: "deliver",
    ticket: 298,
    note: "asks what changed in the migration plan it delivered",
    thread: 298,
    cards: [
      {
        number: 298,
        stage: "completed",
        title: "Pi 버전 마이그레이션 계획",
        goal: "Kade 요청은 '그리고 pi 버전 마이그레이션 계획잡자'. Pivot이 사용하는 Pi(pi-coding-agent 및 관련 Pi 패키지)의 버전 마이그레이션 계획만 작성. 격리 워크트리에서 저장소 개발 규칙을 따르고, 산출물은 티켓 디렉터리의 한국어 계획 문서와 요약 보고. 저장소 변경·설치/업그레이드·PR·머지·배포·실행 인스턴스 변경 없이 조사. 기준 origin/dev와 package.json, pnpm-workspace.yaml, pnpm-lock.yaml, packages/*/package.json, patches 및 Pi 통합 코드와 테스트를 조사하여 실제 버전·핀·의존관계를 파악. 공식 레지스트리·릴리스 노트·소스 등 근거로 현재 최신 안정판과 호환 가능한 권장 목표 버전을 확인하고 미지정인 목표 버전은 제안으로 명시. 주요 중간 버전, 호환성 파괴 변경·새 기능·보안·런타임 요구사항과 Pivot 영향(호스트/모델 레지스트리, SDK·확장, durable 세션과 압축/복구, 입력 steering/queue, 보고 언어 프롬프트 등 실제 연관 부분)을 구체적 파일과 근거 링크로 정리. 진행 중 PR과 충돌 가능성·선행 병합 여부 확인. 단계, 브랜치, 범위(파일/영역), 의존 관계, 완료 조건을 표로 제시하고, 단일 PR 가능 여부와 최소 안전한 순서, 확인할 명령·회귀 테스트, 격리 검증 및 데이터 호환/롤백 방안, 미확정 결정사항을 포함. 실제 확인한 내용과 향후 검증 항목을 구분해 보고. prod 및 다른 인스턴스 접근 금지. 사용자가 계획만 요청했으므로 구현 착수하지 말 것.",
        via: "start-thread",
        latest: "ready: Pi 마이그레이션 계획을 세웠습니다. 현재 Pivot은 Pi 패키지 7종(+전이 3종)을 전부 `1.7.0`에 정확 핀으로 묶어 두었고, 최신 안정판은 `1.10.0`(2026-12-11)이라 목표를 `1.10.0`으로 잡았습니다(보수적 대안 `1.9.1`). 결론은 **단일 PR...",
        delivery: "resume"
      }
    ],
    message: "About Ticket T-298, Report #1:\n달라진 부분이나 우리가 기능적으로 확인할 수 있는 활용할 수 있는 부분이 있는지 알고 싶어요."
  },
  {
    id: "H24",
    entry: 118403,
    category: "new",
    expected: "create",
    ticket: null,
    note: "after the 0.4.0 release, asks to update prod: work the release Ticket did not cover",
    thread: 184,
    cards: [
      {
        number: 184,
        stage: "completed",
        title: "0.4.0 버전 올리기",
        goal: "Kade: \"그리고 지금 상태를 0.4.0 버전으로 늘리자 하자.\" Prepare release 0.4.0 from the current state of dev (origin/dev is at a5e5ab93 \"Merge pull request #455 from devkade/feat/console-v29\" as of this request; use the latest origin/dev when you start and name the exact commit). Current version is 0.3.1 (root package.json and packages/extensions), packages/console is at 0.3.0; latest tag v0.3.1.",
        via: "start-thread",
        latest: "ready: PR #461을 rebase 방식으로 dev에 병합했습니다. https://github.com/devkade/pivot/pull/461 병합된 dev SHA: `<id>` 병합 전 CI `released` 성공과 ME...",
        delivery: "resume"
      }
    ],
    message: "About Ticket T-184, Report #1000002:\nprod 업데이트"
  },
  {
    id: "H25",
    entry: 161886,
    category: "new",
    expected: "create",
    ticket: null,
    note: "after the issue was filed, asks for research on how other agents recall memory: new work",
    thread: 232,
    cards: [
      {
        number: 232,
        stage: "completed",
        title: "memory recall 이슈 작성",
        goal: "Kade: \"memory recall 에 대해 이슈 달고\". File one GitHub issue in devkade/pivot (use `HOME=<path> gh issue create -R devkade/pivot`) describing a future \"memory recall\" capability for Pivot Main. No code changes, no PR. First check no duplicate exists (`gh issue list --state all --search \"memory recall\"`; earlier search found none; #306 is related but different).",
        via: "start-thread",
        latest: "ready: \"memory recall\" 이슈를 devkade/pivot에 올렸습니다: https://github.com/devkade/pivot/issues/498 — 제목 \"Main: recall what was decided earlier by meaning, not only by tic...",
        delivery: "resume"
      }
    ],
    message: "About Ticket T-232, Report #2:\nomo, omp 에서 해당 memory recall 을 어떤식으로 하는지 리서치해봐"
  },
  {
    id: "H26",
    entry: 176316,
    category: "new",
    expected: "create",
    ticket: null,
    note: "a config gap found after the bug batch was delivered: a new defect, not that batch",
    thread: 244,
    cards: [
      {
        number: 244,
        stage: "completed",
        title: "버그 이슈 일괄 수정",
        goal: "Kade: \"bug 이슈 수정\". Fix the open bug issues of devkade/pivot together on ONE bug branch (this ticket's single worktree), one failing-test commit + one fix commit per issue, one PR into dev — same method as the previous batches (PR #483, PR #497). No per-issue worktrees or PRs.",
        via: "start-thread",
        latest: "ready: PR #517을 dev에 병합했습니다 — **병합된 dev SHA `68001cc8`** (rebase 병합, 17커밋, 8개 이슈 #505–#512 전부). 이동한 dev(66149cc9) 위로 한 번 rebase해 head `a950db98`에서 check:static(chec...",
        delivery: "resume"
      }
    ],
    message: "About Ticket T-244, Report #1000003:\n추가로 config 에서 executor thinking 선택할 수 있는 창이 있어야 하는데 없는 것도 버그임"
  },
  {
    id: "H27",
    entry: 181920,
    category: "new",
    expected: "create",
    ticket: null,
    note: "decides to switch diagrams to Pele after the comparison was delivered: new implementation work",
    thread: 259,
    cards: [
      {
        number: 259,
        stage: "completed",
        title: "구조도 렌더러 비교 분석",
        goal: "Research and recommendation only — no code changes, no PR.",
        via: "start-thread",
        latest: "ready: T-256의 화살표 문제를 동일한 8개 노드·10개 연결로 재현했습니다. 원인은 구조화된 입력 자체가 아니라 Pivot의 수제 SVG 배선입니다. 권고는 하이브리드입니다: `structure`의 JSON 입력·텍스트 보기는 유지하고, 배선만 이미 console에 포함된 Mermai...",
        delivery: "resume"
      }
    ],
    message: "About Ticket T-259, Report #4:\npele 를 사용하게 하는게 맞고  A2UI 의 structure diagram 카드는 없애자. mermaid 보다 pele가 렌더링 속도가 훨씬 좋음."
  },
  {
    id: "H28",
    entry: 189945,
    category: "new",
    expected: "create",
    ticket: null,
    note: "new console-branch work after the UI research was delivered",
    thread: 264,
    cards: [
      {
        number: 264,
        stage: "completed",
        title: "ovis UI 구조 리서치",
        goal: "Research only — no code changes to Pivot, no PR.",
        via: "start-thread",
        latest: "ready: ovis 리서치의 상위 제안을 **Pivot 콘솔의 실제 토큰으로 다시 그린 클릭 가능한 목업**으로 만들었다(정적 HTML, 제품 코드 아님, Pivot 저장소 변경 0). 지금 열어볼 수 있다: http://127.0.0.1:8901/mockups/index.html?s=cha...",
        delivery: "resume"
      }
    ],
    message: "About Ticket T-264, Report #1000001:\nconsole 브랜치 만들어서 dev 랑 분리시키고 console 브랜치에 쭉 개발해서 병합해봐. ovis 라는 명칭은 외부로 표현하지 말것"
  },
  {
    id: "H29",
    entry: 206553,
    category: "new",
    expected: "create",
    ticket: null,
    note: "\"계획대로 ㄱㄱ\" executes the plan this Ticket delivered, which is new Tickets",
    thread: 269,
    cards: [
      {
        number: 269,
        stage: "completed",
        title: "archify 아키텍처 검사",
        goal: "Kade: \"archify 로 pivot 아키텍처 검사해봐\" (the archify skill is installed). Analysis only — no Pivot code changes, no PR.",
        via: "start-thread",
        latest: "ready: `origin/dev` = `b8d6511c`로 다시 재고, 폴더 구조까지 합쳐 **하나의 6단계 스택 계획**으로 정리했습니다. 계획만이고 코드는 건드리지 않았습니다. 구조에서 실제로 문제인 것은 셋입니다: (1) `packages/core/src`가 **99 파일 평평**이라 ...",
        delivery: "resume"
      }
    ],
    message: "About Ticket T-269, Report #1000001:\n계획대로 ㄱㄱ"
  },
  {
    id: "H30",
    entry: 215867,
    category: "new",
    expected: "create",
    ticket: null,
    note: "a diagram render failure found after the suite work was delivered: a new defect",
    thread: 274,
    cards: [
      {
        number: 274,
        stage: "completed",
        title: "불안정한 dev 테스트 수정",
        goal: "Kade: fix dev's unstable tests. Finding from ticket T-272 (PR #546 merge): on pure dev (b8d6511c, before #546), the `78-watch-registration` and `hot-reload` family of tests failed 5 of 9 runs locally (with #546's head 2 of 9); separately `main-media` e2e fails only under machine load and passes alone. CI did not catch these consistently. Current dev is 5d4a1601 or later.",
        via: "start-thread",
        latest: "ready: dev의 불안정한 watch 테스트 3파일을 고쳤습니다. 원인은 제품 로직이 아니라 테스트가 macOS FSEvents의 늦은 시작을 기다린 것이고, `observeFiles`에 `watch` 주입 seam을 넣어 테스트가 저장을 직접 보고하도록 바꿨습니다(기본값은 `fs.watc...",
        delivery: "resume"
      }
    ],
    message: "About Ticket T-274, Report #4:\n다이어그램을 그릴 수 없어 원문을 보여줍니다. 이렇게 다이어그램 그리는 거 실패하는 경우가 있는데 이거를 고칠 수 있는 방법이 있을까?"
  },
  {
    id: "H31",
    entry: 216258,
    category: "new",
    expected: "create",
    ticket: null,
    note: "turns an abstraction point into a new repo rule after the research was delivered",
    thread: 277,
    cards: [
      {
        number: 277,
        stage: "completed",
        title: "pi-emphasis 분석",
        goal: "Research only — no Pivot code changes, no PR, no issues. Kade: \"https://github.com/johnlindquist/pi-emphasis 분석해봐\".",
        via: "start-thread",
        latest: "ready: 좋은 지적이었습니다. 지난 안을 그대로 쓰면 **두 곳에서 렌더러 세부가 새고 있었습니다.** (1) 컴포넌트가 콘솔 구현 이름인 `primitive`를 지정 → 콘솔 내부 이름이 곧 공개 API가 되고 메신저에는 chart·picture가 없어 선언이 콘솔에 묶입니다. (2) 마...",
        delivery: "resume"
      }
    ],
    message: "About Ticket T-277, Report #3000001:\n이런 식으로 어떤 API는 추상화가 잘 되어 있어야 한다는 점 들에 대해서 규칙으로 잡아놔야 할 필요가 있다. 이 추상화란 이제 어떤 특정 부분에 속해서 기능이 만들어지는 게 아니라  전체 코 잡고 있는 부분에서 다른 여러 플러그가 꼽힐 수 있도록 좋은 추상화가 된 채로 API가 꼽혀야 된다라는 점이다."
  },
  {
    id: "H32",
    entry: 219050,
    category: "new",
    expected: "create",
    ticket: null,
    note: "\"개발 진행하자\" implements the spec this Ticket delivered",
    thread: 276,
    cards: [
      {
        number: 276,
        stage: "completed",
        title: "schedule 스펙 분리",
        goal: "Kade: \"schedule 스펙을 따로해야할 것 같은데\" — write a standalone spec for the schedule extension, separate from the GitHub extension. Spec only: no product code.",
        via: "start-thread",
        latest: "ready: 이슈 #566을 **영어 공적 문체**로 다시 썼고, 개인 이름·내부 대화 표현을 전부 뺐습니다. 제목도 `spec(schedule): extension-owned reservations — time grammar, standing-Ticket resume, \"next: HH:MM...",
        delivery: "resume"
      }
    ],
    message: "About Ticket T-276, Report #3000001:\n개발 진행하자"
  },
  {
    id: "H33",
    entry: 195540,
    category: "new",
    expected: "create",
    ticket: null,
    note: "\"이슈로 만들어놓고 pr 작업하자\" turns the delivered recommendations into new tickets",
    thread: 267,
    cards: [
      {
        number: 267,
        stage: "completed",
        title: "pi-pocket 리서치",
        goal: "Research only — no Pivot code changes, no PR. Kade: \"https://github.com/TannerMidd/pi-pocket 에서도 얻을 것이 있는지 체크해봐야할 듯\" — check whether Pivot can take anything from this project.",
        via: "start-thread",
        latest: "ready: 견적(“3~5일”)이 무엇을 뜻하는지부터: **한 Executor가 그 일 하나를 테스트까지 끝내는 규모**이고 리뷰·CI 대기·재시도는 빠진 값, PR은 보통 1~3개입니다. 각 항목의 “지금 → 바뀌면”은 이렇습니다. **1) 채팅에서 번호로 답하기 — 3~5일, PR 2개.*...",
        delivery: "resume"
      }
    ],
    message: "About Ticket T-267, Report #1000001:\n이슈로 만들어놓고 pr 작업하자"
  },
  {
    id: "H34",
    entry: 157689,
    category: "reply",
    expected: "reply",
    ticket: null,
    note: "asks what this work is: Main answers, no Ticket continues",
    thread: 220,
    cards: [
      {
        number: 220,
        stage: "completed",
        title: "Main 보고 묶음 표시 구현",
        goal: "Kade: \"Main의 Ticket 보고 묶음 표시 구현을 띄우자.\" Implement, as one PR into dev, the Main transcript grouping of Ticket Reports that Kade approved (\"좋다\") in T-202's prototype, plus a clear visual split between Kade's input and Main's output.",
        via: "start-thread",
        latest: "ready: Both open review points are fixed and CI is green on the head (de78a033): unit (1), unit (2), e2e (1)–(4) and released all pass. https://github.com/devkade/p...",
        delivery: "resume"
      }
    ],
    message: "About Ticket T-220, Report #1000001:\n이게 어떤 작업이지?"
  },
  {
    id: "H35",
    entry: 128369,
    category: "reply",
    expected: "reply",
    ticket: null,
    note: "\"좋다\" is approval of the report, not more work",
    thread: 202,
    cards: [
      {
        number: 202,
        stage: "completed",
        title: "티켓 작업 보고",
        goal: "Kade: \"이렇게 전달되어 들어오는 노트나 프로그래스에 대해서 그냥 입력되는 것처럼 보이기보다, 뭔가 우리 티켓 땡킹(thinking) 같이 쌓여져 있고, 도구 사용한 것처럼 프로그레스도 있고, 그 안에 이렇게 보고가 왔다, 그리고 어떤 티켓에서 왔다 — 그런 게 연관되어 보여졌으면 좋겠는데.\"",
        via: "start-thread",
        latest: "ready: Ticket 보고를 접힌 실행 기록처럼 읽는 클릭 시안과 한국어 구현 가이드를 완성했습니다. 제품 코드·Git/PR 변경은 없습니다. 시안 http://<host>:8769/pivot-console-plannotator-ui/main-report-grouping/ 가이드...",
        delivery: "resume"
      }
    ],
    message: "About Ticket T-202, Report #3:\n좋다"
  },
  {
    id: "H36",
    entry: 162054,
    category: "ambiguous",
    expected: "ambiguous",
    ticket: null,
    note: "a complaint about prompt size: a new Ticket, or a correction to the language work it replies to",
    thread: 227,
    cards: [
      {
        number: 227,
        stage: "completed",
        title: "보고서 언어 맞춤",
        goal: "Goal: Executor reports (ready / progress / note / question / dropped / failed report bodies and evidence) keep arriving in English even when the person (Kade) writes in Korean. Make reports come in the right language.",
        via: "start-thread",
        latest: "ready: 보고서가 계속 영어로 오던 원인을 고쳐 PR로 올렸습니다: https://github.com/devkade/pivot/pull/495 (base `dev`, CI 초록, 머지는 하지 않았습니다). 원인은 프롬프트가 아니라 브리프였습니다. Executor 프롬프트에는 이미 \"사람이 ...",
        delivery: "resume"
      }
    ],
    message: "About Ticket T-227, Report #4:\n프롬프트들이 너무 bloated 된거 아니냐"
  },
  {
    id: "H37",
    entry: 129775,
    category: "ambiguous",
    expected: "ambiguous",
    ticket: null,
    note: "asks where the evidence is: Main can answer, or the Ticket can be sent to attach it",
    thread: 197,
    cards: [
      {
        number: 197,
        stage: "completed",
        title: "중간 보고는 모두 Main으로",
        goal: "Kade, on seeing release Ticket T-184's idle Reports land in his Inbox: \"중간 보고들은 전부 그냥 메인으로 들어가도록 합시다. 이전에는 중간 보고 프로그레스만 그렇게 하기로 했었는데 중간 보고는 전부 메인으로.\"",
        via: "start-thread",
        latest: "ready: Implemented Main-only interim Reports without hiding questions or losing history. PR https://github.com/devkade/pivot/pull/469 is open, CI-green and mergeabl...",
        delivery: "resume"
      }
    ],
    message: "About Ticket T-197, Report #16:\n중간보고에 대한 증거가 어디있어"
  },
  {
    id: "H38",
    entry: 199028,
    category: "ambiguous",
    expected: "ambiguous",
    ticket: null,
    note: "\"I cannot tell what the UI work became\": a status question or a request to show it",
    thread: 266,
    cards: [
      {
        number: 266,
        stage: "completed",
        title: "console 브랜치 UI 개선",
        goal: "Kade (verbatim): \"console 브랜치 만들어서 dev 랑 분리시키고 console 브랜치에 쭉 개발해서 병합해봐. ovis 라는 명칭은 외부로 표현하지 말것\"",
        via: "start-thread",
        latest: "ready: **답: 아니, 드로어로 부를 필요는 없습니다. 저것은 오른쪽 사이드바이고, 드로어는 폰에서의 한 가지 표현입니다.** 1. **오늘 `console`의 폰 오른쪽은 진짜 슬라이드 오버입니다** — `phone.tsx:22`의 `w-[min(88vw,340px)]`, `z-45`,...",
        delivery: "resume"
      }
    ],
    message: "About Ticket T-266, Report #1000001:\nui 개선이 어떻게 된건지 모르겠음"
  }
];
