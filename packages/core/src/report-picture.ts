import type { ReportChartLabels, ReportPicture, StoredReportPicture } from "@pivot/extension-api";
import { compile } from "@earendil-works/pi-schema";
import { CoreError } from "./errors.ts";
import { legacyReportTableSchema, reportPictureSchema } from "./report-picture-schema.ts";
import { isRecord } from "./type-guards.ts";

const validator = compile(reportPictureSchema);
const legacyTableValidator = compile(legacyReportTableSchema);

const invalid = (message: string): CoreError => new CoreError("invalid_input", `report: picture ${message}`);

/** Keep a stale Executor's table refusal actionable, including nested option previews. */
export function refuseTablePicture(value: unknown): void {
  if (isRecord(value) && value.type === "table") throw invalid('type "table" is not supported in new Reports or option previews; write a Markdown table in text or parts.how instead');
}

export function refuseTablePreviews(options: unknown): void {
  if (!Array.isArray(options)) return;
  for (const option of options) if (isRecord(option)) refuseTablePicture(option.preview);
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
    return checkReportPicture(value);
  } catch {
    return undefined;
  }
}

/** A new picture, or a thrown `invalid_input`. Stored compatibility belongs only to readReportPicture. */
export function checkReportPicture(value: unknown): ReportPicture {
  refuseTablePicture(value);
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
    case "structure":
      return { type: "structure", columns: picture.columns };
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
    case "mermaid":
      return { type: "mermaid", source: picture.source };
    case "file":
      return { type: "file", path: checkPath(picture.path), kind: picture.kind };
  }
}
