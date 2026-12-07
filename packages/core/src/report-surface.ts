import type { JsonObject } from "@earendil-works/pi-durable";
import { compile } from "@earendil-works/pi-schema";
import { SURFACE_CATALOGS, type ReportParts, type ReportPicture, type ReportSurface, type SurfaceComponent, type SurfaceMessage, type SurfaceValue } from "@pivot/extension-api";
import { CoreError } from "./errors.ts";
import { checkReportPicture } from "./report-picture.ts";
import { reportPartsSchema } from "./report-parts-schema.ts";

const validator = compile(reportPartsSchema);

const invalid = (message: string): CoreError => new CoreError("invalid_input", `report: parts ${message}`);

// The shape a surface id may take. It is the one place a model-written value reaches an id, and the page keys surfaces by it.
const SURFACE_ID = /^[A-Za-z0-9:_-]{1,64}$/;
// A Report's surface travels in the Durable entry; a large one would bloat every history page that reads it.
const MAX_PARTS_BYTES = 64 * 1024;

/** The parts as a model wrote them, or a thrown `invalid_input`: one picture, 2–5 unique next options, at most one recommendation. */
export function checkReportParts(value: unknown, picture: ReportPicture | undefined): ReportParts {
  const parsed = validator.validate(value);
  if (!parsed.ok) {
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

/** One Report's surface: the lead and evidence are always bound; a part that the Report did not carry is not a component. */
export function lowerReportSurface(input: {
  readonly ticketId: string;
  readonly seq: number;
  readonly state: string;
  readonly text: string;
  readonly evidence: string | null;
  readonly parts: ReportParts | undefined;
  readonly picture: ReportPicture | undefined;
  readonly at: number;
}): ReportSurface {
  const surfaceId = `report:${input.ticketId}:${input.seq}`;
  if (!SURFACE_ID.test(surfaceId)) throw invalid("cannot name a surface for this ticket");

  const parts = input.parts;
  const picture = parts?.picture ?? input.picture;
  const evidence = input.evidence === "" ? null : input.evidence;
  const content: Record<string, SurfaceValue> = { lead: input.text };
  if (parts?.how !== undefined) content.how = parts.how;
  if (parts?.changed !== undefined) content.changed = { lines: [...parts.changed.lines], files: [...parts.changed.files] };
  if (picture !== undefined) content.picture = picture as unknown as SurfaceValue;
  if (parts?.commands !== undefined) content.commands = parts.commands.map((item) => ({ command: item.command, output: [...item.output] }));
  if (evidence !== null) content.evidence = evidence;
  if (parts?.next !== undefined) {
    content.next = {
      question: parts.next.question,
      options: parts.next.options.map((option) => ({
        key: option.key,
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
  if (picture !== undefined) add({ id: "picture", component: "Picture", picture: { "@path": "/content/picture" } });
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
        value: {
          content,
          records: { ticketId: input.ticketId, state: input.state, at: input.at },
        },
      },
    },
  ];
  return { messages };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** A stored surface if it still reads as one, else `undefined`: one bad entry never costs a conversation its rows. */
export function readReportSurface(value: unknown): ReportSurface | undefined {
  if (!isRecord(value)) return undefined;
  const messages = value.messages;
  if (!Array.isArray(messages) || messages.length !== 3) return undefined;
  const [create, update, data] = messages;
  if (!isRecord(create) || create.version !== "1.0" || !isRecord(create.createSurface)) return undefined;
  if (!isRecord(update) || update.version !== "1.0" || !isRecord(update.updateComponents)) return undefined;
  if (!isRecord(data) || data.version !== "1.0" || !isRecord(data.updateDataModel)) return undefined;
  const surfaceId = create.createSurface.surfaceId;
  if (typeof surfaceId !== "string" || !SURFACE_ID.test(surfaceId)) return undefined;
  if (create.createSurface.catalogId !== SURFACE_CATALOGS.report) return undefined;
  if (update.updateComponents.surfaceId !== surfaceId || data.updateDataModel.surfaceId !== surfaceId) return undefined;
  const components = update.updateComponents.components;
  if (!Array.isArray(components) || components.length === 0) return undefined;
  const ids = new Set<string>();
  for (const component of components) {
    if (!isRecord(component) || typeof component.id !== "string" || typeof component.component !== "string" || ids.has(component.id)) return undefined;
    ids.add(component.id);
  }
  if (!ids.has("root")) return undefined;
  return { messages: messages as SurfaceMessage[] };
}

/** The stored form: a JSON object a Durable document can hold, with no `undefined` or readonly arrays left. */
export function surfaceJson(surface: ReportSurface): JsonObject {
  return JSON.parse(JSON.stringify(surface)) as JsonObject;
}
