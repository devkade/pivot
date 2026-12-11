import type { JsonObject } from "@earendil-works/pi-durable";
import { compile } from "@earendil-works/pi-schema";
import { SURFACE_CATALOGS, type ReportParts, type ReportPicture, type ReportSurface, type StoredReportPicture, type SurfaceComponent, type SurfaceMessage, type SurfaceValue } from "@pivot/extension-api";
import { CoreError } from "./errors.ts";
import { checkReportPicture, refuseTablePicture, refuseTablePreviews } from "./report-picture.ts";
import { reportPartsSchema } from "./report-parts-schema.ts";
import { inspectSurface, SURFACE_ID, SURFACE_LIMITS } from "./surface-schema.ts";
import { isRecord } from "./type-guards.ts";

const validator = compile(reportPartsSchema);

const invalid = (message: string): CoreError => new CoreError("invalid_input", `report: parts ${message}`);

// A Report's surface travels in the Durable entry; a large one would bloat every history page that reads it. The parts
// are one input to that surface, so they share its ceiling.
const MAX_PARTS_BYTES = SURFACE_LIMITS.bytes;

/** The parts as a model wrote them, or a thrown `invalid_input`: one picture, 2–5 unique next options, at most one recommendation. */
export function checkReportParts(value: unknown, picture: ReportPicture | undefined): ReportParts {
  const parsed = validator.validate(value);
  if (!parsed.ok) {
    if (isRecord(value)) {
      refuseTablePicture(value.picture);
      if (isRecord(value.next)) refuseTablePreviews(value.next.options);
    }
    const first = parsed.errors[0];
    throw invalid(first === undefined ? "is not a set of parts" : `${first.path === "" ? "value" : first.path} ${first.message}`);
  }
  const parts = parsed.value as ReportParts;
  if (Buffer.byteLength(JSON.stringify(parts), "utf8") > MAX_PARTS_BYTES) throw invalid("is larger than 64 KiB");
  const inParts = parts.picture === undefined ? undefined : checkReportPicture(parts.picture);
  if (inParts !== undefined && picture !== undefined) throw invalid("carries a picture in both parts.picture and picture; send one");
  if (parts.changed !== undefined && parts.changed.lines.length === 0 && parts.changed.files.length === 0) throw invalid("changed needs lines or files");
  let next: ReportParts["next"];
  if (parts.next !== undefined) {
    const keys = parts.next.options.map((option) => option.key);
    if (new Set(keys).size !== keys.length) throw invalid("next options must have distinct keys");
    if (parts.next.options.filter((option) => option.recommended === true).length > 1) throw invalid("next options may recommend at most one choice");
    if (parts.next.options.some((option) => option.label.trim() === "" || option.result.trim() === "")) throw invalid("every next option needs a label and a result");
    next = {
      ...parts.next,
      options: parts.next.options.map((option) => (option.preview === undefined ? option : { ...option, preview: checkReportPicture(option.preview) })),
    };
  }
  return {
    ...parts,
    ...(inParts === undefined ? {} : { picture: inParts }),
    ...(next === undefined ? {} : { next }),
  };
}

type ReportLoweringInput = {
  readonly ticketId: string;
  readonly seq: number;
  readonly text: string;
  readonly evidence: string | null;
  readonly parts: ReportParts | undefined;
  // New input is checked before lowering; stored replay alone may still carry a table.
  readonly picture: StoredReportPicture | undefined;
  /** The kind of a stored source picture the core refused, bounded: lowered so the page names it instead of dropping it. */
  readonly pictureUnreadable?: string;
};

/** One Report's surface: the lead and evidence are always bound; a part that the Report did not carry is not a component. */
function buildReportSurface(input: ReportLoweringInput): { messages: SurfaceMessage[] } {
  const surfaceId = `report:${input.ticketId}:${input.seq}`;
  if (!SURFACE_ID.test(surfaceId)) throw invalid("cannot name a surface for this ticket");

  const parts = input.parts;
  const picture = parts?.picture ?? input.picture;
  // A refused stored picture still names its kind, so the page draws its unreadable note rather than nothing. The marker
  // type cannot collide with a drawable kind: a known kind in an old representation must not pick that kind's renderer.
  const pictureValue: SurfaceValue | undefined =
    picture !== undefined ? (picture as unknown as SurfaceValue) : input.pictureUnreadable === undefined ? undefined : { type: "unreadable", kind: input.pictureUnreadable };
  const evidence = input.evidence === "" ? null : input.evidence;
  const content: Record<string, SurfaceValue> = { lead: input.text };
  if (parts?.how !== undefined) content.how = parts.how;
  if (parts?.changed !== undefined) content.changed = { lines: [...parts.changed.lines], files: [...parts.changed.files] };
  if (pictureValue !== undefined) content.picture = pictureValue;
  if (parts?.commands !== undefined) content.commands = parts.commands.map((item) => ({ command: item.command, output: [...item.output] }));
  if (evidence !== null) content.evidence = evidence;
  if (parts?.next !== undefined) {
    content.next = {
      question: parts.next.question,
      // The display card draws a label, a result and one recommendation; the option's key stays a parts-only field.
      options: parts.next.options.map((option) => ({
        label: option.label,
        result: option.result,
        ...(option.recommended === undefined ? {} : { recommended: option.recommended }),
        ...(option.preview === undefined ? {} : { preview: option.preview as unknown as SurfaceValue }),
      })),
    };
  }
  if (parts?.differences !== undefined) content.differences = parts.differences;

  const children: string[] = ["lead"];
  const components: SurfaceComponent[] = [{ id: "root", component: "Report", children }];
  components.push({ id: "lead", component: "Lead", text: { "@path": "/content/lead" } });
  const add = (component: SurfaceComponent): void => {
    children.push(component.id);
    components.push(component);
  };
  if (parts?.how !== undefined) add({ id: "how", component: "How", text: { "@path": "/content/how" } });
  if (parts?.changed !== undefined) add({ id: "changed", component: "Changed", lines: { "@path": "/content/changed/lines" }, files: { "@path": "/content/changed/files" } });
  if (pictureValue !== undefined) add({ id: "picture", component: "Picture", picture: { "@path": "/content/picture" } });
  if (parts?.commands !== undefined) add({ id: "commands", component: "Commands", items: { "@path": "/content/commands" } });
  if (evidence !== null) add({ id: "evidence", component: "Evidence", text: { "@path": "/content/evidence" } });
  if (parts?.next !== undefined) add({ id: "next", component: "Next", question: { "@path": "/content/next/question" }, options: { "@path": "/content/next/options" } });
  if (parts?.differences !== undefined) add({ id: "differences", component: "Differences", text: { "@path": "/content/differences" } });

  const messages: SurfaceMessage[] = [
    { version: "1.0", createSurface: { surfaceId, catalogId: SURFACE_CATALOGS.report } },
    { version: "1.0", updateComponents: { surfaceId, components } },
    {
      version: "1.0",
      updateDataModel: {
        surfaceId,
        path: "/",
        value: { content },
      },
    },
  ];
  return { messages };
}

/**
 * The surface, or `undefined` when the Report's own text or evidence pushes it over a storage cap. A Report that was
 * valid before surfaces existed must still be accepted, so the caller stores it without a surface and draws it as text.
 * A shape failure cannot come from the model (the core builds the catalog itself), so it is still a refusal.
 */
export function tryLowerReportSurface(input: ReportLoweringInput): ReportSurface | undefined {
  const checked = inspectSurface(buildReportSurface(input), "report");
  if ("surface" in checked) return checked.surface;
  if (checked.reason === "limits") return undefined;
  throw invalid("cannot be stored in the report catalog");
}

/** The surface, or a thrown `invalid_input` when it is over a storage cap: for a caller that requires one. */
export function lowerReportSurface(input: ReportLoweringInput): ReportSurface {
  const surface = tryLowerReportSurface(input);
  if (surface === undefined) throw invalid("does not fit the stored surface limits");
  return surface;
}

/** The stored form: a JSON object a Durable document can hold, with no `undefined` or readonly arrays left. */
export function surfaceJson(surface: ReportSurface): JsonObject {
  return JSON.parse(JSON.stringify(surface)) as JsonObject;
}
