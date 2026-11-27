// Fake data and the agreed scenario for prototype v12. Times are minutes since 00:00 today
// (negative = an earlier day). Everything here is invented; nothing talks to a running Pivot.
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

  // ---------------------------------------------------------------- the scenario
  // person: true marks the person's own action; key is the UI action that performs it
  // (main · mainpage · say:T · answer:T:entry:opt · open:T · pane:T:kind · file:T:path · mdmode · search:q).
  // caption: one line of who did what → what changed, shown in the player strip.
  // hl: selectors marked with class `chg` after the step so the change is findable; cleared next step.
  // Every step goes to its view first (where the person is when its events arrive), then runs its ops.
  const steps = [
    { id: "start", at: H(9, 0), who: "—", part: "아침", caption: "하루가 시작됨 → Inbox 0, 사이드바에 어제까지의 세션 넷", hl: ["#sb-inbox", "#sb-recents"],
      ops: [], view: { v: "home" } },
    { id: "cmd-bug", at: H(9, 2), who: "사람 → Main", part: "아침", person: true, key: "main", cue: ["#main-in"], caption: "① “pivot 업로드 재시도 버그 고쳐 줘” → T-201 이 pivot 에 생기고 파일을 읽기 시작", hl: ['.srow[data-t="T-201"]'],
      ops: [{ op: "you-main", text: "pivot 업로드 재시도 버그 고쳐 줘", tickets: ["T-201"] }, { op: "new", id: "T-201" }] },
    { id: "cmd-research", at: H(9, 3), who: "사람 → Main", part: "아침", person: true, key: "main", cue: ["#main-in"], caption: "② “Optimus 자료 + 산업 구조 조사” → Main 이 둘로 나눠 T-202 · T-203 을 Recents 에", hl: ['.srow[data-t="T-202"]', '.srow[data-t="T-203"]'],
      ops: [{ op: "you-main", text: "Tesla Optimus 자료 모으고 로봇 산업 구조 조사해 줘", tickets: ["T-202", "T-203"] }, { op: "new", id: "T-202" }, { op: "new", id: "T-203" }] },
    { id: "cmd-report", at: H(9, 4), who: "사람 → Main", part: "아침", person: true, key: "main", cue: ["#main-in"], caption: "③ “road-leak 흐름을 HTML 보고서로” → T-204 가 khu-xai 에 생김", hl: ['.srow[data-t="T-204"]'],
      ops: [{ op: "you-main", text: "XAI road-leak 실험 흐름을 HTML 보고서로 써 줘", tickets: ["T-204"] }, { op: "new", id: "T-204" }] },
    { id: "cmd-vague", at: H(9, 5), who: "사람 → Main", part: "아침", person: true, key: "main", cue: ["#main-in"], caption: "④ “아까 그거 적용해 줘” → Main 은 추측하지 않고 Ticket 을 만들지 않음", hl: ['#main .msg-you'],
      ops: [{ op: "you-main", text: "아까 그거 적용해 줘", tickets: [] }] },
    { id: "dispatch", at: H(9, 6), who: "Main", part: "아침", caption: "명령 넷을 show-me 보고로 답하고 ④ 는 후보를 들어 되물음 → 그 질문이 Inbox 맨 위에도 올라옴", hl: ['[data-group="main"]'],
      ops: [{ op: "main", m: dispatch }, { op: "inbox", t: "main", e: "m-dispatch" }], view: { v: "home" } },
    { id: "main-page", at: H(9, 7), who: "사람", part: "아침", person: true, key: "mainpage", cue: ['#sb [data-act="mainpage"]'], caption: "사이드바의 Main 을 누름 → Main 대화가 본문 전체로, 오른쪽 독은 접힘", hl: ['[data-view="main"]'],
      ops: [], view: { v: "main", at: "m-dispatch" } },
    { id: "clarify", at: H(9, 8), who: "사람 → Main", part: "아침", person: true, key: "answer:main:m-dispatch:0", cue: ['[data-answer="main:m-dispatch:0"]'], caption: "‘T-188 visual.html 양식 → T-204’ 를 고름 → Inbox 가 비고 Main 이 T-204 에 전함", hl: ['[data-view="main"] .mlog > :last-child', '.srow[data-t="T-204"]'],
      ops: [{ op: "answer", t: "main", e: "m-dispatch", opt: 0 },
        { op: "main", m: { k: "text", at: H(9, 8), text: "T-204 에 전했습니다: T-188 의 visual.html 색·축 양식을 보고서에 씁니다." } },
        { op: "add", t: "T-204", e: { k: "main", at: H(9, 8), text: "Main 이 전함 · 사람이 09:08 에 고름: T-188 의 visual.html 차트 양식(색·축)을 이 보고서에 적용." } }], view: { v: "main" } },
    { id: "bug-cause", at: H(10, 40), who: "T-201", part: "낮", caption: "원인을 시퀀스 그림으로 보고하고 재시도 3 vs 5 를 diff 미리보기로 물음 → Inbox 에 질문 카드", hl: ['[data-group="question"]', '.srow[data-t="T-201"]'],
      ops: [{ op: "add", t: "T-201", e: R("x201-repro") },
        { op: "add", t: "T-201", e: R("x201-fail") },
        { op: "add", t: "T-202", e: R("x202-fetch") },
        { op: "add", t: "T-202", e: R("x202-patents") },
        { op: "add", t: "T-203", e: R("x203-list") },
        { op: "add", t: "T-201", e: r201q }, { op: "inbox", t: "T-201", e: "r201q" }], view: { v: "home" } },
    { id: "behalf", at: H(10, 41), who: "Main", part: "낮", caption: "T-204 의 사소한 질문(CDN vs 인라인 SVG)에 대신 답함 → Main 대화에 점선 줄, Override 가능", hl: ['.behalf', '[data-count="inbox"]'],
      ops: [{ op: "add", t: "T-204", e: a204 }, { op: "behalf", t: "T-204", e: "a204", opt: 0, at: H(10, 41), why: "khu-xai 보고서는 CDN 없이 열려야 한다는 저장소 규칙이 있고, T-188 의 visual.html 도 인라인 SVG 라서" }], view: { v: "home" } },
    { id: "open-inbox", at: H(10, 45), who: "사람", part: "낮", person: true, key: "open:T-201", cue: ['.card[data-t="T-201"]', '.ib[data-t="T-201"]'], caption: "Inbox 카드를 누름 → T-201 세션이 화면 전체로, 그 보고 위치에서 열림", hl: ['.rep[data-entry="r201q"]'],
      ops: [], view: { v: "sess", t: "T-201", to: "r201q" } },
    { id: "pick-3", at: H(10, 46), who: "사람 → T-201", part: "낮", person: true, key: "answer:T-201:r201q:0", cue: ['[data-answer="T-201:r201q:0"]'], caption: "보고 안에서 ‘재시도 3회’ 를 고름 → Inbox 가 비고 Executor 가 고치기 시작", hl: ['.opt.chosen'],
      ops: [{ op: "answer", t: "T-201", e: "r201q", opt: 0 }, { op: "add", t: "T-201", e: { k: "exec", at: H(10, 47), text: "알겠습니다. 상한 3회, 200 ms 부터 두 배로 기다리게 고칩니다." } }], view: { v: "sess", t: "T-201" } },
    { id: "stall", at: H(11, 20), who: "시스템", part: "낮", caption: "T-202 가 40분 동안 진행 없음 → 세션에 시스템 줄, Inbox 에 ‘재개’", hl: ['[data-group="stall"]', '.srow[data-t="T-202"]'],
      ops: [{ op: "add", t: "T-202", e: s202 }, { op: "inbox", t: "T-202", e: "s202" }, { op: "status", t: "T-202", s: "stalled" }], view: { v: "home" } },
    { id: "resume", at: H(11, 22), who: "사람 → T-202", part: "낮", person: true, key: "answer:T-202:s202:0", cue: ['[data-answer="T-202:s202:0"]'], caption: "Inbox 에서 ‘재개’ 를 고름 → T-202 가 50건씩 다시 내려받기 시작", hl: ['.srow[data-t="T-202"]'],
      ops: [{ op: "answer", t: "T-202", e: "s202", opt: 0 }, { op: "add", t: "T-202", e: R("x202-resume") }], view: { v: "home" } },
    { id: "add-req", at: H(11, 25), who: "사람 → T-203", part: "낮", person: true, key: "say:T-203", cue: ['[data-composer="T-203"]', '.srow[data-t="T-203"]'], draft: "차트에 Tesla 도 넣어 줘", caption: "달리는 T-203 세션에 “차트에 Tesla 도” 를 씀 → 그 Ticket 의 Executor 가 받고 brief 에 더함", hl: ['.composer', '.e-you'],
      ops: [{ op: "say", t: "T-203", text: "차트에 Tesla 도 넣어 줘" },
        { op: "add", t: "T-203", e: { k: "exec", at: H(11, 26), text: "알겠습니다. 업체 비교 차트에 Tesla (Optimus) 를 넣습니다. 이 세션에서 받은 요청이라 brief 에 더해 두었습니다." } }], view: { v: "sess", t: "T-203" } },
    { id: "bug-ready", at: H(14, 10), who: "T-201", part: "끝", caption: "T-201 이 Ready 를 냄 (그 사이 13:30 T-202 는 Main 의 답으로 끝남) → Inbox 에 승인 카드", hl: ['[data-group="ready"]', '.srow[data-t="T-202"]'],
      ops: [{ op: "add", t: "T-202", e: r202 }, { op: "behalf", t: "T-202", e: "r202", opt: 0, at: H(13, 32), why: "T-203 이 쓰는 것은 관련 자료뿐이고, 되살리기는 언제든 할 수 있어서" },
        { op: "add", t: "T-201", e: R("x201-fix") },
        { op: "add", t: "T-201", e: r201r }, { op: "inbox", t: "T-201", e: "r201r" }], view: { v: "home" } },
    { id: "open-diff", at: H(14, 15), who: "사람", part: "끝", person: true, key: "pane:T-201:diff", cue: ['[data-act="pane"][data-kind="diff"][data-e="r201r"]', '.card[data-t="T-201"]'], caption: "Ready 의 ‘diff 열기’ 를 누름 → 세션 | diff 두 칸으로 자동 타일", hl: ['#tiles .pane[data-kind="diff"]'],
      ops: [{ op: "pane", t: "T-201", kind: "diff" }], view: { v: "sess", t: "T-201", to: "r201r" } },
    { id: "approve", at: H(14, 20), who: "사람 → T-201", part: "끝", person: true, key: "answer:T-201:r201r:0", cue: ['[data-answer="T-201:r201r:0"]'], caption: "diff 를 보고 보고 안에서 승인 → T-201 끝남, 브랜치가 머지를 기다림", hl: ['.composer.ended', '.srow[data-t="T-201"]'],
      ops: [{ op: "answer", t: "T-201", e: "r201r", opt: 0 }], view: { v: "sess", t: "T-201" } },
    { id: "research-result", at: H(15, 30), who: "T-203", part: "끝", caption: "4,800 단어 보고서와 업체 표를 냄 → Inbox 에 결과 카드", hl: ['[data-group="ready"]'],
      ops: [{ op: "add", t: "T-203", e: R("x203-data") },
        { op: "add", t: "T-203", e: R("x203-write") },
        { op: "add", t: "T-203", e: r203r }, { op: "inbox", t: "T-203", e: "r203r" }], view: { v: "home" } },
    { id: "open-result", at: H(15, 31), who: "사람", part: "끝", person: true, key: "open:T-203", cue: ['.card[data-t="T-203"]', '.srow[data-t="T-203"]'], caption: "결과 카드를 누름 → T-203 세션이 그 보고 위치에서 열림", hl: ['.rep[data-entry="r203r"]'],
      ops: [], view: { v: "sess", t: "T-203", to: "r203r" } },
    { id: "open-md", at: H(15, 32), who: "사람", part: "끝", person: true, key: "file:T-203:robotics-structure.md", cue: ['[data-act="openfile"][data-file="robotics-structure.md"]'], caption: "robotics-structure.md 칩을 누름 → 옆에 문서 패널이 렌더로 열림", hl: ['.pane[data-kind="md"]'],
      ops: [{ op: "file", t: "T-203", file: "robotics-structure.md" }], view: { v: "sess", t: "T-203" } },
    { id: "md-source", at: H(15, 33), who: "사람", part: "끝", person: true, key: "mdmode", cue: ['[data-act="mdmode"][data-mode="source"]'], caption: "문서 패널의 ‘원본’ 을 누름 → 같은 파일이 Markdown 소스로 바뀜 (되돌리기 자유)", hl: ['.pane[data-kind="md"]'],
      ops: [{ op: "mdmode", t: "T-203", file: "robotics-structure.md", mode: "source" }], view: { v: "sess", t: "T-203" } },
    { id: "open-html", at: H(15, 34), who: "사람", part: "끝", person: true, key: "file:T-203:robotics-structure.html", cue: ['[data-act="openfile"][data-file="robotics-structure.html"]'], caption: "robotics-structure.html 칩을 누름 → 옆에 미리보기 패널이 sandbox 로 열림", hl: ['.pane[data-kind="html"]'],
      ops: [{ op: "file", t: "T-203", file: "robotics-structure.html" }], view: { v: "sess", t: "T-203" } },
    { id: "charts-please", at: H(15, 35), who: "사람 → T-203", part: "끝", person: true, key: "say:T-203", cue: ['[data-composer="T-203"]', '.card[data-t="T-203"]'], draft: "글이 너무 많아, 차트로 바꿔 줘", caption: "“글이 너무 많아, 차트로 바꿔 줘” 를 씀 → Executor 가 이어받고 패널은 그대로 열려 있음", hl: ['.composer'],
      ops: [{ op: "say", t: "T-203", text: "글이 너무 많아, 차트로 바꿔 줘" },
        { op: "add", t: "T-203", e: { k: "exec", at: H(15, 36), text: "알겠습니다. 장마다 차트 하나와 세 줄 요약으로 바꿉니다: 시장 규모(막대), 업체 비교(점, Tesla 포함), 공급망(흐름도)." } }], view: { v: "sess", t: "T-203", to: "r203r" } },
    { id: "evening", at: H(19, 30), who: "—", part: "저녁", caption: "저녁에 돌아옴 → Inbox 에 Main 의 분할 질문 하나와 Ready 둘 (T-203 · T-204)", hl: ['[data-group="main"]', '[data-count="inbox"]'],
      ops: [{ op: "main", m: mSplit }, { op: "inbox", t: "main", e: "m-split" },
        { op: "add", t: "T-203", e: R("x203-charts") },
        { op: "add", t: "T-203", e: r203c }, { op: "inbox", t: "T-203", e: "r203c" },
        { op: "add", t: "T-204", e: R("x204-draw") },
        { op: "add", t: "T-204", e: R("x204-html") },
        { op: "add", t: "T-204", e: r204 }, { op: "inbox", t: "T-204", e: "r204" }], view: { v: "home" } },
    { id: "split", at: H(19, 31), who: "사람 → Main", part: "저녁", person: true, key: "answer:main:m-split:0", cue: ['[data-answer="main:m-split:0"]'], caption: "‘새 Ticket 으로 나눔 (T-205 · khu-xai)’ 을 고름 → T-205 가 khu-xai 에 실행 중으로 생김", hl: ['.folder[data-ws="khu-xai"] .srow[data-t="T-205"]', '[data-count="inbox"]'],
      ops: [{ op: "answer", t: "main", e: "m-split", opt: 0 }, { op: "new", id: "T-205" },
        { op: "main", m: { k: "text", at: H(19, 31), text: "T-205 를 만들었습니다 (khu-xai · .worktrees/T-205): visual.html 의 축 이름만 고칩니다. T-204 는 보고서로 끝내고 브랜치는 그대로 두었습니다.", tickets: ["T-205"] } }], view: { v: "home" } },
    { id: "evening-open", at: H(19, 32), who: "사람", part: "저녁", person: true, key: "open:T-203", cue: ['.srow[data-t="T-203"]'], caption: "T-203 을 엶 → ‘여기부터 안 읽음’ 선이 차트 보고 바로 위에", hl: ['[data-divider]'],
      ops: [], view: { v: "sess", t: "T-203" } },
    { id: "open-charts", at: H(19, 33), who: "사람", part: "저녁", person: true, key: "file:T-203:charts.html", cue: ['[data-act="openfile"][data-file="charts.html"]'], caption: "charts.html 칩을 누름 → 차트 다섯이 미리보기 패널에 뜸", hl: ['.pane[data-kind="html"]'],
      ops: [{ op: "file", t: "T-203", file: "charts.html" }], view: { v: "sess", t: "T-203" } },
    { id: "search", at: H(19, 35), who: "사람", part: "저녁", person: true, key: "search:visual.html", cue: ["#sq", '[data-act="search"]'], caption: "세션 검색에 “visual.html” 을 침 → 어제 T-188 과 오늘 T-204 가 잡힘", hl: ['.preview', '.res'],
      ops: [], view: { v: "search", q: "visual.html", sel: "T-188" } },
    { id: "search-open", at: H(19, 36), who: "사람", part: "저녁", person: true, key: "open:T-188", cue: ['.preview [data-act="open"][data-t="T-188"]'], caption: "찾은 위치에서 엶 → T-188 세션이 그 보고에서 읽기 전용으로 열림", hl: ['.rep[data-entry="r188"]'],
      ops: [], view: { v: "sess", t: "T-188", to: "r188" } },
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
  };

  window.PV12 = { T0: H(9, 0), workspaces, past, fresh, steps, diffs, code, vars: { retry: "3", worst: "1.4 s", delays: "200 · 400 · 800 ms" } };
})();
