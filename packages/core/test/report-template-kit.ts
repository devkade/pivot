// Synthetic examples for template contract tests and local console review, not product measurements. Each is a Report
// body written as sections in the order its template asks for: what the reader takes from the section, and the visuals.
export const reportTemplateExamples = {
  code: {
    text: "Example: added export validation so empty archives fail early. This is a synthetic example; no real surface was used and the run below is fixture output.\nchecks: pass ([CI](https://example.org/ci/42))\n[#42 Validate archive exports](https://example.org/pull/42): an empty archive now fails before anything is written; open, merge approval remains.",
    body: [
      {
        title: "요청과 흐름",
        summary: "요청이 쓰기 전에 검증되는 흐름을 그림이 보여 주고, 범위는 보관 파일 내보내기뿐입니다.",
        visuals: [
          {
            kind: "picture",
            picture: {
              type: "pele",
              source: "flowchart LR\nCaller -->|export request| Validator\nValidator -->|validated entries| Writer",
            },
          },
          { kind: "markdown", text: "Scope: archive exports only. Validate at the boundary; the writer receives plain values." },
          { kind: "markdown", text: "The request is checked before anything reaches the writer, so an empty archive stops at the boundary." },
        ],
      },
      { title: "바뀐 것", summary: "검증 함수와 그 테스트 두 경로를 이 변경이 건드렸습니다.", visuals: [{ kind: "changed", lines: ["+ Validate exports to prevent empty archives"], files: ["src/export.ts", "test/export.test.ts"] }] },
      { title: "검증", summary: "내보내기 명령이 빈 보관 파일을 거부한 출력입니다.", visuals: [{ kind: "commands", items: [{ command: "pivot export archive.zip", output: ["Example result: refused, archive has no entries"] }] }] },
    ],
    evidence: "Synthetic run output for layout review; the refusal is this fixture's, not a live export.",
  },
  research: {
    text: "For this illustrative comparison, prefer the queue for burst handling. No sources were checked and the counts are synthetic; benchmark before adoption.",
    body: [
      {
        title: "발견",
        summary: "대기열이 합성 수치에서 더 많은 작업을 끝냈고, 그 비교가 이 권고의 근거 전부입니다.",
        visuals: [
          {
            kind: "picture",
            picture: { type: "chart", variant: "bar", title: "Synthetic completed jobs", categories: ["Direct", "Queue"], series: [{ name: "Jobs", values: [12, 24] }] },
          },
          { kind: "markdown", text: "Question: which dispatch design handles bursts? Method: compare fixture counts, not production traffic. [Source fixture](https://example.org/research)." },
          { kind: "markdown", text: "The queue fixture completes more jobs, which is the whole basis of the recommendation." },
        ],
      },
    ],
    evidence: "Synthetic observations. No external research claim or real recommendation is implied.",
  },
  prototype: {
    text: "Example: try the [export prototype](https://example.org/prototype). The two-step flow is built for review, not shipping. Data is synthetic and no real surface was used; the screenshot command below is fixture output.\nchecks: not run",
    body: [
      {
        title: "흐름",
        summary: "선택에서 확인까지 한 걸음씩 나아가는 흐름을 그림이 보여 주고, 검토 화면에서 선택을 바꿉니다.",
        visuals: [
          {
            kind: "picture",
            picture: {
              type: "pele",
              source: "flowchart LR\nselect[Select entries] -->|next| review[Review selection]\nreview -->|submit| confirm[Confirm export]\nconfirm -->|generate| archive[Download archive]",
            },
          },
          { kind: "markdown", text: "Scope: validate the export flow. The flow is the hypothesis under review, so the steps and what moves the user forward are the evidence; no before/after screen comparison was made." },
          { kind: "markdown", text: "One step forward, one step back: the review screen is where a person changes the selection before anything is written." },
        ],
      },
      { title: "바뀐 것", summary: "선택 화면과 확인 화면을 이 프로토타입이 새로 더했습니다.", visuals: [{ kind: "changed", lines: ["+ Add selection and confirmation screens"], files: ["prototype/export.tsx"] }] },
      { title: "검증", summary: "390 폭 화면을 캡처한 명령이 남긴 합성 출력입니다.", visuals: [{ kind: "commands", items: [{ command: "pnpm playwright screenshot --viewport-size 390,844 http://localhost:5173/export review-390.png", output: ["Example result: review screen captured at 390 px"] }] }] },
      {
        title: "남은 것",
        summary: "합성 기록이고 다운로드 서비스는 아직 없으며 1440 폭과 상호작용은 캡처하지 않았습니다.",
        visuals: [{ kind: "markdown", text: "Synthetic records; download service not built. The screenshot is fixture output at 390 px only; 1440 px and interaction were not captured." }],
      },
    ],
    evidence: "Synthetic screenshot for layout review; the download step is not built. The entry link is illustrative, not a deployed prototype.",
  },
  plan: {
    text: "Example: recommend two PRs: define validation first, then connect export. This is a proposal only; implementation and approval remain.",
    body: [
      {
        title: "계획",
        summary: "검증을 먼저 정의하고 내보내기를 연결하는 두 단계를 표로 적었습니다.",
        visuals: [
          {
            kind: "markdown",
            text: "Scope: archive exports. Separate validation from caller migration so each PR is reviewable. Each done-when cell is the acceptance gate, which is what a real run shows, not a test.\n\n| Step | Branch | Scope | Depends on | Done when |\n| --- | --- | --- | --- | --- |\n| 1 | validate | Validator | None | Empty export refused |\n| 2 | connect | Export | PR 1 merged | Live export works |",
          },
          { kind: "markdown", text: "No code changes are proposed outside archive exports." },
        ],
      },
    ],
    evidence: "Dependencies are illustrative; repository feasibility has not been checked for this example.",
  },
  ops: {
    text: "Example: in this synthetic run the worker moves from stopped to healthy; no live service was used, so the probes below are not real-surface evidence. Restart persistence remains unverified.",
    body: [
      {
        title: "확인한 것",
        summary: "작업자가 멈춤에서 정상으로, 작업이 막힘에서 완료로 옮겨 갔음을 표가 보여 줍니다.",
        visuals: [
          { kind: "markdown", text: "| Probe | Before | After |\n| --- | --- | --- |\n| Health | Stopped | Healthy |\n| Jobs | Blocked | Completed |" },
          { kind: "markdown", text: "Scope: one authorized worker. Restart, then probe health and job completion. Rollback: restore prior configuration if probes regress." },
          { kind: "markdown", text: "State change: worker restarted; no files changed." },
        ],
      },
      {
        title: "검증",
        summary: "두 명령이 정상과 작업 완료를 출력했습니다.",
        visuals: [{
          kind: "commands",
          items: [
            { command: "worker health", output: ["Example result: healthy"] },
            { command: "worker probe", output: ["Example result: job completed"] },
          ],
        }],
      },
      {
        title: "남은 것",
        summary: "실제 서비스는 바꾸지 않았고 재시작 뒤 상태 유지는 이 예제 밖입니다.",
        visuals: [{ kind: "markdown", text: "No live service was changed. Restart persistence is outside this example." }],
      },
    ],
    evidence: "Synthetic before/after states, not operational evidence from a deployment.",
  },
} as const;
