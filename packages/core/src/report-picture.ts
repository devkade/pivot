import type { ReportChartLabels, ReportPicture } from "@pivot/extension-api";
import { compile } from "@earendil-works/pi-schema";
import { CoreError } from "./errors.ts";
import { reportPictureSchema } from "./report-picture-schema.ts";

const validator = compile(reportPictureSchema);

const invalid = (message: string): CoreError => new CoreError("invalid_input", `report: picture ${message}`);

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
export function readReportPicture(value: unknown): ReportPicture | undefined {
  if (value === undefined) return undefined;
  try {
    return checkReportPicture(value);
  } catch {
    return undefined;
  }
}

/** The picture as stored, or a thrown `invalid_input`: only the kinds the console knows, each with the data it draws. */
export function checkReportPicture(value: unknown): ReportPicture {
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
    case "table":
      for (const [at, row] of picture.rows.entries()) {
        if (row.length !== picture.columns.length) throw invalid(`table row ${at} must have ${picture.columns.length} cells`);
      }
      return { type: "table", columns: picture.columns, rows: picture.rows };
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
