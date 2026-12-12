import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { DIAGRAM_LIMITS, diagramFenceProblem } from "../src/diagram-source.ts";
import { checkReportPicture, readReportPicture } from "../src/report-picture.ts";

const graph = { type: "structure", nodes: [{ id: "a", label: "API" }, { id: "b", label: "DB" }], edges: [{ from: "a", to: "b", label: "query" }] } as const;

// The source a Report carried in a dev instance, drawn there as its own text with "다이어그램을 그릴 수 없어 원문을 보여줍니다.":
// a pipe edge label carrying a parenthesis without quotes, which Pele's parser refuses, as Mermaid's own grammar does.
const undrawable = `flowchart LR
  main["host/main.ts"] -->|startHotReload| hot["hot-reload.ts"]
  hot -->|watch (new, optional)| observe["observe.ts observeFiles"]
  observe -->|absent: platformWatch| fs["fs.watch on the file's directory (unchanged)"]`;

const refusal = (source: string): string => {
  try {
    checkReportPicture({ type: "pele", source });
  } catch (error) {
    return (error as Error).message;
  }
  throw new Error("the picture was accepted");
};
test("new diagrams carry Pele source, while old graph and Mermaid reports still reopen", () => {
  const picture = { type: "pele", source: "flowchart LR\nA --> B" } as const;
  assert.deepEqual(checkReportPicture(picture), picture);
  assert.deepEqual(readReportPicture(graph), graph);
  assert.deepEqual(readReportPicture({ type: "mermaid", source: picture.source }), { type: "mermaid", source: picture.source });
  assert.deepEqual(readReportPicture({ type: "structure", columns: [["API"], ["DB"]] }), { type: "structure", columns: [["API"], ["DB"]] });
  assert.throws(() => checkReportPicture(graph), /pele/);
  assert.throws(() => checkReportPicture({ type: "structure", columns: [["API"]] }), /pele/);
});

test("stored graph validation still rejects dangling edges and duplicate IDs", () => {
  assert.equal(readReportPicture({ ...graph, edges: [{ from: "a", to: "missing" }] }), undefined);
  assert.equal(readReportPicture({ ...graph, nodes: [graph.nodes[0], graph.nodes[0]] }), undefined);
});

// A diagram the page's renderer cannot parse used to be accepted here and fail only where a person read it, as the
// source text under a note saying so. The author is told instead, naming the line and the fix.
test("a diagram the reader cannot draw is refused where its author can fix it", () => {
  assert.throws(() => checkReportPicture({ type: "pele", source: undrawable }), /line 3[\s\S]*quote an edge label/);
  const quoted = undrawable.replace("|watch (new, optional)|", '|"watch (new, optional)"|');
  assert.deepEqual(checkReportPicture({ type: "pele", source: quoted }), { type: "pele", source: quoted });
  assert.throws(() => checkReportPicture({ type: "pele", source: "this is not a diagram" }), /names no diagram type/);
});

test("a stored diagram keeps its source even when the renderer cannot draw it", () => {
  assert.deepEqual(readReportPicture({ type: "pele", source: undrawable }), { type: "pele", source: undrawable });
});

// The fix named in a refusal follows where the parser stopped, so it never sends an author after a cause the source does
// not have: a bracket left open later on the line is the fault, not the quoted label before it.
test("a refusal names the fix at the fault, or names none", () => {
  assert.match(refusal('flowchart LR\n  hot -->|watch (new, optional)| observe["observe.ts"]'), /quote an edge label/);
  assert.match(refusal('flowchart LR\n  A(y (z)) --> B'), /write a node label carrying punctuation in quotes/);
  assert.match(refusal('flowchart LR\n  a -->|say "hi"| b'), /write a quote mark inside an edge label as #quot;/);
  const unclosed = refusal('flowchart LR\n  A -->|x| B["c (d)"] -->|e| F[');
  assert.match(unclosed, /got '\$end'/);
  assert.doesNotMatch(unclosed, /quote an edge label/, "the label on that line parses; the unclosed bracket is the fault");
});

// The kinds the page's own renderer draws (report-pele.e2e.test.ts, main-media.e2e.test.ts) pass the check a new picture
// goes through, so the refusal only ever catches a source nothing could have drawn.
test("every diagram kind a Report carries passes the check its reader draws with", () => {
  const sources = [
    "flowchart LR\n  A --> B",
    'flowchart LR\n  A -->|"watch (new, optional)"| B',
    "flowchart LR\n  A -- watch (new, optional) --> B",
    "graph TD\n  A --> B",
    "sequenceDiagram\nAlice->>Bob: request",
    "classDiagram\nClient --> Server",
    "stateDiagram-v2\n[*] --> Idle",
    "erDiagram\nCUSTOMER ||--o{ ORDER : places",
    "gantt\n  title A day\n  dateFormat YYYY-MM-DD\n  section Work\n  Ship it :a1, 2026-01-01, 1d",
    "pie\n  \"tests\": 3\n  \"docs\": 1",
    "mindmap\n  root((pivot))\n    console\n    host",
    "sankey-beta\nA,B,10\nB,C,8",
    "---\nconfig:\n  themeVariables:\n    primaryColor: \"#123456\"\n---\nflowchart LR\n  A --> B",
  ];
  for (const source of sources) assert.deepEqual(checkReportPicture({ type: "pele", source }), { type: "pele", source }, source.split("\n")[0]);
});

// The page draws a closed `mermaid` fence in a Report's prose as a diagram too, so the prose is checked the same way.
test("a mermaid fence the reader could not draw is refused in the prose that draws it", () => {
  const prose = (fence: string): string => `## 근거\n\n${fence}\n\n끝.`;
  assert.match(diagramFenceProblem(prose("```mermaid\nflowchart LR\n  hot -->|watch (new, optional)| observe\n```")) ?? "", /a mermaid fence does not parse \(line 2\)[\s\S]*quote an edge label/);
  assert.equal(diagramFenceProblem(prose('```mermaid\nflowchart LR\n  hot -->|"watch (new, optional)"| observe\n```')), undefined);
  assert.equal(diagramFenceProblem("plain prose, a `code` span and |pipes|"), undefined);
  // An open fence has no closing marker yet, so the page draws it as text, not as a diagram it owes a drawing.
  assert.equal(diagramFenceProblem("```mermaid\nflowchart LR\n  a -->|x (y)| b"), undefined);
});

// "Refused here = refused there" rests on two copies staying equal: the Pele version that parses and the version that
// draws, and the limits this check parses with against the ones the page draws with.
test("the check parses with the renderer and limits the page draws with", () => {
  const core = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as { dependencies: Record<string, string> };
  const page = JSON.parse(readFileSync(new URL("../../console/package.json", import.meta.url), "utf8")) as { devDependencies: Record<string, string> };
  assert.equal(core.dependencies.pele, page.devDependencies.pele, "one Pele version parses the source and draws it");
  const renderer = readFileSync(new URL("../../console/src/parts/diagram.ts", import.meta.url), "utf8");
  const drawn = /limit: ([\d_]+), maxEdges: ([\d_]+)/.exec(renderer);
  assert.deepEqual(
    [Number(drawn?.[1]?.replaceAll("_", "")), Number(drawn?.[2]?.replaceAll("_", ""))],
    [DIAGRAM_LIMITS.limit, DIAGRAM_LIMITS.maxEdges],
    "the page draws with the limits this check parses with",
  );
});
