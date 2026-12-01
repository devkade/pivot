import { copyJson } from "@earendil-works/chord";
import { arr, bool, compile, lit, obj, oneOf, opt, str, union } from "@earendil-works/pi-schema";
import type { Static } from "@earendil-works/pi-schema";
import type { ReportFields, ReportPicture } from "@pivot/extension-api";
import { CoreError } from "./errors.ts";

const lineTypes = ["tree", "diff", "code"] as const;
const pictureTypes: ReadonlySet<string> = new Set<ReportPicture["type"]>([...lineTypes, "sequence", "structure"]);
const lines = arr(str());
const picture = union([
  obj({ type: oneOf(lineTypes), lines }),
  obj({ type: lit("sequence"), actors: arr(str()), messages: arr(obj({ from: str(), to: str(), label: str() })) }),
  obj({ type: lit("structure"), columns: arr(arr(str())) }),
], { description: "Picture data, never HTML or script" });

export const reportFieldParameters = {
  lead: opt(str({ description: "One sentence saying what happened" })),
  how: opt(str({ description: "How you did the work, briefly" })),
  changed: opt(obj({ lines, files: arr(str()) }, { description: "File tree with +, - and ~ markers, and the paths to open" })),
  picture: opt(picture),
  verified: opt(arr(obj({ command: str(), output: lines }), { description: "Commands you checked and their output lines" })),
  next: opt(obj({
    question: str(),
    options: arr(obj({ label: str(), result: str({ description: "Predicted result" }), recommended: opt(bool()), preview: opt(picture) })),
  }, { description: "Display-only question and choices; does not open a Ticket question" })),
  divergence: opt(str({ description: "One line on differences from the brief, or none" })),
};

const reportFieldsSchema = obj(reportFieldParameters);
export type StoredReportFields = Static<typeof reportFieldsSchema>;
const validator = compile(reportFieldsSchema);

function refuseUnknownPicture(value: unknown, path: string): void {
  if (typeof value === "object" && value !== null && "type" in value && typeof value.type === "string" && !pictureTypes.has(value.type)) {
    throw new CoreError("invalid_input", `report: ${path} has unknown picture type ${JSON.stringify(value.type)}`);
  }
}

export function readReportFields(input: ReportFields): StoredReportFields | undefined {
  let fields: unknown;
  try {
    fields = copyJson(Object.fromEntries(Object.keys(reportFieldParameters).map((key) => [key, input[key as keyof ReportFields]])), {
      omitUndefinedProperties: true,
    });
  } catch {
    throw new CoreError("invalid_input", "report: show-me fields must be plain JSON data");
  }
  if (validator.check(fields)) return Object.keys(fields).length === 0 ? undefined : fields;

  refuseUnknownPicture(input.picture, "picture");
  if (Array.isArray(input.next?.options)) {
    for (const [index, option] of input.next.options.entries()) refuseUnknownPicture(option?.preview, `next.options[${index}].preview`);
  }
  const error = validator.errors(fields)[0];
  throw new CoreError("invalid_input", `report: invalid show-me field ${error?.path || "/"}: ${error?.message ?? "invalid value"}`);
}
