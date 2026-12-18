// Pivot's two A2UI v1.0 catalogs: the components a stored Report and its Interview are written with. Each component is
// a strict Zod schema over the props Core may write, so the same object serves as the catalog document (`Catalog`) the
// gate validates against and as the component API the Console implements. Core and the Console both import this package.

import { Catalog, type ComponentApi } from "@a2ui/web_core";
import { ChildListSchema, DynamicValueSchema } from "@a2ui/web_core/v1_0";
import { SURFACE_CATALOGS, type SurfaceCatalogName } from "@pivot/extension-api/surface";
import { z } from "zod";

/** One component: the name it has in a stored surface, and the prop names Core may write on it (a dynamic value each). */
function componentApi(name: string, props: readonly string[]): ComponentApi {
  const shape = Object.fromEntries(props.map((prop) => [prop, prop === "children" ? ChildListSchema : DynamicValueSchema]));
  return { name, schema: z.object(shape).partial().strict() };
}

/** The Report catalog's components: the lead first, then the blocks of a body, then the folded evidence. */
export const REPORT_COMPONENTS: Readonly<Record<string, ComponentApi>> = {
  Report: componentApi("Report", ["children"]),
  Lead: componentApi("Lead", ["text"]),
  // A body's prose block: Markdown, drawn in the author's order rather than under a fixed section title.
  Prose: componentApi("Prose", ["text"]),
  How: componentApi("How", ["text"]),
  Changed: componentApi("Changed", ["lines", "files"]),
  Picture: componentApi("Picture", ["picture"]),
  Commands: componentApi("Commands", ["items"]),
  BeforeAfter: componentApi("BeforeAfter", ["before", "after", "beforeLabel", "afterLabel"]),
  Observation: componentApi("Observation", ["claim", "raw"]),
  Unavailable: componentApi("Unavailable", ["text"]),
  Evidence: componentApi("Evidence", ["text"]),
  Next: componentApi("Next", ["question", "options"]),
  Differences: componentApi("Differences", ["text"]),
};

/** The Interview catalog's components: one Interview asking Questions; answering stays with the Console and the host. */
export const INTERVIEW_COMPONENTS: Readonly<Record<string, ComponentApi>> = {
  Interview: componentApi("Interview", ["title", "children"]),
  Question: componentApi("Question", ["questionId", "kind", "text", "options", "selection", "value", "input", "state", "blocking", "required", "recommended"]),
  Option: componentApi("Option", ["key", "label", "result", "recommended", "preview"]),
  FreeText: componentApi("FreeText", ["questionId", "value", "placeholder"]),
  AnswerState: componentApi("AnswerState", ["state", "answeredAt", "by"]),
  Submit: componentApi("Submit", ["label", "enabled"]),
};

/** The component a catalog's surface puts at its `root` id. */
export const CATALOG_ROOTS: Readonly<Record<SurfaceCatalogName, string>> = { report: "Report", interview: "Interview" };

/** The catalogs a stored surface is checked against, under the catalog id the surface names in `createSurface`. */
export const CATALOGS: Readonly<Record<SurfaceCatalogName, Catalog<ComponentApi>>> = {
  report: new Catalog(SURFACE_CATALOGS.report, "1.0", Object.values(REPORT_COMPONENTS)),
  interview: new Catalog(SURFACE_CATALOGS.interview, "1.0", Object.values(INTERVIEW_COMPONENTS)),
};
