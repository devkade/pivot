import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { prBodyProblems } from "./check-pr-body.ts";

const FENCE = "```";
const body = (behaviour: string, design: string) => `Closes #1\n\n## Why\n\nThe rail eats a press.\n\n## Behaviour\n\n${behaviour}\n\n## Design\n\n${design}\n\n## Change\n\nx\n`;
const GHERKIN = `${FENCE}gherkin\nGiven a pane\nWhen a person presses the tab\nThen the tab opens\n${FENCE}`;
const MERMAID = `${FENCE}mermaid\nflowchart LR\n  a --> b\n${FENCE}`;

describe("the pull request body", () => {
  it("passes Why, a gherkin Behaviour and a mermaid Design, and a docs-only body with a file tree", () => {
    assert.deepEqual(prBodyProblems(body(GHERKIN, MERMAID)), []);
    assert.deepEqual(prBodyProblems(body("No behaviour change.", `${FENCE}\ndocs/\n  ci.md\n${FENCE}`)), []);
  });

  it("accepts CRLF and the template's docs-only before/after design", () => {
    assert.deepEqual(prBodyProblems(body(GHERKIN, MERMAID).replace(/\n/g, "\r\n")), []);
    assert.deepEqual(prBodyProblems(body("No behaviour change.", "Before: rules in AGENTS.md.\nAfter: rules enforced by checks.")), []);
  });

  it("rejects an empty mermaid fence, including for docs-only changes", () => {
    for (const behaviour of [GHERKIN, "No behaviour change."]) {
      assert.equal(prBodyProblems(body(behaviour, `${FENCE}mermaid\n  \n${FENCE}`)).length, 1);
    }
  });

  it("refuses the untouched template, a missing section and a wrong order", () => {
    const template = "## Why\n\n<!-- The problem -->\n\n## Behaviour\n\n<!-- Required. -->\n\n## Design\n\n<!-- Required. -->\n";
    assert.deepEqual(prBodyProblems(template), [
      "`## Why` is empty",
      '`## Behaviour` needs a fenced `gherkin` block with Given / When / Then, or "no behaviour change"',
      "`## Design` needs a fenced `mermaid` diagram (a docs-only change may use a fenced file tree or before/after text)",
    ]);
    assert.deepEqual(prBodyProblems("## Why\n\nx\n\n## Behaviour\n\nno behaviour change\n"), ["missing `## Design`"]);
    assert.ok(prBodyProblems(`## Behaviour\n\n${GHERKIN}\n\n## Why\n\nx\n\n## Design\n\n${MERMAID}\n`).includes("sections out of order: Why, Behaviour, Design"));
  });

  it("refuses a file tree as Design when the change claims a behaviour", () => {
    assert.equal(prBodyProblems(body(GHERKIN, `${FENCE}\ndocs/\n${FENCE}`)).length, 1);
  });
});
