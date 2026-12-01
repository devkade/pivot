import { arr, bool, compile, lit, obj, opt, str, tuple, union, type Static } from "@earendil-works/pi-schema";

export const REPORT_CATALOG_ID = "https://example.org/pivot/catalogs/report/v1";
const VERSION = "v0.9" as const;
const SURFACE_ID = "report" as const;
const ROOT_ID = "root" as const;

const lines = arr(str());
const picture = union([
  obj({ type: lit("tree"), lines }),
  obj({ type: lit("diff"), lines }),
  obj({ type: lit("sequence"), actors: arr(str(), { uniqueItems: true }), messages: arr(obj({ from: str(), to: str(), label: str() })) }),
  obj({ type: lit("structure"), columns: arr(lines) }),
  obj({ type: lit("code"), lines }),
], { description: "One picture as data: tree, diff, sequence, structure, or code. Never use HTML or script." });

const args = obj({
  lead: str({ description: "What happened, in one sentence" }),
  how: str({ description: "How it was done, briefly" }),
  changed: opt(obj({ lines, files: arr(str()) }, { description: "File-tree diff with + / - / ~ markers, and file paths to open" })),
  picture,
  commands: opt(arr(obj({ command: str(), output: lines }), { description: "Commands checked and their actual output" })),
  next: opt(obj({
    question: str(),
    options: arr(obj({ label: str(), result: str({ description: "Predicted result" }), recommended: opt(bool()), preview: opt(picture) })),
  }, { description: "Display-only next choices; omit when there is no choice. Use report.question separately to request an answer" })),
  differences: opt(str({ description: "One line on differences from the brief, if any" })),
});

const createSurface = obj({ version: lit(VERSION), createSurface: obj({ surfaceId: lit(SURFACE_ID), catalogId: lit(REPORT_CATALOG_ID) }) });
const updateDataModel = obj({ version: lit(VERSION), updateDataModel: obj({ surfaceId: lit(SURFACE_ID), path: lit("/"), value: args }) });
const reportMacro = obj({ version: lit(VERSION), updateComponents: obj({
  surfaceId: lit(SURFACE_ID), components: tuple([obj({ id: lit(ROOT_ID), component: lit("Report") })]),
}) });

// The macro call is the only layout the Executor may submit. pi-schema closes every object in this catalog.
export const reportSurfaceSchema = obj({ messages: tuple([createSurface, reportMacro, updateDataModel]) }, {
  description: "Pivot Report catalog (A2UI v0.9 style). Send createSurface, updateComponents with one root Report macro, then updateDataModel with the macro arguments at '/'. Include lead, how, and picture; omit changed, commands, next, or differences when not applicable. Keep text as the standalone messenger fallback.",
});
export type ReportSurfaceInput = Static<typeof reportSurfaceSchema>;

type PartId = keyof Static<typeof args>;
const parts = [
  ["lead", "Lead"], ["how", "How"], ["changed", "Changed"], ["picture", "Picture"],
  ["commands", "Commands"], ["next", "Next"], ["differences", "Differences"],
] as const satisfies readonly (readonly [PartId, string])[];

type Column = { id: typeof ROOT_ID; component: "Column"; children: PartId[] };
type Part = { id: PartId; component: (typeof parts)[number][1]; value: { path: `/${PartId}` } };
export type ReportSurface = {
  messages: [Static<typeof createSurface>, { version: typeof VERSION; updateComponents: { surfaceId: typeof SURFACE_ID; components: [Column, ...Part[]] } }, Static<typeof updateDataModel>];
};

const validator = compile(reportSurfaceSchema);

/** Validate one atomic Report surface before storing or forwarding it. Never fetch the catalog URL. */
export function expandReportSurface(input: unknown): ReportSurface {
  if (!validator.check(input)) {
    const error = validator.errors(input)[0];
    throw new TypeError(`invalid Report surface at ${error?.path || "/"}: ${error?.message ?? "expected the Pivot Report catalog"}`);
  }
  // Take a JSON snapshot before the caller can mutate the validated data during the commit.
  const [create, , model] = JSON.parse(JSON.stringify(input)).messages as ReportSurfaceInput["messages"];
  const boundParts = parts.filter(([id]) => model.updateDataModel.value[id] !== undefined);
  const column: Column = { id: ROOT_ID, component: "Column", children: boundParts.map(([id]) => id) };
  const children = boundParts.map(([id, component]): Part => ({ id, component, value: { path: `/${id}` } }));
  return { messages: [create, { version: VERSION, updateComponents: { surfaceId: SURFACE_ID, components: [column, ...children] } }, model] };
}
