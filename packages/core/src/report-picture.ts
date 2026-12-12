import type { ReportChartLabels, ReportPicture, StoredReportPicture } from "@pivot/extension-api";
import { compile } from "@earendil-works/pi-schema";
import { diagramSourceProblem } from "./diagram-source.ts";
import { CoreError } from "./errors.ts";
import { legacyReportColumnsSchema, legacyReportGraphSchema, legacyReportMermaidSchema, legacyReportTableSchema, reportPictureSchema } from "./report-picture-schema.ts";
import { isRecord } from "./type-guards.ts";

const validator = compile(reportPictureSchema);
const legacyTableValidator = compile(legacyReportTableSchema);
const legacyColumnsValidator = compile(legacyReportColumnsSchema);
const legacyGraphValidator = compile(legacyReportGraphSchema);
const legacyMermaidValidator = compile(legacyReportMermaidSchema);

const invalid = (message: string): CoreError => new CoreError("invalid_input", `report: picture ${message}`);

/**
 * Keep stale Executors' refusals actionable. Stored pictures remain readable; new diagrams use Pele source.
 */
export function refuseOldPictureShape(value: unknown): void {
  if (!isRecord(value)) return;
  if (value.type === "table") throw invalid('type "table" is not supported in new Reports or option previews; write a Markdown table in text or a markdown block instead');
  if (value.type === "structure" || value.type === "mermaid") {
    throw invalid('send {type:"pele", source} with Mermaid-syntax source for diagrams in new Reports');
  }
}

/** The same refusal for the option previews a Report may carry, old shape or new. */
export function refuseOldPicturePreviews(options: unknown): void {
  if (!Array.isArray(options)) return;
  for (const option of options) if (isRecord(option)) refuseOldPictureShape(option.preview);
}

function labelsOf(picture: { readonly title?: string; readonly xLabel?: string; readonly yLabel?: string; readonly xUnit?: string; readonly yUnit?: string }): ReportChartLabels {
  const { title, xLabel, yLabel, xUnit, yUnit } = picture;
  return {
    ...(title === undefined ? {} : { title }),
    ...(xLabel === undefined ? {} : { xLabel }),
    ...(yLabel === undefined ? {} : { yLabel }),
    ...(xUnit === undefined ? {} : { xUnit }),
    ...(yUnit === undefined ? {} : { yUnit }),
  };
}

// A path a Report names: relative, and never climbing out of the Ticket's folder. The host repeats the check against the
// real folder; this stops the case at `report` time, where the model can see the refusal.
function checkPath(path: string): string {
  if (path.includes("\0")) throw invalid("file path contains a NUL");
  if (/^[\\/]/.test(path) || /^[A-Za-z]:[\\/]/.test(path)) throw invalid("file path must be relative to the Ticket's folder");
  if (path.split(/[\\/]/).includes("..")) throw invalid("file path must stay inside the Ticket's folder");
  return path;
}

/** A stored picture if it still reads as one, else `undefined`: one bad entry never costs a conversation its rows. */
export function readReportPicture(value: unknown): StoredReportPicture | undefined {
  if (value === undefined) return undefined;
  try {
    if (isRecord(value) && value.type === "table") {
      const parsed = legacyTableValidator.validate(value);
      if (!parsed.ok || parsed.value.rows.some((row) => row.length !== parsed.value.columns.length)) return undefined;
      return parsed.value;
    }
    if (isRecord(value) && value.type === "structure" && Array.isArray(value.columns)) {
      const parsed = legacyColumnsValidator.validate(value);
      return parsed.ok ? (parsed.value as StoredReportPicture) : undefined;
    }
    if (isRecord(value) && value.type === "structure") {
      const parsed = legacyGraphValidator.validate(value);
      if (!parsed.ok) return undefined;
      const ids = parsed.value.nodes.map((node) => node.id);
      const known = new Set(ids);
      if (known.size !== ids.length || parsed.value.edges.some((edge) => !known.has(edge.from) || !known.has(edge.to))) return undefined;
      return parsed.value;
    }
    if (isRecord(value) && value.type === "mermaid") {
      const parsed = legacyMermaidValidator.validate(value);
      return parsed.ok ? parsed.value : undefined;
    }
    // A stored diagram keeps the source it was written with even when the renderer cannot parse it: the console draws
    // the source and says the diagram could not be, and a Report that lost its diagram would say nothing at all.
    return pictureValue(value);
  } catch {
    return undefined;
  }
}

/** The picture as a value, or a thrown `invalid_input`. Stored compatibility belongs only to readReportPicture. */
function pictureValue(value: unknown): ReportPicture {
  refuseOldPictureShape(value);
  const parsed = validator.validate(value);
  if (!parsed.ok) {
    const first = parsed.errors[0];
    throw invalid(first === undefined ? "is not a picture" : `${first.path === "" ? "value" : first.path} ${first.message}`);
  }
  const picture = parsed.value;
  switch (picture.type) {
    case "tree":
    case "diff":
    case "code":
      return { type: picture.type, lines: picture.lines };
    case "sequence": {
      const known = new Set(picture.actors);
      for (const [at, message] of picture.messages.entries()) {
        if (!known.has(message.from) || !known.has(message.to)) throw invalid(`sequence message ${at} names an actor that is not in actors`);
      }
      return { type: "sequence", actors: picture.actors, messages: picture.messages };
    }
    case "chart": {
      if (picture.variant === "scatter") {
        if (picture.categories !== undefined) throw invalid("a scatter chart has no categories");
        return {
          type: "chart",
          variant: "scatter",
          ...labelsOf(picture),
          series: picture.series.map((item, at) => {
            if (item.values !== undefined || item.points === undefined) throw invalid(`scatter series ${at} must carry points, not values`);
            return { name: item.name, points: item.points };
          }),
        };
      }
      if (picture.categories === undefined) throw invalid(`a ${picture.variant} chart needs categories`);
      const categories = picture.categories;
      return {
        type: "chart",
        variant: picture.variant,
        ...labelsOf(picture),
        categories,
        series: picture.series.map((item, at) => {
          if (item.points !== undefined || item.values === undefined) throw invalid(`${picture.variant} series ${at} must carry values, not points`);
          if (item.values.length !== categories.length) throw invalid(`${picture.variant} series ${at} needs one value per category`);
          return { name: item.name, values: item.values };
        }),
      };
    }
    case "pele":
      return { type: "pele", source: picture.source };
    case "file":
      return { type: "file", path: checkPath(picture.path), kind: picture.kind };
  }
}

/**
 * A new picture, or a thrown `invalid_input`: everything `pictureValue` checks, plus the one thing only a drawn diagram
 * can fail. A source the reader's renderer cannot parse would reach a person as its own text and a note that the
 * diagram could not be drawn, so it is refused here, where the model that wrote it reads the reason and fixes it.
 */
export function checkReportPicture(value: unknown): ReportPicture {
  const picture = pictureValue(value);
  if (picture.type === "pele") {
    const problem = diagramSourceProblem(picture.source);
    if (problem !== undefined) throw invalid(problem);
  }
  return picture;
}
