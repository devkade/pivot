import type { JsonObject } from "@earendil-works/pi-durable";
import { compile } from "@earendil-works/pi-schema";
import {
  SURFACE_CATALOGS,
  type ReportBlock,
  type ReportParts,
  type ReportPicture,
  type ReportSection,
  type StoredReportPicture,
  type ReportSurface,
  type SurfaceComponent,
  type SurfaceMessage,
  type SurfaceValue,
} from "@pivot/extension-api";
import { CoreError } from "./errors.ts";
import { checkObservation, detail, normalized } from "./report-checks.ts";
import { checkReportPicture, refuseOldPicturePreviews, refuseOldPictureShape } from "./report-picture.ts";
import { REPORT_BODY_SHAPES, REPORT_PARTS_SHAPES, REPORT_SECTION_SHAPES, reportBodySchema, reportPartsSchema } from "./report-parts-schema.ts";
import { blockProblem, visualEvidenceUnavailable, visualLeadProblem } from "./report-visual.ts";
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
/** The offending field, the section shape and the allowed block shapes, so the next call can be built from the refusal. */
export function bodyShapeHint(): string {
  return `${REPORT_SECTION_SHAPES}; allowed blocks: ${REPORT_BODY_SHAPES}`;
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
 * The body as a model wrote it, or a thrown `invalid_input`. A body is a list of sections in the order a person reads
 * them: each names what its visuals show, and a ready, failed or dropped Report's first section holds its first visual.
 * How much a Report may carry is the surface's caps, checked when it lowers.
 */
export function checkReportBody(value: unknown, options: { readonly visualLead?: boolean } = {}): readonly ReportSection[] {
  if (Array.isArray(value)) refuseOldReportBody(value);
  const parsed = bodyValidator.validate(value);
  if (!parsed.ok) {
    const first = parsed.errors[0];
    throw invalid(`${first === undefined ? "body is not a list of sections" : `body.${schemaPath(first.path)} ${first.message}`}; ${bodyShapeHint()}`);
  }
  const body = parsed.value as ReportSection[];
  if (Buffer.byteLength(JSON.stringify(body), "utf8") > MAX_PARTS_BYTES) throw invalid("body is larger than 64 KiB");
  const seen = new Set<string>();
  const titles = new Set<string>();
  const sections = body.map((section, at): ReportSection => {
    const where = `body.${at}`;
    const title = section.title.trim();
    if (title === "" || !/[\p{L}\p{N}]/u.test(title)) throw invalid(`${where}.title needs a short nonblank title`);
    if (titles.has(normalized(section.title))) throw invalid(`${where}.title repeats another section's title; each section needs its own title`);
    titles.add(normalized(section.title));
    seen.add(normalized(section.title));
    detail(`${where}.summary`, section.summary, seen);
    const visuals = section.visuals?.map((block, index) => checkReportBlock(block, `${where}.visuals[${index}]`));
    const proof = section.proof === undefined ? undefined : checkProof(section.proof, `${where}.proof`);
    return {
      title: section.title,
      summary: section.summary,
      ...(visuals === undefined ? {} : { visuals }),
      ...(proof === undefined ? {} : { proof }),
    };
  });
  // A ready, failed or dropped Report's first visual evidence sits in its first section, or that first section says
  // plainly why none exists. A question or interim Report may carry summary-only sections.
  if (options.visualLead !== false) {
    const lead = visualLeadProblem(sections);
    if (lead !== undefined) throw invalid(lead);
  }
  return sections;
}

function checkReportBlock(block: ReportBlock, where: string): ReportBlock {
  const checked: ReportBlock = block.kind === "picture" ? ({ ...block, picture: checkReportPicture(block.picture) } as ReportBlock) : block;
  if (checked.kind === "changed" && checked.lines.length === 0 && checked.files.length === 0) throw invalid(`${where} is a changed block with no lines or files`);
  if (checked.kind === "next") checkNextChoices(checked.options, `${where} next`);
  if (checked.kind === "commands") {
    for (const [at, item] of checked.items.entries()) {
      if (item.command.trim() === "") throw invalid(`${where}.items[${at}] needs the command that was run`);
      const output = item.output.join("\n");
      if (output.trim() === "") throw invalid(`${where}.items[${at}] needs verbatim observed output, not only the command that was run`);
      checkObservation(`${where}.items[${at}].output`, output);
    }
  }
  const problem = blockProblem(checked, where);
  if (problem !== undefined) throw invalid(problem);
  return checked;
}

/** The folded raw evidence a section may carry: observed output or a quoted record, never display-only choices. */
function checkProof(block: ReportBlock, where: string): ReportBlock {
  if (block.kind === "next") {
    throw invalid(`${where} is display-only choices; proof is the folded raw evidence: a commands block with verbatim output, prose or a changed block`);
  }
  if (block.kind === "markdown") checkObservation(`${where}.text`, block.text);
  return checkReportBlock(block, where);
}

/**
 * Refuse a body that is not sections: an older block array is named as the shape it is, and a stale Executor's picture
 * shape is refused with its replacement before the section schema complains about an unknown key.
 */
export function refuseOldReportBody(value: unknown): void {
  if (!Array.isArray(value)) return;
  for (const section of value) {
    if (!isRecord(section)) continue;
    if (section.kind !== undefined && section.title === undefined) {
      throw invalid(`body is a list of sections, not blocks: ${bodyShapeHint()}; one section is {title, summary, visuals?:[block], proof?:block}`);
    }
    const blocks = [
      ...(Array.isArray(section.visuals) ? section.visuals : []),
      ...(section.proof === undefined ? [] : [section.proof]),
    ];
    for (const block of blocks) {
      if (!isRecord(block)) continue;
      refuseOldPictureShape(block.picture);
      if (block.kind === "next") refuseOldPicturePreviews(block.options);
    }
  }
}

type ReportLoweringInput = {
  readonly ticketId: string;
  readonly seq: number;
  readonly text: string;
  readonly evidence: string | null;
  readonly parts: ReportParts | undefined;
  // The sections of a new Report's body, already checked. Absent on the older parts form and on a plain Report.
  readonly body?: readonly ReportSection[] | undefined;
  // Core's own prose (the question context and the work line), drawn after the lead and before the writer's sections.
  readonly blocks?: readonly ReportBlock[] | undefined;
  // New input is checked before lowering; stored replay alone may still carry a table or the old columns.
  readonly picture: StoredReportPicture | undefined;
  /** The kind of a stored source picture the core refused, bounded: lowered so the page names it instead of dropping it. */
  readonly pictureUnreadable?: string;
};

/** The surface value and component one block draws, bound under `path`. */
function lowerBlock(block: ReportBlock, id: string, path: string): { readonly component: SurfaceComponent; readonly value: SurfaceValue } {
  switch (block.kind) {
    case "markdown": {
      const base = { kind: "markdown", text: block.text } as const;
      if (visualEvidenceUnavailable(block)) {
        return { value: { ...base, visualEvidence: "unavailable" }, component: { id, component: "Unavailable", text: { "@path": `${path}/text` } } };
      }
      return { value: base, component: { id, component: "Prose", text: { "@path": `${path}/text` } } };
    }
    case "picture":
      return { value: { kind: "picture", picture: block.picture as unknown as SurfaceValue }, component: { id, component: "Picture", picture: { "@path": `${path}/picture` } } };
    case "changed":
      return {
        value: { kind: "changed", lines: [...block.lines], files: [...block.files] },
        component: { id, component: "Changed", lines: { "@path": `${path}/lines` }, files: { "@path": `${path}/files` } },
      };
    case "commands":
      return {
        value: { kind: "commands", items: block.items.map((item) => ({ command: item.command, output: [...item.output] })) },
        component: { id, component: "Commands", items: { "@path": `${path}/items` } },
      };
    case "next":
      return {
        value: {
          kind: "next",
          question: block.question,
          // The display card draws a label, a result and one recommendation; the choice's key stays a body-only field.
          options: block.options.map((option) => ({
            label: option.label,
            result: option.result,
            ...(option.recommended === undefined ? {} : { recommended: option.recommended }),
          })),
        },
        component: { id, component: "Next", question: { "@path": `${path}/question` }, options: { "@path": `${path}/options` } },
      };
  }
}

type BodyComponents = {
  readonly blocks: SurfaceValue[];
  readonly blockComponents: SurfaceComponent[];
  readonly sections: SurfaceValue[];
  readonly sectionComponents: SurfaceComponent[];
};

/** Core's prose blocks and the writer's sections as the surface's data: one value per block, in order. */
function bodyComponents(blocks: readonly ReportBlock[], sections: readonly ReportSection[]): BodyComponents {
  const blockValues: SurfaceValue[] = [];
  const blockComponents: SurfaceComponent[] = [];
  for (const [at, block] of blocks.entries()) {
    const lowered = lowerBlock(block, `block-${at}`, `/content/blocks/${at}`);
    blockComponents.push(lowered.component);
    blockValues.push(lowered.value);
  }
  const sectionValues: SurfaceValue[] = [];
  const sectionComponents: SurfaceComponent[] = [];
  for (const [at, section] of sections.entries()) {
    const path = `/content/sections/${at}`;
    const values: SurfaceValue[] = [];
    const children: string[] = [];
    for (const [index, visual] of (section.visuals ?? []).entries()) {
      const lowered = lowerBlock(visual, `section-${at}-v${index}`, `${path}/visuals/${index}`);
      sectionComponents.push(lowered.component);
      values.push(lowered.value);
      children.push(lowered.component.id);
    }
    if (section.proof !== undefined) {
      const blockId = `section-${at}-proof-block`;
      const lowered = lowerBlock(section.proof, blockId, `${path}/proof`);
      sectionComponents.push(lowered.component);
      const proofId = `section-${at}-proof`;
      sectionComponents.push({ id: proofId, component: "Proof", children: [blockId] });
      children.push(proofId);
      sectionValues.push({ title: section.title, summary: section.summary, visuals: values, proof: lowered.value });
    } else {
      sectionValues.push({ title: section.title, summary: section.summary, visuals: values });
    }
    sectionComponents.push({
      id: `section-${at}`,
      component: "Section",
      title: { "@path": `${path}/title` },
      summary: { "@path": `${path}/summary` },
      children,
    });
  }
  return { blocks: blockValues, blockComponents, sections: sectionValues, sectionComponents };
}

/** One Report's surface: the lead and evidence are always bound; a part that the Report did not carry is not a component. */
function buildReportSurface(input: ReportLoweringInput): { messages: SurfaceMessage[] } {
  const surfaceId = `report:${input.ticketId}:${input.seq}`;
  if (!SURFACE_ID.test(surfaceId)) throw invalid("cannot name a surface for this ticket");

  const sections = input.body ?? [];
  const blocks = input.blocks ?? [];
  const parts = input.parts;
  const picture = parts?.picture ?? (input.body === undefined && input.blocks === undefined ? input.picture : undefined);
  // A refused stored picture still names its kind, so the page draws its unreadable note rather than nothing. The marker
  // type cannot collide with a drawable kind: a known kind in an old representation must not pick that kind's renderer.
  const pictureValue: SurfaceValue | undefined =
    picture !== undefined ? (picture as unknown as SurfaceValue) : input.pictureUnreadable === undefined ? undefined : { type: "unreadable", kind: input.pictureUnreadable };
  const content: Record<string, SurfaceValue> = { lead: input.text };
  const lowered = blocks.length === 0 && sections.length === 0 ? undefined : bodyComponents(blocks, sections);
  const evidence = input.evidence === "" ? null : input.evidence;
  if (lowered !== undefined) {
    if (lowered.blocks.length > 0) content.blocks = lowered.blocks;
    if (lowered.sections.length > 0) content.sections = lowered.sections;
  }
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
  if (lowered !== undefined) {
    components.push(...lowered.blockComponents);
    for (const component of lowered.blockComponents) children.push(component.id);
    components.push(...lowered.sectionComponents);
    for (const section of lowered.sectionComponents) if (section.component === "Section") children.push(section.id);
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
