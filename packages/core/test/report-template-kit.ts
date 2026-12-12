// Synthetic examples for template contract tests and local console review, not product measurements. Each is a Report
// body in the order its template asks for: prose, the picture that carries the claim, and the verification.
export const reportTemplateExamples = {
  code: {
    text: "Example: added export validation so empty archives fail early. This is a synthetic example; no real surface was used and the run below is fixture output.\nchecks: pass ([CI](https://example.org/ci/42))\n[#42 Validate archive exports](https://example.org/pull/42): an empty archive now fails before anything is written; open, merge approval remains.",
    body: [
      { kind: "markdown", text: "Scope: archive exports only. Validate at the boundary; the writer receives plain values." },
      {
        kind: "picture",
        picture: {
          type: "structure",
          nodes: [
            { id: "caller", label: "Caller" },
            { id: "validator", label: "Validator" },
            { id: "writer", label: "Writer" },
          ],
          edges: [
            { from: "caller", to: "validator", label: "export request" },
            { from: "validator", to: "writer", label: "validated entries" },
          ],
        },
      },
      { kind: "markdown", text: "The request is checked before anything reaches the writer, so an empty archive stops at the boundary." },
      { kind: "changed", lines: ["+ Validate exports to prevent empty archives"], files: ["src/export.ts", "test/export.test.ts"] },
      { kind: "commands", items: [{ command: "pivot export archive.zip", output: ["Example result: refused, archive has no entries"] }] },
    ],
    evidence: "Synthetic run output for layout review; the refusal is this fixture's, not a live export.",
  },
  research: {
    text: "For this illustrative comparison, prefer the queue for burst handling. No sources were checked and the counts are synthetic; benchmark before adoption.",
    body: [
      { kind: "markdown", text: "Question: which dispatch design handles bursts? Method: compare fixture counts, not production traffic. [Source fixture](https://example.org/research)." },
      {
        kind: "picture",
        picture: { type: "chart", variant: "bar", title: "Synthetic completed jobs", categories: ["Direct", "Queue"], series: [{ name: "Jobs", values: [12, 24] }] },
      },
      { kind: "markdown", text: "The queue fixture completes more jobs, which is the whole basis of the recommendation." },
    ],
    evidence: "Synthetic observations. No external research claim or real recommendation is implied.",
  },
  prototype: {
    text: "Example: try the [export prototype](https://example.org/prototype). The two-step flow is built for review, not shipping. Data is synthetic and no real surface was used; the screenshot command below is fixture output.\nchecks: not run",
    body: [
      { kind: "markdown", text: "Scope: validate the export flow. The flow is the hypothesis under review, so the steps and what moves the user forward are the evidence; no before/after screen comparison was made." },
      {
        kind: "picture",
        picture: {
          type: "structure",
          nodes: [
            { id: "select", label: "Select entries" },
            { id: "review", label: "Review selection" },
            { id: "confirm", label: "Confirm export" },
            { id: "archive", label: "Download archive" },
          ],
          edges: [
            { from: "select", to: "review", label: "next" },
            { from: "review", to: "confirm", label: "submit" },
            { from: "confirm", to: "archive", label: "generate" },
          ],
        },
      },
      { kind: "markdown", text: "One step forward, one step back: the review screen is where a person changes the selection before anything is written." },
      { kind: "changed", lines: ["+ Add selection and confirmation screens"], files: ["prototype/export.tsx"] },
      { kind: "commands", items: [{ command: "pnpm playwright screenshot --viewport-size 390,844 http://localhost:5173/export review-390.png", output: ["Example result: review screen captured at 390 px"] }] },
      { kind: "markdown", text: "Synthetic records; download service not built. The screenshot is fixture output at 390 px only; 1440 px and interaction were not captured." },
    ],
    evidence: "Synthetic screenshot for layout review; the download step is not built. The entry link is illustrative, not a deployed prototype.",
  },
  plan: {
    text: "Example: recommend two PRs: define validation first, then connect export. This is a proposal only; implementation and approval remain.",
    body: [
      {
        kind: "markdown",
        text: "Scope: archive exports. Separate validation from caller migration so each PR is reviewable. Each done-when cell is the acceptance gate, which is what a real run shows, not a test.\n\n| Step | Branch | Scope | Depends on | Done when |\n| --- | --- | --- | --- | --- |\n| 1 | validate | Validator | None | Empty export refused |\n| 2 | connect | Export | PR 1 merged | Live export works |",
      },
      { kind: "markdown", text: "No code changes are proposed outside archive exports." },
    ],
    evidence: "Dependencies are illustrative; repository feasibility has not been checked for this example.",
  },
  ops: {
    text: "Example: in this synthetic run the worker moves from stopped to healthy; no live service was used, so the probes below are not real-surface evidence. Restart persistence remains unverified.",
    body: [
      {
        kind: "markdown",
        text: "Scope: one authorized worker. Restart, then probe health and job completion. Rollback: restore prior configuration if probes regress.",
      },
      { kind: "markdown", text: "State change: worker restarted; no files changed." },
      {
        kind: "markdown",
        text: "| Probe | Before | After |\n| --- | --- | --- |\n| Health | Stopped | Healthy |\n| Jobs | Blocked | Completed |",
      },
      {
        kind: "commands",
        items: [
          { command: "worker health", output: ["Example result: healthy"] },
          { command: "worker probe", output: ["Example result: job completed"] },
        ],
      },
      { kind: "markdown", text: "No live service was changed. Restart persistence is outside this example." },
    ],
    evidence: "Synthetic before/after states, not operational evidence from a deployment.",
  },
} as const;
