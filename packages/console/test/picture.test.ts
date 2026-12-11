// What a Report's picture draws, without a browser: `tree.ts` expands the real component into plain nodes, so this pins
// the diagram shapes, the text fallback, and that a file the page cannot read says so instead of drawing nothing.
import assert from "node:assert/strict";
import { createElement } from "react";
import { after, test } from "node:test";
import type { Picture } from "../src/state/types.ts";
import type * as PictureModule from "../src/parts/picture.tsx";
import { classes, closeLoader, draw, load, only, tagged, walk } from "./tree.ts";

const part = await load<typeof PictureModule>("parts/picture.tsx");
after(closeLoader);

const render = (picture: Picture) => draw(createElement(part.ReportPicture, { picture }));

const NUMBER = /-?\d+(?:\.\d+)?/g;

/** The two points an arrow's `d` joins, in the drawing's own units: its first pair, and its last (relative when `c`). */
function arrowEnds(d: string): { readonly from: readonly number[]; readonly to: readonly number[] } {
  const numbers = (d.match(NUMBER) ?? []).map(Number);
  const x = numbers[0] ?? 0;
  const y = numbers[1] ?? 0;
  const ex = numbers.at(-2) ?? 0;
  const ey = numbers.at(-1) ?? 0;
  return d.includes("c ") ? { from: [x, y], to: [x + ex, y + ey] } : { from: [x, y], to: [ex, ey] };
}

interface Box {
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
}

const onBox = (box: Box, point: readonly number[]): "top" | "bottom" | "left" | "right" | undefined => {
  const [x, y] = [point[0] ?? 0, point[1] ?? 0];
  const near = (a: number, b: number): boolean => Math.abs(a - b) < 0.01;
  if (x < box.x - 0.01 || x > box.x + box.w + 0.01 || y < box.y - 0.01 || y > box.y + box.h + 0.01) return undefined;
  if (near(y, box.y)) return "top";
  if (near(y, box.y + box.h)) return "bottom";
  if (near(x, box.x)) return "left";
  if (near(x, box.x + box.w)) return "right";
  return undefined;
};

test("a sequence draws actors and arrows as a diagram, with the text behind a toggle", () => {
  const root = render({
    type: "sequence",
    actors: ["person", "executor"],
    messages: [
      { from: "person", to: "executor", label: "fix the build" },
      { from: "executor", to: "person", label: "ready" },
    ],
  });
  assert.equal(tagged(root, "picture-sequence").length, 1);
  assert.equal(tagged(root, "picture-svg").length, 1);
  assert.match(root.textContent, /person/);
  assert.match(root.textContent, /fix the build/);
  assert.match(only(root, "picture-toggle").textContent, /텍스트로 보기/);
});

test("a structure is a graph: every node, an arrow per edge, and the edges named in the drawing", () => {
  const root = render({
    type: "structure",
    nodes: [
      { id: "person", label: "person" },
      { id: "core", label: "core", group: "server" },
      { id: "db", label: "db", group: "server" },
    ],
    edges: [
      { from: "person", to: "core", label: "asks" },
      { from: "core", to: "db", label: "writes" },
    ],
  });
  assert.equal(tagged(root, "picture-structure").length, 1);
  const svg = only(root, "picture-svg");
  for (const label of ["person", "core", "db"]) assert.match(svg.textContent, new RegExp(label));
  assert.match(svg.textContent, /asks/, "an edge keeps its label in the drawing");
  const arrows = walk(svg).filter((node) => node.tagName === "path" && String(node.getAttribute("markerEnd") ?? "").includes("url(#"));
  assert.equal(arrows.length, 2, "one arrow per edge, and no unconnected boxes");
  assert.equal(only(root, "picture-toggle").textContent, "텍스트로 보기");
});

test("a graph draws a loop for an edge that returns to its own node", () => {
  const root = render({ type: "structure", nodes: [{ id: "worker", label: "worker" }], edges: [{ from: "worker", to: "worker", label: "retries" }] });
  const svg = only(root, "picture-svg");
  const arrows = walk(svg).filter((node) => node.tagName === "path" && node.getAttribute("markerEnd") !== undefined);
  assert.equal(arrows.length, 1, "the loop is drawn as one arrow back to its own node");
  assert.match(svg.textContent, /retries/);
});

test("a graph centers each box's label, and meets a box at the middle of the edge an arrow faces", () => {
  // The person's report was that the drawing sits left inside its card, which is the page's business and is measured in
  // `report-picture.e2e.test.ts`. This reads the drawing itself: every box's label is centred on its box, and the arrows
  // meeting one edge are centred on that edge. The loop is what fails on the base branch, by 1 px: its two ends centred
  // 216 where the node's middle is 215.
  const root = render({
    type: "structure",
    nodes: [
      { id: "person", label: "person" },
      { id: "core", label: "core", group: "server" },
      { id: "db", label: "db", group: "server" },
      { id: "worker", label: "worker" },
    ],
    edges: [
      { from: "person", to: "core", label: "asks" },
      { from: "core", to: "db", label: "writes" },
      { from: "db", to: "core", label: "reads" },
      { from: "core", to: "core", label: "retries" },
      { from: "core", to: "worker" },
    ],
  });
  const svg = only(root, "picture-svg");
  const boxes: Box[] = walk(svg)
    .filter((node) => node.tagName === "rect" && node.getAttribute("rx") === "4")
    .map((node) => ({ x: Number(node.getAttribute("x")), y: Number(node.getAttribute("y")), w: Number(node.getAttribute("width")), h: Number(node.getAttribute("height")) }));
  assert.equal(boxes.length, 4, "one box per node");
  const labels = walk(svg).filter((node) => node.tagName === "text" && node.getAttribute("fontSize") === "12");
  assert.equal(labels.length, boxes.length, "one label per box, and no other 12 px line in the drawing");
  for (const box of boxes) {
    const label = labels.find((node) => Math.abs(Number(node.getAttribute("x")) - (box.x + box.w / 2)) < 0.01);
    assert.ok(label !== undefined, `a box's label sits on the box's own middle (${JSON.stringify(box)})`);
    assert.equal(label.getAttribute("textAnchor"), "middle", "the label is centred on that point, not started there");
  }
  const ends = walk(svg)
    .filter((node) => node.tagName === "path" && String(node.getAttribute("markerEnd") ?? "").includes("url("))
    .flatMap((node) => Object.values(arrowEnds(node.getAttribute("d") ?? "")));
  assert.equal(ends.length, 10, "both ends of every arrow");
  // The arrows meeting one edge of one box are centred on it together: two for the loop that leaves and returns on the
  // same side, one otherwise.
  const meeting = new Map<string, number[]>();
  for (const point of ends) {
    const box = boxes.find((each) => onBox(each, point) !== undefined);
    assert.ok(box !== undefined, `an arrow's end ${JSON.stringify(point)} meets a box`);
    const side = onBox(box, point) ?? "";
    const key = `${boxes.indexOf(box)}:${side}`;
    const along = side === "top" || side === "bottom" ? (point[0] ?? 0) : (point[1] ?? 0);
    meeting.set(key, [...(meeting.get(key) ?? []), along]);
  }
  for (const [key, along] of meeting) {
    const [index, side] = key.split(":");
    const box = boxes[Number(index)] as Box;
    const middle = (Math.min(...along) + Math.max(...along)) / 2;
    const center = side === "top" || side === "bottom" ? box.x + box.w / 2 : box.y + box.h / 2;
    assert.ok(Math.abs(middle - center) < 0.01, `the arrows on a box's ${side} are centred on that edge (${middle} is not ${center})`);
  }
});

test("a cyclic graph leaves no empty layer, so every node still draws", () => {
  // The level pass pushes every node off level 0: `a` sits below `c`, and `b` and `c` below each other. The layout must
  // skip the levels no node landed on instead of reading the hole as a layer (#480).
  const root = render({
    type: "structure",
    nodes: [
      { id: "a", label: "a" },
      { id: "b", label: "b" },
      { id: "c", label: "c" },
    ],
    edges: [
      { from: "b", to: "c" },
      { from: "c", to: "b" },
      { from: "c", to: "a" },
    ],
  });
  const svg = only(root, "picture-svg");
  const arrows = walk(svg).filter((node) => node.tagName === "path" && node.getAttribute("markerEnd") !== undefined);
  assert.equal(arrows.length, 3, "every edge of a cyclic graph is still drawn");
  for (const label of ["a", "b", "c"]) assert.match(svg.textContent, new RegExp(label), `the graph still draws ${label}`);
});

test("a stored structure still draws its columns, so an old Report keeps its picture", () => {
  const root = render({ type: "structure", columns: [["web"], ["api", "worker"], ["postgres"]] });
  assert.equal(tagged(root, "structure-box").length, 4);
  assert.match(root.textContent, /worker/);
});

test("a table keeps every row and cell inside a sideways scroller", () => {
  const root = render({ type: "table", columns: ["one", "two"], rows: [["a", "b"], ["c", "d"]] });
  assert.equal(tagged(root, "tablewrap").length, 1);
  assert.equal(tagged(root, "tableblock").length, 1);
  assert.equal(root.textContent.match(/[abcd]/g)?.length, 4);
});

test("table cells render safe Markdown links, bare URLs, code and emphasis without injecting HTML", () => {
  const root = render({ type: "table", columns: ["Source"], rows: [
    ["[PR](https://example.org/pr/1) and https://example.org/bare"],
    ["`path.ts` and **fixed**"],
    ['<img src=x onerror="alert(1)"><script>alert(1)</script> [unsafe](javascript:alert%281%29)'],
  ] });
  const nodes = walk(root);
  const links = nodes.filter((node) => node.tagName === "a");
  assert.deepEqual(links.map((node) => node.getAttribute("href")), ["https://example.org/pr/1", "https://example.org/bare"]);
  for (const link of links) assert.equal(link.getAttribute("rel"), "noopener noreferrer");
  assert.ok(nodes.some((node) => node.tagName === "code" && node.textContent === "path.ts"));
  assert.ok(nodes.some((node) => node.tagName === "strong" && node.textContent === "fixed"));
  assert.equal(nodes.filter((node) => node.tagName === "img" || node.tagName === "script").length, 0);
  assert.match(root.textContent, /<img src=x/);
});

test("table cell formatting never embeds images or block diagrams", () => {
  const root = render({ type: "table", columns: ["Notes"], rows: [["![remote](https://example.org/shot.png) **![local](/private/shot.png)** [![nested](data:image/png;base64,AAAA)](https://example.org/source)"], ["```mermaid\nflowchart LR\nA-->B\n```"]] });
  assert.equal(walk(root).filter((node) => node.tagName === "img" || node.tagName === "svg").length, 0);
  assert.match(root.textContent, /remote.*local.*nested/s);
  assert.equal(tagged(root, "code-block").length, 0);
});

test("table rows carry the column labels for their compact card view", () => {
  const root = render({ type: "table", columns: ["Step", "Result"], rows: [["build", "pass"], ["test", "pass"]] });
  assert.deepEqual(tagged(root, "table-cell-label").map((node) => node.textContent), ["Step", "Result", "Step", "Result"]);
  assert.deepEqual(tagged(root, "table-cell-value").map((node) => node.textContent), ["build", "pass", "test", "pass"]);
});

test("a chart draws an SVG with its series and offers the values as a table", () => {
  const root = render({
    type: "chart",
    variant: "bar",
    title: "Runs per day",
    yLabel: "runs",
    categories: ["Mon", "Tue"],
    series: [
      { name: "pass", values: [3, 5] },
      { name: "fail", values: [1, 0] },
    ],
  });
  assert.equal(tagged(root, "picture-chart").length, 1);
  assert.equal(tagged(root, "picture-svg").length, 1);
  assert.match(root.textContent, /pass/);
  assert.match(root.textContent, /fail/);
  assert.match(root.textContent, /Mon/);
  assert.match(only(root, "picture-toggle").textContent, /표로 보기/);
});

test("a tree and a diff carry their line tones", () => {
  const root = render({ type: "tree", lines: ["  src", "+ added.ts", "- removed.ts", "~ changed.ts"] });
  const tones = tagged(root, "picture-line").map((node) => classes(node.className).sort().join(" "));
  assert.ok(tones.some((name) => name.includes("add")));
  assert.ok(tones.some((name) => name.includes("del")));
  assert.ok(tones.some((name) => name.includes("mod")));
});

test("a mermaid picture shows its source until the renderer has an SVG", () => {
  const root = render({ type: "mermaid", source: "flowchart LR\nA-->B" });
  assert.match(root.textContent, /flowchart LR/);
  assert.equal(tagged(root, "picture-mermaid").length, 1);
});

test("a picture type outside the nine is named instead of vanishing", () => {
  const root = render({ type: "holo", lines: [] } as unknown as Picture);
  assert.match(root.textContent, /holo/);
  assert.match(root.textContent, /표시할 수 없는 그림입니다/);
});

test("a refused picture marker names its kind instead of choosing that kind's renderer", () => {
  // A known kind in an old representation has no data for its renderer; the marker must route to the note.
  const root = render({ type: "unreadable", kind: "tree" } as unknown as Picture);
  assert.match(root.textContent, /표시할 수 없는 그림입니다 \(tree\)/);
  assert.equal(tagged(root, "picture-line").length, 0, "the tree renderer did not run on a payload without lines");
});

test("a Markdown file picture is a compact link to a separate console document, not an embedded reader", () => {
  const root = draw(createElement(part.ReportPicture, { picture: { type: "file", kind: "markdown", path: "docs/rig #1.md" }, ticketId: "T1" }));
  const link = walk(root).find((node) => node.tagName === "a");
  assert.equal(link?.getAttribute("href"), "#/document/T1/docs%2Frig%20%231.md");
  assert.match(root.textContent, /docs\/rig #1.md/);
  assert.equal(tagged(root, "file-markdown").length, 0);
  assert.doesNotMatch(root.textContent, /파일을 열 수 없습니다|파일을 읽는 중/);
});

test("a file picture says it cannot read one when the page has no reader", () => {
  const root = render({ type: "file", path: "out/report.html", kind: "html" });
  assert.match(root.textContent, /out\/report\.html/);
  assert.match(root.textContent, /파일을 열 수 없습니다/);
});

// The policy a document's frame carries is the viewer's promise (#180/#226): it keeps the file from loading anything of
// its own. A `<meta>` policy covers only the bytes that follow it, so it has to lead the document, right after its
// doctype (#421).
const POLICY = `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'">`;

const confined = (html: string): string => part.withPolicy(html);

/** The bytes before the policy: what the document opens with, and nothing else. */
const lead = (html: string): string => {
  const page = confined(html);
  const at = page.indexOf(POLICY);
  assert.notEqual(at, -1, `the policy is there: ${JSON.stringify(html)}`);
  return page.slice(0, at);
};

test("the policy follows the doctype, which keeps the document in standards mode", () => {
  for (const [document, doctype] of [
    ["<!doctype html><html><head><title>t</title></head><body></body></html>", "<!doctype html>"],
    ["  <!DOCTYPE HTML><h1>bare</h1>", "  <!DOCTYPE HTML>"],
    ["<!DoCtYpE  html ><p>x</p>", "<!DoCtYpE  html >"],
    // A leading byte order mark is stripped as the stream is read; one anywhere else is content.
    ["\ufeff<!doctype html><p>x</p>", "\ufeff<!doctype html>"],
    ["<!-- lead --><!doctype html><p>x</p>", "<!-- lead --><!doctype html>"],
    ["<!-- seen --!><!doctype html><p>x</p>", "<!-- seen --!><!doctype html>"],
  ] as const) {
    assert.equal(lead(document), doctype, `the policy comes right after the doctype: ${JSON.stringify(document)}`);
    assert.equal(confined(document), doctype + POLICY + document.slice(doctype.length), `and the document's own bytes are untouched: ${JSON.stringify(document)}`);
  }
});

test("a document with no doctype gets the policy as its first byte", () => {
  for (const document of ["<h1>bare</h1>", "<html><head><title>t</title></head><body></body></html>", "<script>window.ran = 1</script>"]) {
    assert.equal(confined(document), POLICY + document, `the policy leads the document: ${JSON.stringify(document)}`);
  }
});

test("a space the parser reads as content keeps the policy in front of the doctype", () => {
  // The parser skips only ASCII whitespace before a doctype: a no-break space or an ideographic space is body text, the
  // doctype after it is ignored, and the policy would then sit in the body where it counts for nothing (#421, review).
  for (const document of ["\u00a0<!doctype html><img src=\"http://127.0.0.1/pixel.png\">", "\u3000<!doctype html><p>x</p>", " \ufeff<!doctype html><p>x</p>"]) {
    assert.equal(confined(document), POLICY + document, `the policy leads the document: ${JSON.stringify(document)}`);
  }
});

test("the policy leads every byte of a document, whatever it opens with", () => {
  // A `<header>` and a comment that spells `<head>` both match a search for the document's own head, which used to put
  // the policy where a browser ignores it and left the document free to load what it likes (#421).
  for (const document of [
    "<!doctype html><html><body><header><h1>t</h1></header><script>window.ran = 1</script></body></html>",
    "<!doctype html><!-- <head> --><html><body><script>window.ran = 1</script></body></html>",
    "<!doctype html><header><h1>t</h1></header><html><head></head><body></body></html>",
    "<!doctype html><script>window.ran = 1</script><html><head><title>t</title></head><body></body></html>",
    "<!doctype html><img src=\"http://127.0.0.1/pixel.png\"><h1>t</h1>",
  ]) {
    assert.equal(lead(document), "<!doctype html>", `nothing of the document's own comes before the policy: ${JSON.stringify(document)}`);
    assert.ok(!lead(document).includes("<!--"), "and the policy is never sealed inside a comment");
  }
});

test("the policy comes before content a comment the browser ends early would open", () => {
  // A browser ends a comment at `-->`, at `--!>`, and at once when it opens with `<!-->` or `<!--->`. Read as longer,
  // the comment would swallow the doctype and put the policy after the image it already opened (#421, review).
  for (const document of [
    '<!--><img src="http://127.0.0.1/pixel.png">--><!doctype html>',
    '<!---><img src="http://127.0.0.1/pixel.png">--><!doctype html>',
    '<!-- --!><img src="http://127.0.0.1/pixel.png"><!-- --><!doctype html>',
  ]) {
    const page = confined(document);
    assert.ok(page.indexOf(POLICY) < page.indexOf("<img"), `the policy precedes the image: ${JSON.stringify(document)}`);
    assert.doesNotMatch(page.slice(0, page.indexOf(POLICY)), /[^\s]/, `and nothing but whitespace comes before it: ${JSON.stringify(document)}`);
  }
});

test("a document's frame carries no script permission at all", () => {
  const document = '<!doctype html><html><head><title>t</title></head><body><h1>report body</h1><script>window.ran = 1</script></body></html>';
  const page = confined(document);
  assert.doesNotMatch(page, /script-src|nonce|allow-scripts/, "the document admits no script");
  assert.equal(page.match(/<script/g)?.length, 1, "the document keeps its own script, unrun");
  assert.equal(page.slice(page.indexOf(POLICY) + POLICY.length), document.slice("<!doctype html>".length), "and none of its bytes were rewritten");
});
