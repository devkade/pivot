// Synthetic examples for template contract tests and local console review, not product measurements.
export const reportTemplateExamples = {
  code: {
    text: "Example: added export validation so empty archives fail early. Unit checks pass. [PR #42](https://example.org/pull/42) is open; merge approval remains.",
    parts: {
      how: "Scope: archive exports only. Validate at the boundary; the writer receives plain values.",
      changed: { lines: ["+ Validate exports to prevent empty archives"], files: ["src/export.ts", "test/export.test.ts"] },
      picture: { type: "sequence", actors: ["Caller", "Validator", "Writer"], messages: [{ from: "Caller", to: "Validator", label: "Export request" }, { from: "Validator", to: "Writer", label: "Validated entries" }] },
      commands: [{ command: "pnpm test export", output: ["Example result: 8 passed"] }],
    },
    evidence: "Synthetic command output for layout review. Live export not tested.",
  },
  research: {
    text: "For this illustrative comparison, prefer the queue for burst handling. Durability is unverified; benchmark before adoption.",
    parts: {
      how: "Question: which dispatch design handles bursts? Method: compare fixture counts, not production traffic. [Source fixture](https://example.org/research).",
      picture: { type: "chart", variant: "bar", title: "Synthetic completed jobs", categories: ["Direct", "Queue"], series: [{ name: "Jobs", values: [12, 24] }] },
      differences: "No production benchmark or durability test. These counts demonstrate chart layout only.",
    },
    evidence: "Synthetic observations. No external research claim or real recommendation is implied.",
  },
  prototype: {
    text: "Example: try the [export prototype](https://example.org/prototype). The two-step flow is built for review, not shipping. Data is synthetic.",
    parts: {
      how: "Scope: validate the export flow. Select entries, then confirm the archive. The flow is the hypothesis under review, so a structured flow picture is more useful here than screens. No before/after screen comparison was made.",
      changed: { lines: ["+ Add selection and confirmation screens"], files: ["prototype/export.tsx"] },
      picture: { type: "structure", columns: [["Select entries", "Review selection"], ["Confirm export", "Download archive"]] },
      commands: [{ command: "pnpm build", output: ["Example result: build passed"] }],
      differences: "Synthetic records; download service not built. No browser interaction claim is made by this fixture.",
    },
    evidence: "Synthetic build result for layout review. Entry link is illustrative, not a deployed prototype.",
  },
  plan: {
    text: "Example: recommend two PRs: define validation first, then connect export. This is a proposal only; implementation and approval remain.",
    parts: {
      how: "Scope: archive exports. Separate validation from caller migration so each PR is reviewable. Each done-when cell is the acceptance gate.\n\n| Step | Branch | Scope | Depends on | Done when |\n| --- | --- | --- | --- | --- |\n| 1 | validate | Validator | None | Tests pass |\n| 2 | connect | Export | PR 1 merged | Callers pass |",
      differences: "No code changes proposed outside archive exports. No decision is being requested by this synthetic example.",
    },
    evidence: "Dependencies are illustrative; repository feasibility has not been checked for this example.",
  },
  ops: {
    text: "Example recovery moved the worker from stopped to healthy. Health and job probes are shown below. Restart persistence remains unverified.",
    parts: {
      how: "Scope: one authorized worker. Restart, then probe health and job completion. Rollback: restore prior configuration if probes regress.\n\n| Probe | Before | After |\n| --- | --- | --- |\n| Health | Stopped | Healthy |\n| Jobs | Blocked | Completed |",
      commands: [{ command: "worker health", output: ["Example result: healthy"] }, { command: "worker probe", output: ["Example result: job completed"] }],
      differences: "No live service was changed. Restart persistence is outside this example.",
    },
    evidence: "Synthetic before/after states, not operational evidence from a deployment.",
  },
} as const;
