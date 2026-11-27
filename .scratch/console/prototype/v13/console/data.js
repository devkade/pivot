// Fake data and the agreed scenario for prototype v13 (v12's day plus four new threads: a file asked about from
// the Files view, a bench chain on one GPU, a schedule for tomorrow, a step only the person can do). Times are
// minutes since 00:00 today (negative = an earlier day). Everything here is invented; nothing talks to a running Pivot.
//
// A report is one turn of a session conversation, always in the show-me order:
//   how (어떻게 했나) → changed (바뀐 것) → diagram (구조 그림) → [verified (확인한 명령)] → next (다음 선택)
//   → divergence (last line). An option carries a preview only when its result is visible.
// Pictures: files / calltree / code / diff (text, +/-/~ marks), seq (sequence diagram), layers (structure),
// shot (screenshot of a visible result).
//
// A full agent turn is a `run` entry, not a one-line ack: window.PV12Runs (runs.js) holds them and the log
// references them by id, so the same turn renders in either session style (A Pi, B Pivot).
// A report's `open` lists the files it produced; the app draws them as chips that open the md / html pane.
(function () {
  const H = (h, m = 0) => h * 60 + m;
  const Y = (h, m = 0, d = 1) => H(h, m) - d * 1440;
  const OUT = "<- outside the brief";
  // A run entry is shared, immutable data; the log clones what it pushes.
  const R = (id) => window.PV12Runs[id];

  const workspaces = [
    { id: "pivot", name: "pivot", host: "node", repo: "~/src/pivot", base: "main" },
    { id: "khu-xai", name: "khu-xai", host: "central", repo: "~/src/khu-xai", base: "main" },
    { id: "sim-lab", name: "sim-lab", host: "node", repo: "~/src/sim-lab", base: "main" },
  ];

  // ---------------------------------------------------------------- earlier sessions (all ended, all read)
  const past = [
    {
      id: "T-198", ws: "pivot", title: "retry 로그 형식 리뷰", status: "ended", branch: null, worktree: null,
      log: [
        { k: "main", at: Y(10, 2, 2), text: "Main 이 시작함 · 사람이 Main 에게: “retry 로그를 읽기 쉽게 하는 방법 리뷰해 줘” → brief: 제안만, 코드는 바꾸지 않음." },
        { k: "exec", at: Y(10, 20, 2), text: "packages/host/src/upload/ 의 로그 줄 14개를 모음" },
        { k: "exec", at: Y(10, 41, 2), text: "제안: 재시도마다 한 줄 `attempt=2 delay=400ms status=503 part=3`, 포기할 때 part 번호를 이름으로" },
        { k: "sys", at: Y(10, 44, 2), text: "끝남 · 제안만 남김 (코드 변경 없음)" },
      ],
    },
    {
      id: "T-195", ws: "pivot", title: "multipart part 크기 8 MB 로", status: "ended", branch: "t/T-195-part-size", worktree: ".worktrees/T-195",
      log: [
        { k: "main", at: Y(15, 2), text: "Main 이 시작함 · 사람이 Main 에게: “업로드 part 크기 5 MB 는 너무 작다, 8 MB 로” → brief: multipart 업로드 part 크기 바꾸기." },
        { k: "exec", at: Y(15, 30), text: "multipart.ts 의 PART_SIZE 5 MB → 8 MB, 테스트 2개 고침" },
        { k: "sys", at: Y(16, 20), text: "끝남 · 승인됨 · main 에 머지됨" },
      ],
    },
    {
      id: "T-188", ws: "khu-xai", title: "road-leak 결과 시각화", status: "ended", branch: "t/T-188-visual", worktree: ".worktrees/T-188",
      files: ["reports/visual.html"],
      log: [
        { k: "main", at: Y(14, 0), text: "Main 이 시작함 · 사람이 Main 에게: “XAI 결과를 한 장으로 보이게 해 줘” → brief: road-leak run 12개의 SHAP 결과를 HTML 한 장으로." },
        { k: "exec", at: Y(14, 20), text: "SHAP 값 12 run 평균을 내는 중 (notebooks/shap_summary.ipynb)" },
        {
          k: "report", id: "r188", at: Y(17, 30), by: "T-188 Executor", kind: "Ready",
          lead: "reports/visual.html 을 만들었습니다: 특성 중요도 막대 1장, 도로 구간별 누수 기여 1장. CDN 없이 인라인 SVG 입니다.",
          how: { text: "12 run 의 SHAP 값을 평균 내고, 색은 khu-xai 의 palette.json 을 그대로 썼습니다." },
          changed: { text: "새 파일 하나.", pics: [
            { type: "files", lines: ["khu-xai/", "└─ reports/", "   └─ + visual.html        인라인 SVG 2개 · 38 KB"] },
            { type: "shot", file: "visual.html · 스크린샷", blocks: [{ bars: { title: "특성 중요도 (SHAP 평균)", rows: [["수압 변화", 41], ["야간 유량", 33], ["관 나이", 21], ["토양 습도", 12], ["기온", 6]] } }] },
          ] },
          diagram: { text: "결과가 만들어지는 길.", pic: { type: "layers", cols: [
            { h: "run 12개", items: ["로그", "config"] }, { h: "SHAP 평균", items: ["shap_summary.ipynb"] },
            { h: "그림 2장", items: ["막대", "구간 지도"] }, { h: "visual.html", items: ["인라인 SVG"] }] } },
          verified: [{ cmd: "grep -c 'src=\"http' reports/visual.html", out: "0" }],
          open: ["reports/visual.html"],
          next: { text: "이대로 받을까요?", options: [
            { label: "승인", result: "Ticket 이 끝나고 visual.html 이 khu-xai main 에 들어감", end: true, endText: "끝남 · 승인됨 · visual.html 이 khu-xai main 에 들어감" },
            { label: "고칠 것 적기", result: "Executor 가 고친 뒤 다시 Ready 를 냄" }],
            answered: { opt: 0, by: "사람", at: Y(17, 41) } },
          divergence: "None",
        },
        { k: "you", at: Y(17, 41), text: "→ 승인" },
        { k: "sys", at: Y(17, 42), text: "끝남 · 승인됨 · visual.html 이 khu-xai main 에 들어감" },
      ],
    },
    {
      id: "T-190", ws: null, title: "휴머노이드 기사 요약 3건", status: "ended", branch: null, worktree: null,
      log: [
        { k: "main", at: Y(20, 10, 3), text: "Main 이 시작함 · 사람이 Main 에게: “휴머노이드 기사 세 개 요약해 줘” → brief: 링크 3개를 각 다섯 줄로." },
        { k: "exec", at: Y(20, 25, 3), text: "summary.md 에 기사마다 다섯 줄 (Figure, Agility, Unitree)" },
        { k: "sys", at: Y(20, 26, 3), text: "끝남 · summary.md 를 남김" },
      ],
    },
  ];

  // ---------------------------------------------------------------- Tickets Main starts this morning
  const fresh = {
    "T-201": {
      id: "T-201", ws: "pivot", title: "업로드 재시도 버그", branch: "t/T-201-upload-retry", worktree: ".worktrees/T-201",
      files: ["packages/host/src/upload/retry.ts", "packages/host/src/upload/multipart.ts", "packages/host/test/upload.retry.test.ts", "CHANGELOG.md"],
      log: [
        { k: "main", at: H(9, 2), text: "Main 이 시작함 · 사람이 09:02 에 Main 에게: “pivot 업로드 재시도 버그 고쳐 줘” → brief: 업로드 재시도 버그를 재현하고 고치기. 고친 뒤 Ready 로 보고." },
        R("x201-read"),
      ],
    },
    "T-202": {
      id: "T-202", ws: null, title: "Tesla Optimus 자료 수집", branch: null, worktree: null,
      files: ["sources.csv"],
      log: [
        { k: "main", at: H(9, 3), text: "Main 이 나눔 · 사람이 09:03 에 Main 에게: “Tesla Optimus 자료 모으고 로봇 산업 구조 조사해 줘” → 이 Ticket 은 자료 모으기만. 조사는 T-203 이 이 자료를 받아서 함." },
        R("x202-plan"),
      ],
    },
    "T-203": {
      id: "T-203", ws: null, title: "로봇 산업 구조 조사", branch: null, worktree: null,
      files: ["robotics-structure.md", "robotics-structure.html", "companies.csv", "sources.csv", "charts.html"],
      log: [
        { k: "main", at: H(9, 3), text: "Main 이 나눔 · 사람이 09:03 에 Main 에게: “Tesla Optimus 자료 모으고 로봇 산업 구조 조사해 줘” → 이 Ticket 은 로봇 산업 구조 조사. T-202 가 모은 자료를 받아 씀." },
        R("x203-frame"),
      ],
    },
    "T-204": {
      id: "T-204", ws: "khu-xai", title: "road-leak 실험 흐름 HTML 보고서", branch: "t/T-204-flow-report", worktree: ".worktrees/T-204",
      files: ["reports/road-leak-flow.html", "notebooks/road_leak.ipynb"],
      log: [
        { k: "main", at: H(9, 4), text: "Main 이 시작함 · 사람이 09:04 에 Main 에게: “XAI road-leak 실험 흐름을 HTML 보고서로 써 줘” → brief: 실험 단계를 그림으로 설명하는 HTML 한 장." },
        R("x204-read"),
      ],
    },
    // Created by Main at 19:31 when the person picks "새 Ticket 으로 나눔" — the visible effect of that answer.
    "T-205": {
      id: "T-205", ws: "khu-xai", title: "visual.html 축 이름 오타 고치기", branch: "t/T-205-axis-label", worktree: ".worktrees/T-205",
      files: ["reports/visual.html"],
      log: [
        { k: "main", at: H(19, 31), text: "Main 이 나눔 · 사람이 19:31 에 Main 에게 고른 답: T-204 의 brief 밖 변경과 T-188 의 visual.html 에 같은 축 이름 오타(leak_rate)가 있어 따로 고침. T-204 는 보고서만, 이 Ticket 은 visual.html 만." },
      ],
    },
    // Created by Main at 11:43 from a file the person was reading in the Files view (sim-lab had no Ticket).
    "T-206": {
      id: "T-206", ws: "sim-lab", title: "integrator step() 에너지 발산", branch: "t/T-206-integrator", worktree: ".worktrees/T-206",
      files: ["tests/test_integrator.py"],
      log: [
        { k: "main", at: H(11, 43), text: "Main 이 시작함 · 사람이 11:43 에 sim-lab 의 src/sim/integrator.py (step(), 14–24행) 를 보며: “이 함수 고쳐 줘” → brief: step() 이 틱마다 에너지를 더하는 것을 재현하고 고치기. 고친 뒤 Ready 로 보고." },
        { k: "exec", at: H(11, 45), text: "step() 은 위치를 옛 속도로 옮기고 나서 속도를 바꿉니다(명시적 오일러). dt = 0.01 에서 1000 틱 뒤 에너지가 31% 늘어납니다. tests/test_integrator.py 에 재현 테스트를 먼저 썼고, 테스트 데이터(datasets/contact-v2)를 받으려 합니다." },
      ],
    },
    // The bench chain: three Tickets on one resource (node's GPU), started one at a time.
    "T-207": {
      id: "T-207", ws: "sim-lab", title: "bench A · 접촉 많은 장면", short: "A", res: "bench", branch: null, worktree: null,
      startText: "bench 가 비어 시작합니다: python bench/run_bench.py --config bench/configs/a.yaml (장면 200개, batch 64)",
      log: [
        { k: "main", at: H(12, 0), text: "Main 이 시작함 · 사람이 12:00 에 Main 에게: “벤치 A, B, C 순서대로 돌려” → brief: bench/configs/a.yaml 로 벤치 A 를 돌리고 p95 와 걸린 시간을 보고. bench 는 한 번에 하나라 A → B → C 차례." },
        { k: "exec", at: H(12, 0), text: "bench 가 비어 바로 시작합니다: python bench/run_bench.py --config bench/configs/a.yaml (장면 200개, batch 64)" },
      ],
    },
    "T-208": {
      id: "T-208", ws: "sim-lab", title: "bench B · 긴 궤적", short: "B", res: "bench", status: "queued", branch: null, worktree: null,
      startText: "bench 가 비어 시작합니다: python bench/run_bench.py --config bench/configs/b.yaml (궤적 40개 × 5000 틱)",
      log: [
        { k: "main", at: H(12, 0), text: "Main 이 시작함 · 사람이 12:00 에 Main 에게: “벤치 A, B, C 순서대로 돌려” → brief: bench/configs/b.yaml 로 벤치 B. bench 의 대기열에서 차례를 기다림." },
      ],
    },
    "T-209": {
      id: "T-209", ws: "sim-lab", title: "bench C · 로봇 팔 12축", short: "C", res: "bench", status: "queued", branch: null, worktree: null,
      startText: "bench 가 비어 시작합니다: python bench/run_bench.py --config bench/configs/c.yaml (12축 팔, 장면 120개)",
      log: [
        { k: "main", at: H(12, 0), text: "Main 이 시작함 · 사람이 12:00 에 Main 에게: “벤치 A, B, C 순서대로 돌려” → brief: bench/configs/c.yaml 로 벤치 C. bench 의 대기열에서 차례를 기다림." },
      ],
    },
  };

  // ---------------------------------------------------------------- reports and asks that arrive during the day
  const dispatch = {
    k: "report", id: "m-dispatch", at: H(9, 6), by: "Main", kind: "보냄",
    lead: "명령 넷을 받았습니다. 셋은 Ticket 넷으로 나눠 시작했고, 넷째는 무엇을 말씀하시는지 몰라 추측하지 않고 되묻습니다.",
    how: { text: "명령마다 저장소를 찾았습니다: ‘pivot’ → pivot 워크스페이스, ‘XAI road-leak’ → khu-xai. 둘째 명령은 자료 모으기와 조사가 서로 다른 일이라 둘로 나눴고, 저장소가 없는 일이라 Recents 에 두었습니다." },
    changed: { text: "Ticket 4개 시작 · Executor 4개 돌아감 · 명령 하나 보류." },
    diagram: { text: "명령 → Ticket → Executor.", pic: { type: "files", lines: [
      "① 09:02 업로드 재시도 버그",
      "└─ + T-201 · pivot · node → Executor",
      "② 09:03 Optimus 자료 + 산업 구조",
      "├─ + T-202 자료 수집 · Recents → Executor",
      "└─ + T-203 산업 구조 · Recents → Executor",
      "      (T-202 의 자료를 받아 씀)",
      "③ 09:04 road-leak 흐름 보고서",
      "└─ + T-204 · khu-xai · central → Executor",
      "④ 09:05 “아까 그거 적용해 줘”",
      "└─ ? 보류 → ④ 에서 되물음"] } },
    next: { text: "④ “아까 그거” 가 무엇인지 골라 주세요. 최근 기록에서 후보 둘을 찾았습니다.", options: [
      { label: "T-188 의 visual.html 차트 양식 → T-204 보고서에", result: "T-204 Executor 가 그 색·축 양식으로 그림. 다른 Ticket 은 그대로", rec: true },
      { label: "T-198 리뷰의 retry 로그 형식 → T-201 에", result: "T-201 이 버그와 함께 로그 형식도 바꿈 (brief 가 넓어짐)" },
      { label: "둘 다 아님 (아래에 직접 적기)", result: "Main 이 적어 주신 대로 다시 나눔", reply: true }] },
    divergence: "None",
  };

  const r201q = {
    k: "report", id: "r201q", at: H(10, 40), by: "T-201 Executor", kind: "질문",
    lead: "원인을 찾았습니다. 503 을 받으면 기다리지 않고 바로 다시 보내고, multipart.ts 가 다시 부를 때 횟수가 0 부터 새로 셉니다. 고치기 전에 재시도 상한을 정해 주세요.",
    how: { text: "가짜 S3 (test/fake-s3.ts) 가 part 3 에 503 SlowDown 을 돌려주게 하고 업로드를 돌려 재현했습니다. 실패하는 테스트를 먼저 썼습니다.", pic: { type: "code", lines: [
      "$ npm test -w @pivot/host -- upload.retry",
      "✗ retries a 503 part with backoff",
      "  expected ≤ 3 retries over ≥ 600 ms",
      "  got 30 sends of part 3 in 11 ms"] } },
    changed: { text: "코드는 아직 그대로입니다. 재현 테스트 하나만 더했습니다.", pics: [{ type: "files", lines: [
      "packages/host/",
      "└─ test/",
      "   └─ + upload.retry.test.ts      +38"] }] },
    diagram: { text: "누가 누구에게 보내는지. 빨간 줄이 원인입니다.", pic: { type: "seq", actors: ["multipart.ts", "retry()", "S3 (가짜)"], msgs: [
      { f: 0, t: 1, l: "retry(part 3) · attempt = 0" },
      { f: 1, t: 2, l: "PUT part 3" },
      { f: 2, t: 1, l: "503 SlowDown (천천히)", dash: true },
      { note: [1, 2], l: "원인 ① 기다리지 않고 바로 다시 · 10번이 4 ms", bad: true },
      { f: 1, t: 0, l: "throw: retries exhausted", dash: true },
      { f: 0, t: 1, l: "retry(part 3) 다시 · attempt = 0 부터", bad: true },
      { note: [0, 2], l: "원인 ② 횟수가 새로 시작 → part 3 를 30번 · 업로드 실패", bad: true }] } },
    next: { text: "재시도 상한을 골라 주세요. 둘 다 200 ms 부터 두 배씩 기다리고, 횟수를 part 상태에 둡니다.", options: [
      { label: "재시도 3회", rec: true, result: "최악 1.4 s 안에 실패를 알림. 지난 30일 503 로그(하루 2–3번, 모두 2번째 재시도에서 성공)를 덮음",
        vars: { retry: "3", worst: "1.4 s", delays: "200 · 400 · 800 ms" },
        preview: { type: "diff", cap: "retry.ts 에 들어갈 것", lines: [
          "-export const MAX_RETRIES = 10;",
          "+export const MAX_RETRIES = 3;",
          "+const BASE_DELAY_MS = 200;      // 200 · 400 · 800",
          "-      attempt += 1;",
          "+      await sleep(BASE_DELAY_MS * 2 ** state.attempts);",
          "+      state.attempts += 1;"] } },
      { label: "재시도 5회", result: "최악 6.2 s 기다린 뒤 실패. 느린 망에서 조금 더 버팀; 테스트가 3 s 길어짐",
        vars: { retry: "5", worst: "6.2 s", delays: "200 · 400 · 800 · 1600 · 3200 ms" },
        preview: { type: "diff", cap: "retry.ts 에 들어갈 것", lines: [
          "-export const MAX_RETRIES = 10;",
          "+export const MAX_RETRIES = 5;",
          "+const BASE_DELAY_MS = 200;      // 200 … 3200",
          "-      attempt += 1;",
          "+      await sleep(BASE_DELAY_MS * 2 ** state.attempts);",
          "+      state.attempts += 1;"] } }] },
    divergence: "None",
  };

  const r201r = {
    k: "report", id: "r201r", at: H(14, 10), by: "T-201 Executor", kind: "Ready",
    lead: "T-201 Ready. 재시도 횟수를 part 상태에 두고, 재시도 사이에 {delays} 기다립니다. 상한은 고르신 {retry}회, 최악 {worst} 안에 실패를 알립니다.",
    how: { text: "retry() 가 부를 때마다 새로 세던 attempt 를 multipart 의 part 상태로 옮기고 sleep 을 넣었습니다. 10:40 의 재현 테스트가 실패하는 것을 본 뒤 고쳤고, 지금은 통과합니다." },
    changed: { text: "파일 넷, brief 안의 것만.", pics: [{ type: "files", lines: [
      "packages/host/",
      "├─ src/upload/",
      "│  ├─ ~ retry.ts                +14 −6",
      "│  └─ ~ multipart.ts            +3 −2",
      "└─ test/",
      "   └─ + upload.retry.test.ts    +38",
      "~ CHANGELOG.md                  +1"] }], diffButton: true },
    diagram: { text: "바뀐 흐름 (call-tree diff).", pic: { type: "calltree", lines: [
      " uploadFile(path)",
      " └─ uploadPart(n)                   multipart.ts",
      "-   └─ retry(send)                  attempt = 0, 부를 때마다",
      "+   └─ retry(state.parts[n], send)  횟수를 part 상태에 둠",
      "+      ├─ sleep(200 ms × 2^attempts)",
      "       └─ s3.putPart(n)"] } },
    verified: [
      { cmd: "npm test -w @pivot/host -- upload.retry", out: "✓ retries a 503 part with backoff ({worst})\n✓ gives up after {retry} retries and names the part\n✓ does not restart the count when multipart resends\n3 passed" },
      { cmd: "npm run check:changed", out: "✓ lint · typecheck · deps\n✓ 41 affected unit tests passed" }],
    next: { text: "검토하고 정해 주세요. diff 는 ② 의 ‘diff 열기’ 로 옆에 열립니다.", options: [
      { label: "승인", rec: true, result: "Ticket 이 끝나고 t/T-201-upload-retry 가 머지를 기다림 (머지는 사람이)", end: true, endText: "끝남 · 승인됨 · t/T-201-upload-retry 가 머지를 기다림" },
      { label: "고칠 것 적기 (아래 입력창)", result: "Executor 가 이어서 고친 뒤 다시 Ready 를 냄", reply: true }] },
    divergence: "None",
  };

  const a204 = {
    k: "ask", id: "a204", at: H(10, 41), by: "T-204 Executor",
    next: { text: "보고서 차트를 Chart.js(CDN)로 그릴까요, 인라인 SVG 로 그릴까요?", options: [
      { label: "인라인 SVG", result: "CDN 없이 열림. T-188 visual.html 과 같은 방식" },
      { label: "Chart.js (CDN)", result: "그리기가 빠름. 오프라인에서는 안 열림" }] },
  };

  const s202 = {
    k: "sys", id: "s202", at: H(11, 20),
    text: "40분 동안 진행이 없습니다. 마지막 줄은 10:40 “USPTO 특허 214건 내려받는 중”. 호스트 central 은 답하고 있어 Executor 가 응답을 기다리며 서 있는 것으로 보입니다.",
    next: { text: "멈춘 T-202 를 어떻게 할까요?", options: [
      { label: "재개", rec: true, result: "Executor 에게 ‘이어서 진행’ 을 보냄. 내려받기를 50건씩 나눠 다시 함", resume: true },
      { label: "멈춘 채 두기", result: "T-203 이 자료 없이 틀만 잡고 기다림" }] },
  };

  const r202 = {
    k: "report", id: "r202", at: H(13, 30), by: "T-202 Executor", kind: "결과",
    lead: "Optimus 자료 63건을 모았습니다. T-203 이 이 자료를 씁니다.",
    how: { text: "11:22 재개 뒤 특허 내려받기를 50건씩 나눠 다시 했습니다. 특허 214건 가운데 Optimus 와 관련 있는 40건만 남겼습니다." },
    changed: { text: "이 Ticket 의 작업 폴더에 자료 63건.", pics: [{ type: "files", lines: [
      "~/.pivot/agent/tickets/T-202/",
      "├─ + sources.csv          63행",
      "├─ + transcripts/         영상 자막 9개",
      "├─ + decks/               발표·주주 서한 14개",
      "└─ + patents/             특허 PDF 40개 (214건 중 174건 버림)  " + OUT] }] },
    diagram: { text: "어디서 와서 어디로 가나.", pic: { type: "layers", cols: [
      { h: "출처", items: ["영상 9", "발표·서한 14", "특허 214"] }, { h: "거름", items: ["자막 추출", "슬라이드 텍스트", "관련 40건만"] },
      { h: "sources.csv", items: ["63행"] }, { h: "T-203", items: ["산업 구조 조사"] }] } },
    next: { text: "버린 특허 174건도 따로 모아 둘까요?", options: [
      { label: "이대로 두기 (끝)", rec: true, result: "T-202 가 끝나고, T-203 은 관련 자료 63건으로 진행", end: true, endText: "끝남 · 자료 63건을 T-203 에 넘김" },
      { label: "174건도 모으기", result: "+40분. T-203 의 결과는 바뀌지 않음" }] },
    divergence: "brief 는 “자료 모으기” 였는데 특허 174건은 Optimus 와 무관해 버렸습니다 (④ 에서 되살릴 수 있음).",
  };

  const r203r = {
    k: "report", id: "r203r", at: H(15, 30), by: "T-203 Executor", kind: "결과",
    lead: "로봇 산업 구조 조사를 마쳤습니다. robotics-structure.md 한 편(7장, 4,800 단어)과 업체 표 하나입니다. 11:25 요청대로 업체 비교에 Tesla 를 넣었습니다.",
    how: { text: "T-202 가 모은 자료 63건과 각 회사 공개 자료를 읽고, 가치사슬 네 층으로 나눠 업체 18곳의 자리를 잡았습니다." },
    changed: { text: "이 Ticket 의 작업 폴더에 세 파일.", pics: [{ type: "files", lines: [
      "~/.pivot/agent/tickets/T-203/",
      "├─ + robotics-structure.md     4,800 단어 · 7장",
      "├─ + companies.csv             18행 (Tesla 포함)",
      "└─ + sources.csv               63행 (T-202 에서)"] }] },
    diagram: { text: "산업 구조: 네 층, 왼쪽이 오른쪽에 공급합니다.", pic: { type: "layers", cols: [
      { h: "부품", items: ["하모닉 감속기", "액추에이터", "촉각 센서", "배터리"] },
      { h: "완성 로봇", items: ["Tesla Optimus", "Figure 02", "Agility Digit", "1X NEO", "UBTech Walker S", "Unitree G1"] },
      { h: "두뇌 (모델·칩)", items: ["NVIDIA GR00T", "Jetson Thor", "각사 자체 모델"] },
      { h: "고객", items: ["자동차 공장", "물류 창고", "가정 (시험)"] }] } },
    open: ["robotics-structure.md", "robotics-structure.html", "companies.csv"],
    next: { text: "보고서를 이대로 받을지 정해 주세요. 글이 깁니다 (7장, 4,800 단어).", options: [
      { label: "이대로 받기", result: "Ticket 이 끝나고 robotics-structure.md 가 이 세션에 남음", end: true, endText: "끝남 · robotics-structure.md 를 남김",
        preview: { type: "shot", file: "robotics-structure.md · 첫 화면", blocks: [{ doc: { title: "로봇 산업 구조 — 1장 시장", paras: 6 } }] } },
      { label: "줄이기 · 다르게 (아래 입력창에 답장)", result: "답장대로 Executor 가 고친 뒤 다시 보고", reply: true }] },
    divergence: "None",
  };

  const r203c = {
    k: "report", id: "r203c", at: H(16, 40), by: "T-203 Executor", kind: "Ready",
    lead: "글을 차트로 바꿨습니다. 장마다 차트 하나와 세 줄 요약, 4,800 → 900 단어.",
    how: { text: "장마다 숫자가 있는 문단을 표로 뽑아 인라인 SVG 차트로 그렸습니다. 숫자가 없는 장(규제·전망)은 세 줄 요약만 남겼습니다." },
    changed: { text: "보고서가 짧아지고 charts.html 이 생겼습니다.", pics: [
      { type: "files", lines: [
        "~/.pivot/agent/tickets/T-203/",
        "├─ ~ robotics-structure.md     4,800 → 900 단어",
        "├─ + charts.html               차트 5개 · 인라인 SVG",
        "└─   companies.csv             그대로 (Tesla 포함)"] },
      { type: "shot", file: "charts.html · 1440×900 스크린샷", blocks: [
        { bars: { title: "휴머노이드 시장 규모 (억 달러)", rows: [["2024", 24], ["2026", 61], ["2028", 152], ["2030", 380]] } },
        { dots: { title: "업체 비교 · 공개 시연 수 × 손 자유도", pts: [["Tesla", 22, 22, 1], ["Figure", 18, 16], ["Agility", 30, 4], ["1X", 9, 10], ["Unitree", 26, 6], ["UBTech", 14, 12]] } }] }] },
    diagram: { text: "장과 차트의 짝.", pic: { type: "layers", cols: [
      { h: "1장 시장", items: ["막대: 시장 규모"] }, { h: "2장 업체", items: ["점: 업체 비교 (Tesla)"] },
      { h: "3장 공급망", items: ["흐름도: 네 층"] }, { h: "4–7장", items: ["세 줄 요약"] }] } },
    verified: [{ cmd: "grep -c '<svg' charts.html", out: "5" }, { cmd: "grep -c 'src=\"http' charts.html", out: "0" }],
    open: ["charts.html", "robotics-structure.md"],
    next: { text: "이대로 받을까요?", options: [
      { label: "이대로 받기", rec: true, result: "Ticket 이 끝나고 charts.html 과 robotics-structure.md 가 남음", end: true, endText: "끝남 · charts.html 과 robotics-structure.md 를 남김" },
      { label: "차트 더 고치기 (아래 입력창)", result: "답장대로 고친 뒤 다시 보고", reply: true }] },
    divergence: "None",
  };

  const r204 = {
    k: "report", id: "r204", at: H(17, 50), by: "T-204 Executor", kind: "Ready",
    lead: "road-leak 실험 흐름 보고서가 준비됐습니다: reports/road-leak-flow.html, 실험 단계 다섯을 그림 넷으로. T-188 visual.html 의 색과 축 양식을 그대로 씁니다.",
    how: { text: "run 12개의 config 와 로그에서 단계별 입력·출력을 뽑아 흐름을 다시 그렸습니다. 차트는 10:41 Main 의 답대로 인라인 SVG 입니다." },
    changed: { text: "보고서 한 장, 그리고 brief 밖의 한 줄.", pics: [
      { type: "files", lines: [
        "khu-xai/",
        "├─ reports/",
        "│  └─ + road-leak-flow.html     인라인 SVG 4개 · CDN 없음",
        "└─ notebooks/",
        "   └─ ~ road_leak.ipynb        +1 −1   " + OUT] },
      { type: "shot", file: "road-leak-flow.html · 스크린샷", blocks: [
        { flow: { boxes: ["수집", "전처리", "모델", "설명", "보고서"] } },
        { bars: { title: "구간별 누수 기여 (SHAP)", rows: [["R-07", 38], ["R-03", 27], ["R-11", 19], ["R-01", 9]] } }] }], diffButton: true },
    diagram: { text: "실험이 흐르는 길.", pic: { type: "layers", cols: [
      { h: "데이터 수집", items: ["도로 센서 12구간", "2025-06 – 09"] }, { h: "전처리", items: ["결측 보간", "누수 라벨"] },
      { h: "모델", items: ["LightGBM", "5-fold"] }, { h: "설명", items: ["SHAP", "구간별 기여"] }, { h: "보고서", items: ["road-leak-flow.html"] }] } },
    verified: [{ cmd: "npx html-validate reports/road-leak-flow.html", out: "✓ 0 errors" }, { cmd: "grep -c 'src=\"http' reports/road-leak-flow.html", out: "0" }],
    open: ["reports/road-leak-flow.html"],
    next: { text: "검토하고 정해 주세요.", options: [
      { label: "승인", rec: true, result: "Ticket 이 끝나고 t/T-204-flow-report 가 머지를 기다림", end: true, endText: "끝남 · 승인됨 · t/T-204-flow-report 가 머지를 기다림" },
      { label: "고칠 것 적기 (아래 입력창)", result: "Executor 가 고친 뒤 다시 Ready 를 냄", reply: true }] },
    divergence: "notebooks/road_leak.ipynb 의 축 이름 오타(leak_rate → leak rate (%))를 고쳤습니다. 보고서 그림 2가 이 노트북 출력을 쓰기 때문입니다.",
  };

  // The evening's orchestration question: the same axis-label typo turns up in T-204's notebook (fixed outside
  // the brief) and in T-188's visual.html, so Main asks where the extra fix belongs before it creates anything.
  const mSplit = {
    k: "report", id: "m-split", at: H(19, 30), by: "Main", kind: "질문",
    lead: "Ready 둘을 읽다가 같은 축 이름 오타를 두 곳에서 찾았습니다. T-204 는 brief 밖에서 고쳤는데 T-188 의 visual.html 에는 그대로 남아 있습니다. 어디에 담을지 정해 주세요.",
    how: { text: "T-204 Ready 의 Divergence 줄과 T-188 visual.html 의 x 축 글자를 같은 문자열로 비교했습니다. 그림 2 는 노트북 출력을 쓰고, visual.html 은 축 이름을 손으로 썼습니다.", pic: { type: "code", lines: [
      "$ grep -rn 'leak_rate' reports/ notebooks/",
      "notebooks/road_leak.ipynb:213:  ax.set_xlabel(\"leak_rate\")      " + OUT,
      "reports/visual.html:41:  <text>leak_rate</text>",
      "→ T-204 는 고쳤고, visual.html 은 어제 끝난 채 그대로"] } },
    changed: { text: "아직 아무것도 바꾸지 않았습니다. 고르시면 그 자리에만 반영합니다." },
    diagram: { text: "일이 어디로 가나.", pic: { type: "files", lines: [
      "지금",
      "├─ T-204 · khu-xai   road-leak-flow.html   Ready · 노트북 오타 고침 (brief 밖)",
      "└─ T-188 · khu-xai   reports/visual.html   끝남 · 같은 오타 남음",
      "고르면",
      "├─ ① T-205 (khu-xai) → visual.html 의 축 이름만 고침. T-204 는 보고서로 끝",
      "├─ ② T-204 의 brief 를 넓힘 → 보고서와 visual.html 을 함께 고침 (Ready 다시)",
      "└─ ③ 두기 → visual.html 은 그대로, T-204 만 끝"] } },
    next: { text: "visual.html 의 축 이름 오타를 어디에 담을까요?", options: [
      { label: "새 Ticket 으로 나눔 (T-205 · khu-xai)", rec: true, result: "Main 이 T-205 를 만들어 visual.html 만 고침. T-204 는 보고서로 끝냄" },
      { label: "T-204 에 더함", result: "T-204 의 brief 가 넓어져 보고서와 visual.html 을 함께 고침. Ready 를 다시 받아야 함" },
      { label: "두기", result: "visual.html 의 축 이름은 그대로 두고 T-204 만 끝냄" }] },
    divergence: "T-204 의 brief 는 “보고서 한 장” 이었는데 노트북 한 줄을 같이 고쳤습니다. 같은 오타가 T-188 에도 있어서 고칠 곳이 하나 더 생겼습니다.",
  };

  // A step only the person can do: the Executor stops, says what to do, and waits.
  const b206 = {
    k: "sys", id: "b206", kind: "사람 단계", at: H(11, 50),
    text: "사람이 해야 하는 단계에서 멈췄습니다. 테스트 데이터 datasets/contact-v2 는 Hugging Face 로그인이 있어야 받을 수 있고, node 에서 처음 한 번만 하면 됩니다. Executor 는 계정 비밀번호를 다루지 않으므로 기다립니다.",
    next: { text: "node 의 터미널에서 hf auth login 을 하고 알려 주세요.", options: [
      { label: "터미널 열기 (node)", term: "hf auth login", result: "아래 패널에 node 의 터미널이 열리고 명령이 입력돼 있음" },
      { label: "했습니다 · 이어서", rec: true, resume: true, result: "Executor 가 로그인을 확인하고 데이터를 받아 테스트를 돌림" }] },
  };

  // The bench chain, reported show-me style by Main.
  const mBench = {
    k: "report", id: "m-bench", at: H(12, 1), by: "Main", kind: "보냄",
    lead: "A, B, C 를 Ticket 셋(T-207 · T-208 · T-209)으로 만들어 bench 에 차례로 묶었습니다. 지금 A 가 돌고, B 와 C 는 bench 가 비면 순서대로 시작합니다.",
    how: { text: "bench 는 node 의 GPU 한 장이라 한 번에 하나만 돕니다. 셋을 함께 돌리면 서로의 시간을 망치므로 같은 자원에 줄을 세웠습니다. 순서는 말씀하신 대로 A → B → C." },
    changed: { text: "Ticket 3개 · bench 대기열 하나." },
    diagram: { text: "bench 의 줄.", pic: { type: "files", lines: [
      "bench · node · GPU 1장 · 한 번에 하나",
      "├─ + T-207 A  접촉 많은 장면   실행 중",
      "├─ + T-208 B  긴 궤적          A 다음",
      "└─ + T-209 C  로봇 팔 12축     B 다음"] } },
    next: { text: "순서는 아래 패널의 Queue 에서 끌어 바꿀 수 있습니다. 이대로 둘까요?", options: [
      { label: "이대로", rec: true, result: "A → B → C 차례로 돈다" },
      { label: "셋 다 취소", result: "Ticket 셋이 끝나고 bench 가 빈다" }] },
    divergence: "None",
  };
  const mBenchFail = {
    k: "report", id: "m-bench-fail", at: H(12, 40), by: "Main", kind: "질문",
    lead: "bench A(T-207)가 40분째에 GPU 메모리 부족으로 실패했습니다. bench 는 비었지만, 제가 묻는 동안 B 와 C 는 시작하지 않고 기다립니다.",
    how: { text: "A 의 마지막 출력과 장면 크기를 봤습니다. 접촉이 가장 많은 장면에서 batch 64 가 GPU 메모리를 넘었습니다.", pic: { type: "code", lines: [
      "$ tail -3 bench/out/a.log",
      "scene 131/200 · contacts 18,412",
      "torch.OutOfMemoryError: CUDA out of memory (batch 64, 23.6 GiB)",
      "✗ exit 1 · 40분"] } },
    changed: { text: "A 는 실패로 끝났습니다. B, C 는 그대로 대기열에 있습니다." },
    diagram: { text: "지금 bench.", pic: { type: "files", lines: [
      "bench",
      "├─ - T-207 A  실패 · OOM",
      "├─ ? T-208 B  기다림 (A 다음)",
      "└─ ? T-209 C  기다림 (B 다음)"] } },
    next: { text: "A 가 실패했습니다. B, C 를 계속 돌릴까요?", options: [
      { label: "계속", rec: true, result: "bench 가 비어 있으니 대기열의 다음 차례가 바로 시작" },
      { label: "멈춤", result: "B, C 는 대기열에 남고 아무것도 시작하지 않음" }] },
    divergence: "None",
  };
  const mBenchSum = {
    k: "report", id: "m-bench-sum", at: H(13, 55), by: "Main", kind: "결과",
    lead: "bench 세 번이 끝났습니다: C 와 B 는 기준을 통과했고 A 는 GPU 메모리 부족으로 실패했습니다. 순서는 12:45 에 바꾸신 대로 A → C → B 였습니다.",
    how: { text: "세 Ticket 의 결과 파일(bench/out/*.json)을 한 표로 모았습니다.", pic: { type: "code", lines: [
      "$ python bench/summary.py bench/out/",
      "✗ A  T-207  OOM · 40분 (batch 64)",
      "✓ C  T-209  p95 96 ms · 34분",
      "✓ B  T-208  p95 104 ms · 35분",
      "기준 p95 < 120 ms"] } },
    changed: { text: "결과 파일 둘 · 실패 기록 하나.", pic: { type: "files", lines: [
      "sim-lab/bench/out/",
      "├─ + c.json   T-209",
      "├─ + b.json   T-208",
      "└─ - a.json   없음 (A 실패)"] } },
    diagram: { text: "bench 가 돈 순서.", pic: { type: "layers", cols: [
      { h: "12:00 A", items: ["T-207", "실패 · OOM"] }, { h: "12:46 C", items: ["T-209", "p95 96 ms"] }, { h: "13:20 B", items: ["T-208", "p95 104 ms"] }] } },
    next: { text: "A 를 다시 돌릴까요?", options: [
      { label: "A 를 batch 32 로 다시 (bench 맨 뒤)", rec: true, result: "Main 이 새 Ticket 을 bench 에 넣고 바로 시작" },
      { label: "이대로 받기", result: "A 는 실패로 두고 벤치 셋을 끝냄" }] },
    divergence: "None",
  };

  // ---------------------------------------------------------------- the scenario
  // person: true marks the person's own action; key is the UI action that performs it
  // (main · mainpage · say:T · answer:T:entry:opt · open:T · pane:T:kind · file:T:path · mdmode · search:q ·
  //  side:view · files:ws:W · fopen:root:path · ask:W · term:T · status:segment · qorder:res:T,T).
  // caption: one line of who did what → what changed, shown in the player strip.
  // hl: selectors marked with class `chg` after the step so the change is findable; cleared next step.
  // view: where the person is when the step's events arrive. Only a person step opens a tab or a panel;
  // "home" means the person is looking at the Inbox, so what arrives in an open session stays unread.
  const steps = [
    { id: "start", at: H(9, 0), who: "—", part: "아침", caption: "하루가 시작됨 → 왼쪽에 Inbox 만, 본문은 빔. Main 과 아래 패널은 접혀 있고 상태 막대는 세 칸", hl: ["#act", "#status"],
      ops: [], view: { v: "home" } },
    { id: "cmd-bug", at: H(9, 2), who: "사람 → Main", part: "아침", person: true, key: "main", cue: ["#main-in", '#title [data-act="mainside"]'], caption: "제목 막대의 Main 으로 오른쪽 Main 을 펴고 ① “pivot 업로드 재시도 버그 고쳐 줘” → T-201 이 pivot 에 생김 (상태 막대 ‘실행 1’)", hl: ['#status [data-seg="running"]'],
      ops: [{ op: "you-main", text: "pivot 업로드 재시도 버그 고쳐 줘", tickets: ["T-201"] }, { op: "new", id: "T-201" }] },
    { id: "cmd-research", at: H(9, 3), who: "사람 → Main", part: "아침", person: true, key: "main", cue: ["#main-in", '#title [data-act="mainside"]'], caption: "② “Optimus 자료 + 산업 구조 조사” → Main 이 둘로 나눠 T-202 · T-203 을 Recents 에", hl: ['#aux .made'],
      ops: [{ op: "you-main", text: "Tesla Optimus 자료 모으고 로봇 산업 구조 조사해 줘", tickets: ["T-202", "T-203"] }, { op: "new", id: "T-202" }, { op: "new", id: "T-203" }] },
    { id: "cmd-report", at: H(9, 4), who: "사람 → Main", part: "아침", person: true, key: "main", cue: ["#main-in", '#title [data-act="mainside"]'], caption: "③ “road-leak 흐름을 HTML 보고서로” → T-204 가 khu-xai 에 생김", hl: ['#status [data-seg="running"]'],
      ops: [{ op: "you-main", text: "XAI road-leak 실험 흐름을 HTML 보고서로 써 줘", tickets: ["T-204"] }, { op: "new", id: "T-204" }] },
    { id: "cmd-vague", at: H(9, 5), who: "사람 → Main", part: "아침", person: true, key: "main", cue: ["#main-in", '#title [data-act="mainside"]'], caption: "④ “아까 그거 적용해 줘” → Main 은 추측하지 않고 Ticket 을 만들지 않음", hl: ['#aux .msg-you'],
      ops: [{ op: "you-main", text: "아까 그거 적용해 줘", tickets: [] }] },
    { id: "dispatch", at: H(9, 6), who: "Main", part: "아침", caption: "명령 넷을 show-me 보고로 답하고 ④ 는 후보를 들어 되물음 → 그 질문이 Inbox 맨 위에도 올라옴", hl: ['#side [data-group="main"]', '[data-count="inbox"]'],
      ops: [{ op: "main", m: dispatch }, { op: "inbox", t: "main", e: "m-dispatch" }], view: { v: "home" } },
    { id: "main-page", at: H(9, 7), who: "사람", part: "아침", person: true, key: "mainpage", cue: ['#aux [data-act="mainpage"]', '#title [data-act="mainside"]'], caption: "Main 의 ‘본문 탭으로 열기’ 를 누름 → Main 이 본문 탭이 되고 오른쪽 사이드바는 접힘 (한 곳에만)", hl: ['[data-view="main"]', '#tabs [data-tab="main"]'],
      ops: [], view: { v: "main", at: "m-dispatch" } },
    { id: "clarify", at: H(9, 8), who: "사람 → Main", part: "아침", person: true, key: "answer:main:m-dispatch:0", cue: ['[data-answer="main:m-dispatch:0"]'], caption: "‘T-188 visual.html 양식 → T-204’ 를 고름 → Inbox 가 비고 Main 이 T-204 에 전함", hl: ['[data-view="main"] .mlog > :last-child'],
      ops: [{ op: "answer", t: "main", e: "m-dispatch", opt: 0 },
        { op: "main", m: { k: "text", at: H(9, 8), text: "T-204 에 전했습니다: T-188 의 visual.html 색·축 양식을 보고서에 씁니다." } },
        { op: "add", t: "T-204", e: { k: "main", at: H(9, 8), text: "Main 이 전함 · 사람이 09:08 에 고름: T-188 의 visual.html 차트 양식(색·축)을 이 보고서에 적용." } }], view: { v: "main" } },
    { id: "bug-cause", at: H(10, 40), who: "T-201", part: "낮", caption: "원인을 시퀀스 그림으로 보고하고 재시도 3 vs 5 를 diff 미리보기로 물음 → Inbox 에 질문", hl: ['#side [data-group="question"]'],
      ops: [{ op: "add", t: "T-201", e: R("x201-repro") },
        { op: "add", t: "T-201", e: R("x201-fail") },
        { op: "add", t: "T-202", e: R("x202-fetch") },
        { op: "add", t: "T-202", e: R("x202-patents") },
        { op: "add", t: "T-203", e: R("x203-list") },
        { op: "add", t: "T-201", e: r201q }, { op: "inbox", t: "T-201", e: "r201q" }], view: { v: "home" } },
    { id: "behalf", at: H(10, 41), who: "Main", part: "낮", caption: "T-204 의 사소한 질문(CDN vs 인라인 SVG)에 대신 답함 → Main 대화에 점선 줄, Override 가능", hl: ['.behalf'],
      ops: [{ op: "add", t: "T-204", e: a204 }, { op: "behalf", t: "T-204", e: "a204", opt: 0, at: H(10, 41), why: "khu-xai 보고서는 CDN 없이 열려야 한다는 저장소 규칙이 있고, T-188 의 visual.html 도 인라인 SVG 라서" }], view: { v: "home" } },
    { id: "open-inbox", at: H(10, 45), who: "사람", part: "낮", person: true, key: "open:T-201", cue: ['.ib[data-t="T-201"]'], caption: "Inbox 의 T-201 을 누름 → T-201 세션이 본문 탭으로, 그 보고 위치에서 열림", hl: ['.rep[data-entry="r201q"]'],
      ops: [], view: { v: "sess", t: "T-201", to: "r201q" } },
    { id: "pick-3", at: H(10, 46), who: "사람 → T-201", part: "낮", person: true, key: "answer:T-201:r201q:0", cue: ['[data-answer="T-201:r201q:0"]'], caption: "보고 안에서 ‘재시도 3회’ 를 고름 → Inbox 가 비고 Executor 가 고치기 시작", hl: ['.opt.chosen'],
      ops: [{ op: "answer", t: "T-201", e: "r201q", opt: 0 }, { op: "add", t: "T-201", e: { k: "exec", at: H(10, 47), text: "알겠습니다. 상한 3회, 200 ms 부터 두 배로 기다리게 고칩니다." } }], view: { v: "sess", t: "T-201" } },
    { id: "stall", at: H(11, 20), who: "시스템", part: "낮", caption: "T-202 가 40분 동안 진행 없음 → 세션에 시스템 줄, Inbox 에 ‘재개’", hl: ['#side [data-group="stall"]'],
      ops: [{ op: "add", t: "T-202", e: s202 }, { op: "inbox", t: "T-202", e: "s202" }, { op: "status", t: "T-202", s: "stalled" }], view: { v: "home" } },
    { id: "resume", at: H(11, 22), who: "사람 → T-202", part: "낮", person: true, key: "answer:T-202:s202:0", cue: ['[data-answer="T-202:s202:0"]'], caption: "Inbox 에서 ‘재개’ 를 고름 → T-202 가 50건씩 다시 내려받기 시작", hl: ['[data-count="inbox"]', '#side .side-b'],
      ops: [{ op: "answer", t: "T-202", e: "s202", opt: 0 }, { op: "add", t: "T-202", e: R("x202-resume") }], view: { v: "home" } },
    { id: "add-req", at: H(11, 25), who: "사람 → T-203", part: "낮", person: true, key: "say:T-203", cue: ['[data-composer="T-203"]', '.srow[data-t="T-203"]', '#act [data-side="sessions"]'], draft: "차트에 Tesla 도 넣어 줘", caption: "세션 보기에서 T-203 을 열고 “차트에 Tesla 도” 를 씀 → 그 Ticket 의 Executor 가 받고 brief 에 더함", hl: ['.composer'],
      ops: [{ op: "say", t: "T-203", text: "차트에 Tesla 도 넣어 줘" },
        { op: "add", t: "T-203", e: { k: "exec", at: H(11, 26), text: "알겠습니다. 업체 비교 차트에 Tesla (Optimus) 를 넣습니다. 이 세션에서 받은 요청이라 brief 에 더해 두었습니다." } }], view: { v: "sess", t: "T-203" } },
    { id: "files-view", at: H(11, 40), who: "사람", part: "낮", person: true, key: "side:files", cue: ['#act [data-side="files"]'], caption: "활동 막대의 파일을 누름 → 사이드바가 파일 보기로 (지금 보던 T-203 의 작업 폴더)", hl: ['#side .files'],
      ops: [], view: { v: "side", view: "files" } },
    { id: "files-ws", at: H(11, 41), who: "사람", part: "낮", person: true, key: "files:ws:sim-lab", cue: ["#files-ws"], caption: "작업공간을 sim-lab 으로 → 돌고 있는 Ticket 이 없는 저장소의 main 트리", hl: ['#side .ftree'],
      ops: [], view: { v: "files", ws: "sim-lab" } },
    { id: "files-open", at: H(11, 42), who: "사람", part: "낮", person: true, key: "fopen:sim-lab:src/sim/integrator.py", cue: ['.ft-row[data-path="src/sim/integrator.py"]'], caption: "src/sim/integrator.py 를 엶 → 본문에 코드 탭 (main · 읽기 전용, 아래에 이 파일로 묻는 칸)", hl: ['[data-view="file"]'],
      ops: [], view: { v: "file", ws: "sim-lab", path: "src/sim/integrator.py" } },
    { id: "files-ask", at: H(11, 43), who: "사람 → Main", part: "낮", person: true, key: "ask:sim-lab", cue: ['[data-ask="sim-lab"]'], draft: "이 함수 고쳐 줘", caption: "파일 탭 아래에 “이 함수 고쳐 줘” → Ticket 이 없는 곳이라 Main 이 받아 T-206 을 sim-lab 에 만듦", hl: [".ask-sent", '#status [data-seg="running"]'],
      ops: [{ op: "you-main", text: "이 함수 고쳐 줘", ctx: "sim-lab · src/sim/integrator.py · step() 14–24행", file: { ws: "sim-lab", path: "src/sim/integrator.py" }, tickets: ["T-206"] }, { op: "new", id: "T-206" },
        { op: "main", m: { k: "text", at: H(11, 43), text: "T-206 을 sim-lab 에 만들었습니다 (.worktrees/T-206 · node): step() 이 에너지를 더하는 것을 재현하고 고칩니다.", tickets: ["T-206"] } }],
      view: { v: "file", ws: "sim-lab", path: "src/sim/integrator.py" } },
    { id: "human-block", at: H(11, 50), who: "T-206", part: "낮", caption: "T-206 이 사람만 할 수 있는 첫 로그인에서 멈춤 → 세션에 할 일, Inbox 에 ‘사람 단계’", hl: ['.ib[data-t="T-206"]'],
      ops: [{ op: "add", t: "T-206", e: b206 }, { op: "inbox", t: "T-206", e: "b206" }, { op: "status", t: "T-206", s: "blocked" }], view: { v: "home" } },
    { id: "human-term", at: H(11, 52), who: "사람", part: "낮", person: true, key: "term:T-206", cue: ['[data-act="term"][data-t="T-206"]'], caption: "‘터미널 열기 (node)’ 를 누름 → 아래 패널에 node 의 터미널, 명령이 입력돼 있음 (Enter 는 사람이)", hl: ["#panel .term"],
      ops: [{ op: "term", t: "T-206", cmd: "hf auth login" }] },
    { id: "human-done", at: H(11, 55), who: "사람 → T-206", part: "낮", person: true, key: "answer:T-206:b206:1", cue: ['[data-answer="T-206:b206:1"]'], caption: "로그인한 뒤 ‘했습니다 · 이어서’ → T-206 이 다시 실행 중, 데이터를 받음", hl: ['#status [data-seg="running"]'],
      ops: [{ op: "answer", t: "T-206", e: "b206", opt: 1 }, { op: "add", t: "T-206", e: { k: "exec", at: H(11, 56), text: "로그인을 확인했습니다. datasets/contact-v2 (1.2 GB) 를 받고 재현 테스트를 돌립니다." } }] },
    { id: "bench-cmd", at: H(12, 0), who: "사람 → Main", part: "점심", person: true, key: "main", cue: ["#main-in", '#title [data-act="mainside"]'], caption: "⑤ “벤치 A, B, C 순서대로 돌려” → Main 이 Ticket 셋을 bench 에 줄 세움 (A 실행, B · C 기다림)", hl: ['#status [data-seg="queue"]'],
      ops: [{ op: "you-main", text: "벤치 A, B, C 순서대로 돌려", tickets: ["T-207", "T-208", "T-209"] }, { op: "new", id: "T-207" }, { op: "new", id: "T-208" }, { op: "new", id: "T-209" },
        { op: "queue", res: "bench", order: ["T-207", "T-208", "T-209"] }] },
    { id: "bench-chain", at: H(12, 1), who: "Main", part: "점심", caption: "줄 세운 것을 show-me 보고로 알림 → 상태 막대에 ‘bench 1/3’ 칸", hl: ['#status [data-seg="queue"]', '.rep[data-entry="m-bench"]'],
      ops: [{ op: "main", m: mBench }] },
    { id: "bench-queue", at: H(12, 2), who: "사람", part: "점심", person: true, key: "status:queue", cue: ['#status [data-seg="queue"]'], caption: "‘bench 1/3’ 을 누름 → 아래 패널의 Queue 탭: bench ▕ A 실행 │ B (A 다음) │ C (B 다음)", hl: ['#panel .qres'],
      ops: [], view: { v: "panel", tab: "queue" } },
    { id: "bench-fail", at: H(12, 40), who: "T-207 → Main", part: "점심", caption: "A 가 GPU 메모리 부족으로 실패 → bench 는 비지만 Main 이 멈추고 Inbox 맨 위에 “B 계속 / 멈춤” 을 물음", hl: ['#side [data-group="main"]', '.qitem[data-t="T-207"]'],
      ops: [{ op: "add", t: "T-207", e: { k: "sys", at: H(12, 40), text: "끝남 · 실패 · torch.OutOfMemoryError: CUDA out of memory (batch 64) · 40분" } }, { op: "status", t: "T-207", s: "ended", fail: true },
        { op: "qpause", res: "bench" }, { op: "main", m: mBenchFail }, { op: "inbox", t: "main", e: "m-bench-fail" }], view: { v: "home" } },
    { id: "bench-reorder", at: H(12, 45), who: "사람", part: "점심", person: true, key: "qorder:bench:T-209,T-208", cue: ['.qitem[data-t="T-209"] .qgrip'], caption: "Queue 에서 C 를 끌어 B 앞에 놓음 → C (A 다음), B (C 다음)", hl: ['.qitem[data-t="T-209"]'],
      ops: [{ op: "qorder", res: "bench", waiting: ["T-209", "T-208"] }] },
    { id: "bench-continue", at: H(12, 46), who: "사람 → Main", part: "점심", person: true, key: "answer:main:m-bench-fail:0", cue: ['[data-answer="main:m-bench-fail:0"]'], caption: "Inbox 에서 ‘계속’ → bench 가 비어 있어 대기열의 다음 차례 C 가 바로 시작", hl: ['.qitem[data-t="T-209"]', '#status [data-seg="queue"]'],
      ops: [{ op: "answer", t: "main", e: "m-bench-fail", opt: 0 }, { op: "qgo", res: "bench" },
        { op: "main", m: { k: "text", at: H(12, 46), text: "계속합니다. bench 가 비어 있어 대기열 순서대로 C (T-209) 를 시작했습니다. B (T-208) 는 C 다음입니다.", tickets: ["T-209"] } }] },
    { id: "bench-next", at: H(13, 20), who: "시스템", part: "점심", caption: "C 가 통과하고 끝남 → bench 가 비자 B 가 저절로 시작. 기다리는 것이 없어 bench 칸은 사라지고 ‘사용량 84%’ 칸이 나타남", hl: ['.qitem[data-t="T-208"]', '#status [data-seg="usage"]'],
      ops: [{ op: "add", t: "T-209", e: { k: "sys", at: H(13, 20), text: "끝남 · 통과 · p95 96 ms · 34분 · bench/out/c.json" } }, { op: "status", t: "T-209", s: "ended" },
        { op: "qadvance", res: "bench" }, { op: "usage", v: 84 }] },
    { id: "bench-done", at: H(13, 55), who: "Main", part: "점심", caption: "B 도 통과 → Main 이 셋을 한 보고로 묶고 (A ✗ · C ✓ · B ✓) A 를 다시 돌릴지 물음", hl: ['#side [data-group="main"]'],
      ops: [{ op: "add", t: "T-208", e: { k: "sys", at: H(13, 55), text: "끝남 · 통과 · p95 104 ms · 35분 · bench/out/b.json" } }, { op: "status", t: "T-208", s: "ended" },
        { op: "main", m: mBenchSum }, { op: "inbox", t: "main", e: "m-bench-sum" }], view: { v: "home" } },
    { id: "bench-accept", at: H(13, 57), who: "사람 → Main", part: "점심", person: true, key: "answer:main:m-bench-sum:1", cue: ['[data-answer="main:m-bench-sum:1"]'], caption: "‘이대로 받기’ 를 고름 → Inbox 가 비고 bench 대기열이 정리됨", hl: ['#panel .pbody'],
      ops: [{ op: "answer", t: "main", e: "m-bench-sum", opt: 1 }, { op: "qclear", res: "bench" }], view: { v: "home" } },
    { id: "bug-ready", at: H(14, 10), who: "T-201", part: "끝", caption: "T-201 이 Ready 를 냄 (그 사이 13:30 T-202 는 Main 의 답으로 끝남) → Inbox 에 승인", hl: ['#side [data-group="ready"]'],
      ops: [{ op: "add", t: "T-202", e: r202 }, { op: "behalf", t: "T-202", e: "r202", opt: 0, at: H(13, 32), why: "T-203 이 쓰는 것은 관련 자료뿐이고, 되살리기는 언제든 할 수 있어서" },
        { op: "add", t: "T-201", e: R("x201-fix") },
        { op: "add", t: "T-201", e: r201r }, { op: "inbox", t: "T-201", e: "r201r" }], view: { v: "home" } },
    { id: "open-diff", at: H(14, 15), who: "사람", part: "끝", person: true, key: "pane:T-201:diff", cue: ['[data-act="pane"][data-kind="diff"][data-e="r201r"]', '.ib[data-t="T-201"]'], caption: "Ready 의 ‘diff 열기’ 를 누름 → T-201 탭 안이 세션 | diff 두 칸으로 자동 타일", hl: ['#tiles .pane[data-kind="diff"]'],
      ops: [{ op: "pane", t: "T-201", kind: "diff" }], view: { v: "sess", t: "T-201", to: "r201r" } },
    { id: "approve", at: H(14, 20), who: "사람 → T-201", part: "끝", person: true, key: "answer:T-201:r201r:0", cue: ['[data-answer="T-201:r201r:0"]'], caption: "diff 를 보고 보고 안에서 승인 → T-201 끝남, 브랜치가 머지를 기다림", hl: ['.composer.ended'],
      ops: [{ op: "answer", t: "T-201", e: "r201r", opt: 0 }], view: { v: "sess", t: "T-201" } },
    { id: "research-result", at: H(15, 30), who: "T-203", part: "끝", caption: "4,800 단어 보고서와 업체 표를 냄 → Inbox 에 결과 (그 사이 사용량 창이 비어 사용량 칸도 사라짐)", hl: ['#side [data-group="ready"]'],
      ops: [{ op: "add", t: "T-203", e: R("x203-data") },
        { op: "add", t: "T-203", e: R("x203-write") },
        { op: "add", t: "T-203", e: r203r }, { op: "inbox", t: "T-203", e: "r203r" }, { op: "usage", v: 22 }], view: { v: "home" } },
    { id: "open-result", at: H(15, 31), who: "사람", part: "끝", person: true, key: "open:T-203", cue: ['.ib[data-t="T-203"]'], caption: "Inbox 의 결과를 누름 → T-203 세션이 그 보고 위치에서 열림", hl: ['.rep[data-entry="r203r"]'],
      ops: [], view: { v: "sess", t: "T-203", to: "r203r" } },
    { id: "open-md", at: H(15, 32), who: "사람", part: "끝", person: true, key: "file:T-203:robotics-structure.md", cue: ['[data-act="openfile"][data-file="robotics-structure.md"]'], caption: "robotics-structure.md 칩을 누름 → 옆에 문서 칸이 렌더로 열림", hl: ['.pane[data-kind="md"]'],
      ops: [{ op: "file", t: "T-203", file: "robotics-structure.md" }], view: { v: "sess", t: "T-203" } },
    { id: "md-source", at: H(15, 33), who: "사람", part: "끝", person: true, key: "mdmode", cue: ['[data-act="mdmode"][data-mode="source"]'], caption: "문서 칸의 ‘원본’ 을 누름 → 같은 파일이 Markdown 소스로 바뀜 (되돌리기 자유)", hl: ['.pane[data-kind="md"]'],
      ops: [{ op: "mdmode", t: "T-203", file: "robotics-structure.md", mode: "source" }], view: { v: "sess", t: "T-203" } },
    { id: "open-html", at: H(15, 34), who: "사람", part: "끝", person: true, key: "file:T-203:robotics-structure.html", cue: ['[data-act="openfile"][data-file="robotics-structure.html"]'], caption: "robotics-structure.html 칩을 누름 → 옆에 미리보기 칸이 sandbox 로 열림", hl: ['.pane[data-kind="html"]'],
      ops: [{ op: "file", t: "T-203", file: "robotics-structure.html" }], view: { v: "sess", t: "T-203" } },
    { id: "charts-please", at: H(15, 35), who: "사람 → T-203", part: "끝", person: true, key: "say:T-203", cue: ['[data-composer="T-203"]'], draft: "글이 너무 많아, 차트로 바꿔 줘", caption: "“글이 너무 많아, 차트로 바꿔 줘” 를 씀 → Executor 가 이어받고 칸은 그대로 열려 있음", hl: ['.composer'],
      ops: [{ op: "say", t: "T-203", text: "글이 너무 많아, 차트로 바꿔 줘" },
        { op: "add", t: "T-203", e: { k: "exec", at: H(15, 36), text: "알겠습니다. 장마다 차트 하나와 세 줄 요약으로 바꿉니다: 시장 규모(막대), 업체 비교(점, Tesla 포함), 공급망(흐름도)." } }], view: { v: "sess", t: "T-203", to: "r203r" } },
    { id: "evening", at: H(19, 30), who: "—", part: "저녁", caption: "저녁에 돌아옴 → Inbox 에 Main 의 분할 질문 하나와 Ready 둘 (T-203 · T-204)", hl: ['#side [data-group="main"]', '[data-count="inbox"]'],
      ops: [{ op: "main", m: mSplit }, { op: "inbox", t: "main", e: "m-split" },
        { op: "add", t: "T-203", e: R("x203-charts") },
        { op: "add", t: "T-203", e: r203c }, { op: "inbox", t: "T-203", e: "r203c" },
        { op: "add", t: "T-204", e: R("x204-draw") },
        { op: "add", t: "T-204", e: R("x204-html") },
        { op: "add", t: "T-204", e: r204 }, { op: "inbox", t: "T-204", e: "r204" }], view: { v: "home" } },
    { id: "split", at: H(19, 31), who: "사람 → Main", part: "저녁", person: true, key: "answer:main:m-split:0", cue: ['[data-answer="main:m-split:0"]'], caption: "‘새 Ticket 으로 나눔 (T-205 · khu-xai)’ 을 고름 → T-205 가 khu-xai 에 실행 중으로 생김", hl: ['#status [data-seg="running"]', '[data-count="inbox"]'],
      ops: [{ op: "answer", t: "main", e: "m-split", opt: 0 }, { op: "new", id: "T-205" },
        { op: "main", m: { k: "text", at: H(19, 31), text: "T-205 를 만들었습니다 (khu-xai · .worktrees/T-205): visual.html 의 축 이름만 고칩니다. T-204 는 보고서로 끝내고 브랜치는 그대로 두었습니다.", tickets: ["T-205"] } }], view: { v: "home" } },
    { id: "evening-open", at: H(19, 32), who: "사람", part: "저녁", person: true, key: "open:T-203", cue: ['.ib[data-t="T-203"]', '.srow[data-t="T-203"]'], caption: "T-203 을 엶 → ‘여기부터 안 읽음’ 선이 차트 보고 바로 위에", hl: ['[data-divider]'],
      ops: [], view: { v: "sess", t: "T-203" } },
    { id: "open-charts", at: H(19, 33), who: "사람", part: "저녁", person: true, key: "file:T-203:charts.html", cue: ['[data-act="openfile"][data-file="charts.html"]'], caption: "charts.html 칩을 누름 → 차트 다섯이 미리보기 칸에 뜸", hl: ['.pane[data-kind="html"]'],
      ops: [{ op: "file", t: "T-203", file: "charts.html" }], view: { v: "sess", t: "T-203" } },
    { id: "search", at: H(19, 35), who: "사람", part: "저녁", person: true, key: "search:visual.html", cue: ["#sq", '#title [data-act="search"]'], caption: "제목 막대의 검색에 “visual.html” 을 침 → 어제 T-188 과 오늘 T-204 가 잡힘", hl: ['.preview', '.res'],
      ops: [], view: { v: "search", q: "visual.html", sel: "T-188" } },
    { id: "search-open", at: H(19, 36), who: "사람", part: "저녁", person: true, key: "open:T-188", cue: ['.preview [data-act="open"][data-t="T-188"]'], caption: "찾은 위치에서 엶 → T-188 세션이 그 보고에서 읽기 전용으로 열림", hl: ['.rep[data-entry="r188"]'],
      ops: [], view: { v: "sess", t: "T-188", to: "r188" } },
    { id: "sched-cmd", at: H(19, 40), who: "사람 → Main", part: "저녁", person: true, key: "main", cue: ["#main-in", '#title [data-act="mainside"]'], caption: "⑥ “내일 아침 9시에 D 돌려” → Main 이 내일 09:00 에 예약, 상태 막대에 ‘내일 09:00 bench D’ 칸", hl: ['#status [data-seg="sched"]'],
      ops: [{ op: "you-main", text: "내일 아침 9시에 D 돌려", tickets: [] },
        { op: "sched", s: { id: "s-d", kind: "once", what: "bench D · sim-lab (bench/configs/d.yaml)", short: "bench D", at: H(9, 0) + 1440, by: "사람이 19:40 에 Main 에게" } },
        { op: "main", m: { k: "text", at: H(19, 40), text: "내일(일) 09:00 에 sim-lab 에서 bench D 를 시작하도록 예약했습니다. 그때 bench 가 쓰이고 있으면 대기열 맨 뒤에 섭니다." } }] },
    { id: "sched-open", at: H(19, 41), who: "사람", part: "저녁", person: true, key: "status:sched", cue: ['#status [data-seg="sched"]'], caption: "그 칸을 누름 → 사이드바가 일정 · 감시 보기로: 내일 한 번, 되풀이 둘, 감시 둘", hl: ['#side [data-sched="s-d"]'],
      ops: [], view: { v: "side", view: "sched" } },
  ];

  // ---------------------------------------------------------------- pane content
  const diffs = {
    "T-201": {
      "packages/host/src/upload/retry.ts": { add: 14, del: 6, hunks: [{ head: "@@ -1,18 +1,22 @@", lines: [
        ["+", 'import { sleep } from "../clock.js";'], ["+", 'import type { PartState } from "./multipart.js";'], [" ", ""],
        ["-", "export const MAX_RETRIES = 10;"], ["+", "export const MAX_RETRIES = {retry};"], ["+", "const BASE_DELAY_MS = 200;"], [" ", ""],
        ["-", "export async function retry<T>(send: () => Promise<T>): Promise<T> {"], ["-", "  let attempt = 0;"],
        ["+", "// Counts retries per part, not per call: a part that keeps failing gives up after MAX_RETRIES."],
        ["+", "export async function retry<T>(state: PartState, send: () => Promise<T>): Promise<T> {"],
        [" ", "  for (;;) {"], [" ", "    try {"], [" ", "      return await send();"], [" ", "    } catch (err) {"],
        ["-", "      if (!isRetryable(err) || attempt >= MAX_RETRIES) throw err;"], ["-", "      attempt += 1;"],
        ["+", "      if (!isRetryable(err) || state.attempts >= MAX_RETRIES) throw err;"],
        ["+", "      await sleep(BASE_DELAY_MS * 2 ** state.attempts);"], ["+", "      state.attempts += 1;"],
        [" ", "    }"], [" ", "  }"], [" ", "}"]] }] },
      "packages/host/src/upload/multipart.ts": { add: 3, del: 2, hunks: [{ head: "@@ -41,9 +41,10 @@ export async function uploadPart", lines: [
        [" ", "  const part = state.parts[n];"], ["-", "  // retry() counts on its own"], ["-", "  return retry(() => s3.putPart(n, part.body));"],
        ["+", "  // The count lives in the part state, so a resend does not start it again."], ["+", "  part.attempts ??= 0;"],
        ["+", "  return retry(part, () => s3.putPart(n, part.body));"], [" ", "}"]] }] },
      "packages/host/test/upload.retry.test.ts": { add: 38, del: 0, hunks: [{ head: "@@ -0,0 +1,38 @@", lines: [
        ["+", 'import { test } from "node:test";'], ["+", 'import { fakeS3 } from "./fake-s3.js";'], ["+", ""],
        ["+", 'test("retries a 503 part with backoff", async (t) => {'], ["+", "  const s3 = fakeS3({ failPart: 3, status: 503, times: 2 });"],
        ["+", "  const took = await timed(() => uploadFile(\"big.bin\", { s3 }));"], ["+", "  t.assert.ok(took >= 600);"], ["+", "});"]] }] },
      "CHANGELOG.md": { add: 1, del: 0, hunks: [{ head: "@@ -3,6 +3,7 @@ ## Unreleased", lines: [
        [" ", "## Unreleased"], ["+", "- An upload part that gets 503 now waits before it retries and gives up after {retry} retries, naming the part."]] }] },
    },
    "T-204": {
      "reports/road-leak-flow.html": { add: 212, del: 0, hunks: [{ head: "@@ -0,0 +1,212 @@", lines: [
        ["+", "<!doctype html>"], ["+", '<html lang="ko">'], ["+", "<title>road-leak 실험 흐름</title>"],
        ["+", "<!-- 색과 축: T-188 visual.html 과 같은 palette.json -->"], ["+", '<svg viewBox="0 0 960 180" role="img" aria-label="실험 흐름">…</svg>']] }] },
      "notebooks/road_leak.ipynb": { add: 1, del: 1, hunks: [{ head: "@@ -212,7 +212,7 @@  cell 14", lines: [
        [" ", '    "fig, ax = plt.subplots()",'], ["-", '    "ax.set_xlabel(\\"leak_rate\\")",'], ["+", '    "ax.set_xlabel(\\"leak rate (%)\\")",']] }] },
    },
  };
  const code = {
    "packages/host/src/upload/retry.ts": [
      'import { sleep } from "../clock.js";', 'import type { PartState } from "./multipart.js";', "",
      "export const MAX_RETRIES = {retry};", "const BASE_DELAY_MS = 200;", "",
      "// Counts retries per part, not per call: a part that keeps failing gives up after MAX_RETRIES.",
      "export async function retry<T>(state: PartState, send: () => Promise<T>): Promise<T> {",
      "  for (;;) {", "    try {", "      return await send();", "    } catch (err) {",
      "      if (!isRetryable(err) || state.attempts >= MAX_RETRIES) throw err;",
      "      await sleep(BASE_DELAY_MS * 2 ** state.attempts);", "      state.attempts += 1;", "    }", "  }", "}", ""],
    "tests/test_integrator.py": [
      '"""step() must not add energy: a free spring keeps its energy within 1% over 1000 ticks."""',
      "import numpy as np",
      "",
      "from sim.integrator import State, energy, run",
      "",
      "",
      "def test_energy_bounded():",
      "    k, mass = 4.0, 1.0",
      "    forces = lambda q: -k * q",
      "    potential = lambda q: 0.5 * k * float(np.sum(q ** 2))",
      "    s0 = State(q=np.array([[1.0, 0.0, 0.0]]), v=np.zeros((1, 3)))",
      "    s1 = run(s0, forces, mass, ticks=1000)",
      "    assert energy(s1, potential, mass) <= 1.01 * energy(s0, potential, mass)", ""],
  };

  // ---------------------------------------------------------------- repositories (the Files view's main trees)
  // A path maps to its lines on main, to { from: Ticket } when an ended Ticket's file was merged, or to null
  // (the app writes a stand-in).
  const repo = {
    pivot: {
      "README.md": ["# pivot", "", "One Main conversation; one Ticket per piece of work, each run by an Executor.", "", "- `packages/host` — the host process, upload and Ticket store", "- `docs/architecture/overview.md` — how the parts fit"],
      "GLOSSARY.md": null, "CHANGELOG.md": null, "package.json": null, "docs/architecture/overview.md": null,
      "packages/host/src/upload/retry.ts": [
        "export const MAX_RETRIES = 10;", "",
        "export async function retry<T>(send: () => Promise<T>): Promise<T> {",
        "  let attempt = 0;", "  for (;;) {", "    try {", "      return await send();", "    } catch (err) {",
        "      if (!isRetryable(err) || attempt >= MAX_RETRIES) throw err;", "      attempt += 1;", "    }", "  }", "}", ""],
      "packages/host/src/upload/multipart.ts": null, "packages/host/src/clock.ts": null, "packages/host/test/fake-s3.ts": null,
    },
    "khu-xai": {
      "README.md": null, "palette.json": null, "data/README.md": null,
      "notebooks/road_leak.ipynb": null, "notebooks/shap_summary.ipynb": null,
      "reports/visual.html": { from: "T-188" },
    },
    "sim-lab": {
      "README.md": ["# sim-lab", "", "Contact-rich rigid-body simulation for robot-arm experiments.", "", "## Layout", "",
        "- `src/sim/` — the integrator and the contact solver", "- `bench/` — benchmarks, one GPU at a time (`python bench/run_bench.py --config bench/configs/a.yaml`)",
        "- `tests/` — pytest", "", "## Bench", "", "The bench uses node's one GPU and runs one config at a time. Results go to `bench/out/<name>.json`;",
        "a config passes when its p95 tick time is under `target_p95_ms`."],
      "pyproject.toml": null, "src/sim/__init__.py": null,
      "src/sim/integrator.py": [
        '"""Time integration for sim-lab rigid bodies."""', "from dataclasses import dataclass", "", "import numpy as np", "",
        "from .contact import resolve_contacts", "", "", "@dataclass", "class State:",
        "    q: np.ndarray  # positions, (n, 3)", "    v: np.ndarray  # velocities, (n, 3)", "",
        "def step(state: State, forces, mass: float, dt: float = 0.01) -> State:",
        '    """Advance the bodies one tick of dt seconds.', "",
        "    Explicit Euler: the position moves with the old velocity, then the", "    velocity takes the force. Contacts are resolved last.", '    """',
        "    a = forces(state.q) / mass", "    q = state.q + dt * state.v", "    v = state.v + dt * a", "    q, v = resolve_contacts(q, v)",
        "    return State(q=q, v=v)", "", "",
        "def energy(state: State, potential, mass: float) -> float:", '    """Kinetic plus potential energy, for the bounded-energy test."""',
        "    kinetic = 0.5 * mass * float(np.sum(state.v ** 2))", "    return kinetic + float(potential(state.q))", "", "",
        "def run(state: State, forces, mass: float, ticks: int, dt: float = 0.01) -> State:",
        "    for _ in range(ticks):", "        state = step(state, forces, mass, dt)", "    return state", ""],
      "src/sim/contact.py": null, "tests/test_contact.py": null,
      "bench/run_bench.py": null,
      "bench/configs/a.yaml": ["name: A · contact-heavy scenes", "scenes: 200", "batch: 64", "contacts: dense", "target_p95_ms: 120"],
      "bench/configs/b.yaml": ["name: B · long trajectories", "trajectories: 40", "ticks: 5000", "batch: 16", "target_p95_ms: 120"],
      "bench/configs/c.yaml": ["name: C · 12-axis arm", "scenes: 120", "dof: 12", "batch: 32", "target_p95_ms: 120"],
      "docs/design.md": ["# sim-lab design", "", "## Integrator", "", "One `step()` per tick. Today it is explicit Euler, which is simple and adds a little",
        "energy every tick; long runs drift.", "", "## Contacts", "", "Penalty contacts, resolved after the integration step.", "", "| part | file | tested by |", "|---|---|---|",
        "| integrator | `src/sim/integrator.py` | (none yet) |", "| contacts | `src/sim/contact.py` | `tests/test_contact.py` |"],
      "assets/trajectory.svg": ['<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 480 240"><rect width="480" height="240" fill="#fff"/>',
        '<text x="16" y="24" font-family="sans-serif" font-size="13" fill="#18181b">energy over 1000 ticks (dt = 0.01)</text>',
        '<line x1="40" y1="210" x2="460" y2="210" stroke="#a1a1aa"/><line x1="40" y1="40" x2="40" y2="210" stroke="#a1a1aa"/>',
        '<path d="M40 150 L460 150" stroke="#18181b" stroke-dasharray="4 3" fill="none"/>',
        '<path d="M40 150 C 140 148, 240 135, 340 110 S 440 70, 460 60" fill="none" stroke="#d92d32" stroke-width="2"/>',
        '<text x="350" y="54" font-family="sans-serif" font-size="11" fill="#d92d32">explicit Euler</text>',
        '<text x="400" y="166" font-family="sans-serif" font-size="11" fill="#18181b">exact</text></svg>'],
    },
  };
  // Where a file tab's ask points when the person has a function in view.
  const repoCtx = { "sim-lab:src/sim/integrator.py": { from: 14, to: 24, label: "step() 14–24행" } };

  // ---------------------------------------------------------------- hosts, resources, schedules, checks, logs
  const hosts = [
    { id: "central", where: "이 Mac · Main 과 Recents", load: [0.42, 0.18], mem: 34 },
    { id: "node", where: "연구실 Linux · bench GPU 1장", load: [0.61, 0.9], mem: 47 },
  ];
  const drops = [
    { host: "node", from: Y(23, 10), to: Y(23, 14), why: "Wi-Fi 끊김 · 그때 돌던 Ticket 없음" },
    { host: "node", from: Y(3, 2, 3), to: Y(3, 40, 3), why: "재부팅 (커널 업데이트)" },
  ];
  const resources = { bench: { host: "node", note: "GPU 1장 · 한 번에 하나" } };
  const schedules = [
    { id: "s-dep", kind: "repeat", what: "의존성 보안 점검 · pivot", rule: "매주 월 07:30", next: H(7, 30) + 2 * 1440, last: { at: H(7, 30) - 5 * 1440, ok: true, text: "취약점 0" } },
    { id: "s-digest", kind: "repeat", what: "하루 요약을 Main 대화에", rule: "매일 22:00", next: H(22, 0), last: { at: Y(22, 0), ok: true, text: "Ticket 4 · 결정 3" } },
  ];
  const watches = [
    { id: "w-ci", what: "pivot main 의 CI", how: "GitHub Actions · 10분마다", every: 10, last: "통과" },
    { id: "w-data", what: "khu-xai data/raw 의 새 run", how: "파일 감시 · central · 30분마다", every: 30, last: "새것 없음" },
  ];
  // A Ticket's done check that fails from `from` until `until` (null: still failing at the end of the day).
  const checks = [
    { t: "T-201", cmd: "npm test -- upload.retry", from: H(10, 38), until: H(13, 58), out: "✗ retries a 503 part with backoff · 30 sends in 11 ms" },
    { t: "T-206", cmd: "pytest tests/test_integrator.py", from: H(11, 45), until: null, out: "✗ test_energy_bounded · E(1000) = 1.31 × E(0)" },
    { t: "T-207", cmd: "python bench/run_bench.py --config bench/configs/a.yaml", from: H(12, 40), until: null, out: "✗ exit 1 · CUDA out of memory (batch 64)" },
  ];
  const bootLogs = [
    { at: H(8, 58), host: "central", text: "pivot-host 시작 · Main 듣는 중" },
    { at: H(8, 58), host: "node", text: "연결됨 · GPU 1장 (bench)" },
  ];

  window.PV12 = {
    T0: H(9, 0), workspaces, past, fresh, steps, diffs, code, vars: { retry: "3", worst: "1.4 s", delays: "200 · 400 · 800 ms" },
    repo, repoCtx, hosts, drops, resources, schedules, watches, checks, bootLogs, usage0: 31, usageWarn: 80,
  };
})();
