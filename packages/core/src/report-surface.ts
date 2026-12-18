import type { JsonObject } from "@earendil-works/pi-durable";
import { compile } from "@earendil-works/pi-schema";
import type { ReportSurface, SurfaceComponent, SurfaceMessage, SurfaceValue } from "@pivot/a2ui";
import {
  SURFACE_CATALOGS,
  type ReportBlock,
  type ReportParts,
  type ReportPicture,
  type StoredReportPicture,
} from "@pivot/extension-api";
import { CoreError } from "./errors.ts";
import { checkReportPicture, refuseOldPicturePreviews, refuseOldPictureShape } from "./report-picture.ts";
import { REPORT_BODY_SHAPES, REPORT_PARTS_SHAPES, reportBodySchema, reportPartsSchema } from "./report-parts-schema.ts";
import { comparisonOf, dedupeObservationEvidence, isAuthoredBlock, isPromotedVisualLead, observationOf, visualEvidenceUnavailable } from "./report-visual.ts";
import { inspectSurface, SURFACE_ID, SURFACE_LIMITS } from "./surface-schema.ts";
import { isRecord } from "./type-guards.ts";

const validator = compile(reportPartsSchema);
const bodyValidator = compile(reportBodySchema);

const invalid = (message: string): CoreError => new CoreError("invalid_input", `report: ${message}`);

/** A pi-schema error path is a JSON Pointer; the model reads it as a dotted field path (`body.0.step`). */
export function schemaPath(pointer: string): string {
  if (pointer === "") return "value";
  return pointer
    .slice(1)
    .split("/")
    .map((segment) => segment.replace(/~1/g, "/").replace(/~0/g, "~"))
    .join(".");
}
/** The offending field and the shapes a body block may have, so the next call can be built from the refusal. */
export function bodyShapeHint(): string {
  return `allowed body blocks: ${REPORT_BODY_SHAPES}`;
}

// A Report's surface travels in the Durable entry; a large one would bloat every history page that reads it. The parts
// and the body are one input to that surface, so they share its ceiling.
const MAX_PARTS_BYTES = SURFACE_LIMITS.bytes;

/** The parts as a model wrote them, or a thrown `invalid_input`: one picture, 2–5 unique next options, at most one recommendation. */
export function checkReportParts(value: unknown, picture: ReportPicture | undefined): ReportParts {
  const parsed = validator.validate(value);
  if (!parsed.ok) {
    if (isRecord(value)) {
      refuseOldPictureShape(value.picture);
      if (isRecord(value.next)) refuseOldPicturePreviews(value.next.options);
    }
    const first = parsed.errors[0];
    throw invalid(`parts ${first === undefined ? "is not a set of parts" : `${schemaPath(first.path)} ${first.message}`}; allowed parts: ${REPORT_PARTS_SHAPES}`);
  }
  const parts = parsed.value as ReportParts;
  if (Buffer.byteLength(JSON.stringify(parts), "utf8") > MAX_PARTS_BYTES) throw invalid("parts is larger than 64 KiB");
  const inParts = parts.picture === undefined ? undefined : checkReportPicture(parts.picture);
  if (inParts !== undefined && picture !== undefined) throw invalid("parts carries a picture in both parts.picture and picture; send one");
  if (parts.changed !== undefined && parts.changed.lines.length === 0 && parts.changed.files.length === 0) throw invalid("parts changed needs lines or files");
  let next: ReportParts["next"];
  if (parts.next !== undefined) {
    const options = parts.next.options.map((option) => (option.preview === undefined ? option : { ...option, preview: checkReportPicture(option.preview) }));
    checkNextChoices(options, "next");
    next = { ...parts.next, options };
  }
  return {
    ...parts,
    ...(inParts === undefined ? {} : { picture: inParts }),
    ...(next === undefined ? {} : { next }),
  };
}

// The rules a next block's choices share: each says what it is and what it is expected to do, at most one is
// recommended, and the keys are unique so an answer names one.
function checkNextChoices(options: readonly { readonly key: string; readonly label: string; readonly result: string; readonly recommended?: boolean }[], where: string): void {
  const keys = options.map((option) => option.key);
  if (new Set(keys).size !== keys.length) throw invalid(`${where} options must have distinct keys`);
  if (options.filter((option) => option.recommended === true).length > 1) throw invalid(`${where} options may recommend at most one choice`);
  if (options.some((option) => option.label.trim() === "" || option.result.trim() === "")) throw invalid(`every ${where} option needs a label and a result`);
}

/**
 * The body as a model wrote it, or a thrown `invalid_input`. A body is the blocks in the order a person reads them, so
 * the core validates each block and keeps that order; how much a Report may carry is the surface's caps, checked when it
 * lowers.
 */
export function checkReportBody(value: unknown): readonly ReportBlock[] {
  const parsed = bodyValidator.validate(value);
  if (!parsed.ok) {
    if (Array.isArray(value)) refuseOldPictures(value);
    const first = parsed.errors[0];
    throw invalid(`body ${first === undefined ? "is not a list of blocks" : `${schemaPath(first.path)} ${first.message}`}; ${bodyShapeHint()}`);
  }
  const body = parsed.value as ReportBlock[];
  if (Buffer.byteLength(JSON.stringify(body), "utf8") > MAX_PARTS_BYTES) throw invalid("body is larger than 64 KiB");
  return body.map((block, at): ReportBlock => {
    if (block.kind === "picture") return { ...block, picture: checkReportPicture(block.picture) } as ReportBlock;
    if (block.kind === "changed" && block.lines.length === 0 && block.files.length === 0) throw invalid(`body ${at} is a changed block with no lines or files`);
    if (block.kind === "next") checkNextChoices(block.options, `body ${at} next`);
    return block;
  });
}

// A stale Executor's picture shape is refused with its replacement before the block's schema complains about an unknown
// key, so the model sees the fix rather than a union error.
function refuseOldPictures(blocks: readonly unknown[]): void {
  for (const block of blocks) if (isRecord(block)) refuseOldPictureShape(block.picture);
}

type ReportLoweringInput = {
  readonly ticketId: string;
  readonly seq: number;
  readonly text: string;
  readonly evidence: string | null;
  readonly parts: ReportParts | undefined;
  // The blocks of a new Report's body, already checked. Absent on the older parts form and on a plain Report.
  readonly body?: readonly ReportBlock[] | undefined;
  // New input is checked before lowering; stored replay alone may still carry a table or the old columns.
  readonly picture: StoredReportPicture | undefined;
  /** The kind of a stored source picture the core refused, bounded: lowered so the page names it instead of dropping it. */
  readonly pictureUnreadable?: string;
};

type BodyComponents = {
  readonly values: SurfaceValue[];
  readonly components: SurfaceComponent[];
  readonly observationRaws: string[];
  readonly promoted: string[];
  readonly decision?: string;
};

/** The blocks as the surface's data: one value per block, in order, with the components that draw it. */
function bodyComponents(body: readonly ReportBlock[]): BodyComponents {
  const values: SurfaceValue[] = [];
  const components: SurfaceComponent[] = [];
  const observationRaws: string[] = [];
  const promoted: string[] = [];
  // Authored markers exist only on a Report that came through the new completion submission boundary. Plain and
  // legacy Reports have none, so their Markdown is never parsed as generated preview/observation content.
  const hasAuthored = body.some(isAuthoredBlock);
  let lastGeneratedMarkdown: string | undefined;
  for (const [at, block] of body.entries()) {
    // A2UI v1.0 component ids are UAX #31 identifiers: `block_0`, never `block-0`.
    const id = `block_${at}`;
    const path = `/content/blocks/${at}`;
    // A completion Report's rendered body mixes Core-generated blocks (unmarked) with the writer's (marked). The last
    // generated markdown block is Core's limits/decision pair; it is held back until after the detailed progress so it
    // never interrupts summary → visual → details.
    if (hasAuthored && !isAuthoredBlock(block) && block.kind === "markdown") lastGeneratedMarkdown = id;
    if (isPromotedVisualLead(block) || (hasAuthored && at === 0 && block.kind === "picture")) promoted.push(id);
    switch (block.kind) {
      case "markdown": {
        const base = { kind: "markdown", text: block.text } as const;
        // Generated completion blocks carry no authored marker; the writer's blocks do. Only generated blocks are
        // recognized by the structural preview/observation parsers, so a plain Report's matching Markdown stays Prose.
        const generated = hasAuthored && !isAuthoredBlock(block);
        if (generated) {
          const comparison = comparisonOf(block.text);
          if (comparison !== undefined) {
            values.push({ ...base, comparison });
            components.push({
              id, component: "BeforeAfter",
              beforeLabel: { "@path": `${path}/comparison/beforeLabel` },
              before: { "@path": `${path}/comparison/before` },
              afterLabel: { "@path": `${path}/comparison/afterLabel` },
              after: { "@path": `${path}/comparison/after` },
            });
            break;
          }
          const observation = observationOf(block.text);
          if (observation !== undefined) {
            observationRaws.push(observation.raw);
            values.push({ ...base, observation });
            components.push({
              id, component: "Observation",
              claim: { "@path": `${path}/observation/claim` },
              raw: { "@path": `${path}/observation/raw` },
            });
            break;
          }
        }
        if (visualEvidenceUnavailable(block)) {
          values.push({ ...base, visualEvidence: "unavailable" });
          components.push({ id, component: "Unavailable", text: { "@path": `${path}/text` } });
          break;
        }
        values.push(base);
        components.push({ id, component: "Prose", text: { "@path": `${path}/text` } });
        break;
      }
      case "picture":
        values.push({ kind: "picture", picture: block.picture as unknown as SurfaceValue });
        components.push({ id, component: "Picture", picture: { "@path": `${path}/picture` } });
        break;
      case "changed":
        values.push({ kind: "changed", lines: [...block.lines], files: [...block.files] });
        components.push({ id, component: "Changed", lines: { "@path": `${path}/lines` }, files: { "@path": `${path}/files` } });
        break;
      case "commands":
        values.push({ kind: "commands", items: block.items.map((item) => ({ command: item.command, output: [...item.output] })) });
        components.push({ id, component: "Commands", items: { "@path": `${path}/items` } });
        break;
      case "next":
        values.push({
          kind: "next",
          question: block.question,
          // The display card draws a label, a result and one recommendation; the choice's key stays a body-only field.
          options: block.options.map((option) => ({
            label: option.label,
            result: option.result,
            ...(option.recommended === undefined ? {} : { recommended: option.recommended }),
          })),
        });
        components.push({ id, component: "Next", question: { "@path": `${path}/question` }, options: { "@path": `${path}/options` } });
        break;
    }
  }
  return { values, components, observationRaws, promoted, ...(lastGeneratedMarkdown === undefined ? {} : { decision: lastGeneratedMarkdown }) };
}

/** One Report's surface: the lead and evidence are always bound; a part that the Report did not carry is not a component. */
function buildReportSurface(input: ReportLoweringInput): { messages: SurfaceMessage[] } {
  const surfaceId = `report:${input.ticketId}:${input.seq}`;
  if (!SURFACE_ID.test(surfaceId)) throw invalid("cannot name a surface for this ticket");

  const body = input.body;
  const parts = body === undefined ? input.parts : undefined;
  const picture = parts?.picture ?? (body === undefined ? input.picture : undefined);
  // A refused stored picture still names its kind, so the page draws its unreadable note rather than nothing. The marker
  // type cannot collide with a drawable kind: a known kind in an old representation must not pick that kind's renderer.
  const pictureValue: SurfaceValue | undefined =
    picture !== undefined ? (picture as unknown as SurfaceValue) : input.pictureUnreadable === undefined ? undefined : { type: "unreadable", kind: input.pictureUnreadable };
  const content: Record<string, SurfaceValue> = { lead: input.text };
  const blocks = body === undefined ? undefined : bodyComponents(body);
  // An observation's literal source/output is folded inside the body, so its exact copy is no longer repeated in the
  // global evidence fold; anything else in evidence stays verbatim.
  const evidence = blocks === undefined
    ? (input.evidence === "" ? null : input.evidence)
    : dedupeObservationEvidence(input.evidence === "" ? null : input.evidence, blocks.observationRaws);
  if (blocks !== undefined) content.blocks = blocks.values;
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
  if (blocks !== undefined) {
    // The order is concise conclusion, then its visual lead, then detailed progress. A non-picture visual lead (diff,
    // command output, table or explicit unavailable note) sits directly after the conclusion even when Core's
    // completion blocks precede it in the body; limits/decisions follow the details and the evidence fold stays last.
    // Authored order in a plain body stays intact because plain bodies carry no markers.
    const promoted = new Set(blocks.promoted);
    const decision = blocks.decision;
    const tier = (component: SurfaceComponent): number => promoted.has(component.id) ? 0 : component.id === decision ? 2 : 1;
    const ordered = [...blocks.components].sort((a, b) => tier(a) - tier(b));
    components.push(...ordered);
    for (const component of ordered) children.push(component.id);
  }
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
