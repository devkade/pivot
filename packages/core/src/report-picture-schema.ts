import { arr, lit, num, obj, oneOf, opt, str, union } from "@earendil-works/pi-schema";

// The JSON schema a model writes a Report picture against, and the one the core validates it with. One schema for both,
// so a value the tool accepts is a value the boundary accepts. Semantic rules a JSON schema cannot say (an actor named in
// messages, a value per category, an edge naming a node, a relative path) are checked in report-picture.ts.
const name = { minLength: 1, maxLength: 80 } as const;
const label = { minLength: 1, maxLength: 200 } as const;
const cell = { minLength: 1, maxLength: 160 } as const;
const unit = { minLength: 1, maxLength: 16 } as const;
// A node id is what an edge names, not what a person reads: short and stable.
const nodeId = { minLength: 1, maxLength: 32 } as const;

// A picture's text lines may be blank: a diff or a command's output often is.
const lines = arr(str({ maxLength: 400 }), { minItems: 1, maxItems: 400 });

// A chart series carries `values` (bar, line) or `points` (scatter); which one its variant needs is checked after parse.
const chartSeries = obj({
  name: str(name),
  values: opt(arr(num(), { minItems: 1, maxItems: 64 })),
  points: opt(arr(obj({ x: num(), y: num() }), { minItems: 1, maxItems: 200 })),
});

const chart = obj({
  type: lit("chart"),
  variant: oneOf(["bar", "line", "scatter"]),
  title: opt(str(label)),
  xLabel: opt(str(name)),
  yLabel: opt(str(name)),
  xUnit: opt(str(unit)),
  yUnit: opt(str(unit)),
  categories: opt(arr(str(name), { minItems: 1, maxItems: 64 })),
  series: arr(chartSeries, { minItems: 1, maxItems: 8 }),
});

// Read-only compatibility: neither shape is ever included in a model's tool schema.
export const legacyReportTableSchema = obj({
  type: lit("table"),
  columns: arr(str(cell), { minItems: 1, maxItems: 12 }),
  rows: arr(arr(str({ maxLength: 200 }), { minItems: 1, maxItems: 12 }), { minItems: 1, maxItems: 200 }),
});

// A structure written before it was a graph: boxes in columns, with no edges, so the drawing said nothing about what
// connects to what. Stored Reports keep drawing it; a new Report is refused and told to send Pele source.
export const legacyReportColumnsSchema = obj({
  type: lit("structure"),
  columns: arr(arr(str(cell), { minItems: 1, maxItems: 32 }), { minItems: 1, maxItems: 8 }),
});

export const legacyReportGraphSchema = obj({
  type: lit("structure"),
  nodes: arr(obj({ id: str(nodeId), label: str(cell), group: opt(str(name)) }), { minItems: 1, maxItems: 32 }),
  edges: arr(obj({ from: str(nodeId), to: str(nodeId), label: opt(str(label)) }), { minItems: 1, maxItems: 64 }),
});
export const legacyReportMermaidSchema = obj({ type: lit("mermaid"), source: str({ minLength: 1, maxLength: 20_000 }) });

/** The picture a model writes; legacy graph and Mermaid kinds are read-only. */
export const reportPictureSchema = union(
  [
    obj({ type: lit("tree"), lines }),
    obj({ type: lit("diff"), lines }),
    obj({ type: lit("code"), lines }),
    obj({
      type: lit("sequence"),
      actors: arr(str(name), { minItems: 1, maxItems: 16 }),
      messages: arr(obj({ from: str(name), to: str(name), label: str(label) }), { minItems: 1, maxItems: 64 }),
    }),
    chart,
    obj({ type: lit("pele"), source: str({ minLength: 1, maxLength: 20_000 }) }),
    obj({ type: lit("file"), path: str({ minLength: 1, maxLength: 512 }), kind: oneOf(["html", "image", "markdown", "video"]) }),
  ],
  {
    description:
      "Evidence drawn beside the summary, as data: {type:\"sequence\", actors, messages} for messages in time order, {type:\"chart\", variant:\"bar\"|\"line\", categories, series:[{name, values}]}, {type:\"chart\", variant:\"scatter\", series:[{name, points:[{x,y}]}]}, {type:\"pele\", source} for diagrams in Mermaid syntax rendered by Pele, {type:\"file\", path, kind:\"html\"|\"image\"|\"markdown\"|\"video\"}, or {type:\"tree\"|\"diff\"|\"code\", lines}. Pictures are data: never HTML or script. Write tables as Markdown in text or a body block, not as pictures. A file picture's path is relative to the Ticket's directory and must name an existing regular file inside it when the Report is sent.",
  },
);
