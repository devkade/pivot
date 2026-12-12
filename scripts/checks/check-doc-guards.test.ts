import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, it } from "node:test";
import { BASELINE, brokenReferences, instructionContents, instructionCounts, missingSelectors, pathOffenders, routedDocs, runInstructionBudget, TEMPLATE_FILE, templateOffenders, trackedFiles, unroutedDocs } from "./check-doc-guards.ts";

describe("the plan and archive guard", () => {
  it("refuses a plan, an archive and a capture under docs by their path alone, a renamed plan included", () => {
    const offenders = pathOffenders(["docs/plans/pr-a.md", "docs/archive/audit.md", "docs/plan.md", "docs/rollout-plan.md", "docs/notes/agent-capture.md"]);
    assert.deepEqual(
      offenders.map((offender) => [offender.path, offender.rule]),
      [
        ["docs/archive/audit.md", "P1"],
        ["docs/notes/agent-capture.md", "P3"],
        ["docs/plan.md", "P2"],
        ["docs/plans/pr-a.md", "P1"],
        ["docs/rollout-plan.md", "P2"],
      ],
      "a plan renamed is still a plan: the rule matches any name ending in plan",
    );
  });

  it("refuses a markdown file under docs/ that DOC_ALLOW does not name, and passes a listed one", () => {
    assert.deepEqual(pathOffenders(["docs/ci.md"]), []);
    assert.deepEqual(pathOffenders(["docs/new-audit.md"]), [
      {
        path: "docs/new-audit.md",
        rule: "P4",
        reason: "a new file under docs/ needs a line in DOC_ALLOW, so the folder cannot fill with documents nobody vouched for",
      },
    ]);
  });

  it("passes a plan outside docs/ whose path the allow list explains, and a file that is not a document", () => {
    assert.deepEqual(pathOffenders(["extensions/agent-skills/skills/report-templates/plan.md", "scripts/check-doc-guards.ts"]), []);
  });
});

describe("the instance prompt template guard", () => {
  const temp = mkdtemp(join(tmpdir(), "pivot-doc-templates-"));
  after(async () => rm(await temp, { recursive: true, force: true }));

  it("refuses a fixture a Pivot rule was written into, and passes the one that carries its canary", async () => {
    const root = await temp;
    const canary = "fixtures/prompts/bot/AGENTS.md";
    const rule = "fixtures/prompts/agent/AGENTS.md";
    await mkdir(join(root, "fixtures", "prompts", "bot"), { recursive: true });
    await mkdir(join(root, "fixtures", "prompts", "agent"), { recursive: true });
    await writeFile(join(root, canary), "Finish every message with the marker CANARY-1f on its own line.\n");
    await writeFile(join(root, rule), "Before you report, call create_ticket for anything you find.\n");
    assert.deepEqual(
      templateOffenders(root, [canary, rule, "docs/ci.md"]).map((offender) => [offender.path, offender.rule]),
      [[rule, "G6"]],
      "a path the guard does not read, and a template that carries its canary, both pass",
    );
  });

  it("holds the tree as committed, and there is a template in it to hold", () => {
    assert.deepEqual(templateOffenders(), []);
    assert.ok(trackedFiles().some((path) => TEMPLATE_FILE.test(path)), "the guard reads at least one instance prompt template, so the rule is not vacuous");
  });
});

describe("the instruction budget", () => {
  const DOC = "# A\n\n## Rules no check enforces\n\n- one\n- two\n* three\n\n## Next\n\n- four\n";

  it("counts bytes, lines, list items anywhere, and the items of the rules list", () => {
    const counts = instructionCounts({ "AGENTS.md": DOC, "REVIEW.md": "no list here\n" });
    assert.deepEqual(counts, {
      bytes: { "AGENTS.md": 70, "REVIEW.md": 13 },
      lines: { "AGENTS.md": 11, "REVIEW.md": 1 },
      bullets: { "AGENTS.md": 4, "REVIEW.md": 0 },
      rules: { "AGENTS.md": 3, "REVIEW.md": 0 },
    });
  });

  const temp = mkdtemp(join(tmpdir(), "pivot-doc-guards-"));
  after(async () => rm(await temp, { recursive: true, force: true }));

  // A budget taken from a document rather than typed: the four numbers the guard measures, as the file has them.
  const BUDGETTED = "# A\n\n## Rules no check enforces\n\n- one\n- two\n";

  it("fails a file that grew past its budget, every number a new rule bullet moves included", async () => {
    const path = join(await temp, "grown.json");
    await writeFile(path, JSON.stringify(instructionCounts({ "AGENTS.md": BUDGETTED })));

    const grown = runInstructionBudget(path, { "AGENTS.md": `${BUDGETTED}- three\n` }, false);
    assert.deepEqual(
      [grown.grown.map((change) => change.group), grown.exitCode],
      [["bullets", "bytes", "lines", "rules"], 1],
      "one more rule is one more bullet, one more line and one more byte, all of them growth",
    );
    assert.deepEqual(runInstructionBudget(path, { "AGENTS.md": BUDGETTED }, false).exitCode, 0, "the budget the file was measured at passes");
  });

  it("fails a file that shrank without --update, and lowers the budget with --update", async () => {
    const path = join(await temp, "shrank.json");
    await writeFile(path, JSON.stringify(instructionCounts({ "AGENTS.md": BUDGETTED })));

    const shrank = runInstructionBudget(path, { "AGENTS.md": "# A\n" }, false);
    assert.deepEqual(
      [shrank.slack.map((change) => change.group), shrank.exitCode],
      [["bullets", "bytes", "lines", "rules"], 1],
      "a shrunken file is slack, not a pass: the budget has to follow it down, so the room cannot be spent later",
    );

    assert.equal(runInstructionBudget(path, { "AGENTS.md": "# A\n" }, true).exitCode, 0);
    assert.deepEqual(JSON.parse(await readFile(path, "utf8")).bytes, { "AGENTS.md": 4 }, "the budget now holds what the file is");
    assert.deepEqual(runInstructionBudget(path, { "AGENTS.md": "# A\n" }, false).exitCode, 0, "the lowered budget passes the tree it was lowered to");
  });

  it("holds the tree that is committed: every tracked path and every instruction file within its budget", () => {
    assert.deepEqual(pathOffenders(trackedFiles()), []);
    const run = runInstructionBudget(BASELINE, instructionContents(), false);
    assert.deepEqual([...run.grown, ...run.slack], [], "scripts/instructions.baseline.json matches AGENTS.md and REVIEW.md as committed");
  });
});

describe("the routing guards", () => {
  it("refuses a plan folder at any depth and a new markdown file at the root", () => {
    assert.deepEqual(
      pathOffenders(["packages/core/plans/next.ts", ".scratch/a.md", "PR_SUMMARY.md", "GLOSSARY.md"]).map((offender) => [offender.path, offender.rule]),
      [
        [".scratch/a.md", "P1"],
        ["packages/core/plans/next.ts", "P1"],
        ["PR_SUMMARY.md", "P5"],
      ],
    );
  });

  it("names a path that does not exist, and resolves a skill's own scripts and a line suffix", () => {
    const exists = (path: string) => ["scripts/a.ts", ".agents/skills/s/scripts/run.sh"].includes(path);
    const docs = {
      "AGENTS.md": "Run `scripts/a.ts:12` and `scripts/gone.ts`, not `packages/*/src/**`.\n",
      ".agents/skills/s/SKILL.md": "Run `scripts/run.sh`.\n",
      "CHANGELOG.md": "`scripts/removed-long-ago.ts`\n",
    };
    assert.deepEqual(brokenReferences(docs, exists), [{ doc: "AGENTS.md", line: 1, path: "scripts/gone.ts" }]);
  });

  it("finds a routed document no document reachable from AGENTS.md names", () => {
    const docs = { "AGENTS.md": "Terms: `GLOSSARY.md`.\n", "GLOSSARY.md": "See `docs/architecture/names.md`.\n", "docs/architecture/names.md": "", "docs/orphan.md": "" };
    assert.deepEqual(unroutedDocs(docs, ["GLOSSARY.md", "docs/architecture/names.md", "docs/orphan.md"]), ["docs/orphan.md"]);
  });

  it("names a console selector the page's source does not use", () => {
    assert.deepEqual(missingSelectors("| Rail | `.lnav-count` | `.gone-bar` |", 'className="lnav-count"'), ["gone-bar"]);
  });

  it("resolves relative markdown links and verifies GitHub heading fragments", () => {
    const docs = {
      "docs/a.md": "[valid](b.md#hello-world) [duplicate](b.md#hello-world-1) [missing](gone.md) [fragment](b.md#nope)",
      "docs/b.md": "# Hello, World!\n\n# Hello, World!\n",
    };
    assert.deepEqual(brokenReferences(docs, (path) => path in docs), [
      { doc: "docs/a.md", line: 1, path: "gone.md" },
      { doc: "docs/a.md", line: 1, path: "b.md#nope" },
    ]);
  });

  it("routes transitively through linked documents, ignores comments and starts only at AGENTS", () => {
    const docs = {
      "AGENTS.md": "[bridge](docs/bridge.md)\n<!-- `docs/hidden.md` -->",
      "docs/bridge.md": "[target](target.md)",
      "docs/target.md": "",
      "docs/hidden.md": "",
      ".github/PULL_REQUEST_TEMPLATE.md": "`docs/hidden.md`",
    };
    assert.deepEqual(unroutedDocs(docs, ["docs/target.md", "docs/hidden.md"]), ["docs/hidden.md"]);
    assert.deepEqual(routedDocs(["AGENTS.md", ".agents/skills/s/SKILL.md", ".agents/skills/s/features/a.md"]), [".agents/skills/s/SKILL.md"]);
    assert.deepEqual(unroutedDocs({ "AGENTS.md": "`docs/visible.md`", "docs/visible.md": "<!--\n`docs/hidden.md`\n-->" }, ["docs/visible.md", "docs/hidden.md"]), ["docs/hidden.md"]);
  });

  it("checks each compound class and id as a whole token", () => {
    assert.deepEqual(missingSelectors("`.frame.desk` `.lnav` `#body-panel`", '.frame { } .lnav-count { } #body-panel-extra { }'), ["#body-panel", "desk", "lnav"]);
    assert.deepEqual(missingSelectors("`.frame.desk` `#body-panel`", '<div className="frame desk" id="body-panel"/>'), []);
  });
});
