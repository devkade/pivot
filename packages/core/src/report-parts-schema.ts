import { arr, bool, int, lit, obj, opt, str, union } from "@earendil-works/pi-schema";
import { reportPictureSchema } from "./report-picture-schema.ts";

// The show-me parts of a Report, as a model writes them. One schema for the tool and the boundary; semantic rules
// (one picture, unique option keys, at most one recommendation) are checked in report-surface.ts.
const text = { minLength: 1, maxLength: 4_000 } as const;
const line = { maxLength: 400 } as const;
const file = { minLength: 1, maxLength: 512 } as const;
const optionKey = { minLength: 1, maxLength: 32 } as const;
const optionLabel = { minLength: 1, maxLength: 80 } as const;
const optionResult = { minLength: 1, maxLength: 160 } as const;

const command = obj({
  command: str({ minLength: 1, maxLength: 500 }),
  output: arr(str(line), { maxItems: 200 }),
});

// The two lists a change carries, shared by the parts form and a body's changed block so their caps cannot drift.
const changedLines = arr(str(line), { maxItems: 200 });
const changedFiles = arr(str(file), { maxItems: 100 });

const changed = obj({ lines: changedLines, files: changedFiles });

// `visualEvidence:"unavailable"` is the explicit honest alternative to a visual: the reason no truthful visual exists.
const visualUnavailable = opt(lit("unavailable"));

/**
 * The keys of one section of a body in one line. The advertised schema, the Report prompt and every generated refusal
 * carry it, so the shape is learnable before the first call and from the first failure instead of only from the
 * offending field.
 */
export const REPORT_SECTION_SHAPES =
  'body:[{title, summary, visuals?:[block], proof?:block}] with 1–12 sections and 1–4 visuals each; a section missing its title or summary names the field';
/**
 * The keys of each visual or proof block kind in one line. The advertised schema, the Report prompt and every generated
 * refusal carry it, so the shape is learnable before the first call and from the first failure instead of only from the
 * offending field.
 */
export const REPORT_BODY_SHAPES =
  '{kind:"markdown", text} | {kind:"markdown", text, visualEvidence:"unavailable"} | {kind:"picture", picture} | {kind:"changed", lines, files} | {kind:"commands", items:[{command, output}]} | {kind:"next", question, options:[{key, label, result, recommended?}]}';
/** The one-line refusal a Report that still sends the retired fixed completion field gets, naming its replacement. */
export const COMPLETION_RETIRED = `completion/1 is no longer accepted; a ready, failed or dropped Report is its text and a body of sections: ${REPORT_SECTION_SHAPES}, with the first section holding a visual`;
/** The keys of the older parts form in one line, carried by its schema description and its refusals. */
export const REPORT_PARTS_SHAPES =
  '{how, changed:{lines, files}, picture, commands:[{command, output}], next:{question, options:[{key, label, result, recommended?, preview?}]}, differences}';

// A new Report's choices carry no preview picture: a choice is a label, a predicted result and a recommendation.
const choice = obj({
  key: str(optionKey),
  label: str(optionLabel),
  result: str(optionResult),
  recommended: opt(bool()),
});

// One choice a Report shows; the Interview's questions use the same shape. Preview is display-only data, never HTML.
const optionFields = {
  key: str(optionKey),
  label: str(optionLabel),
  result: str(optionResult),
  recommended: opt(bool()),
  preview: opt(reportPictureSchema),
};
const reportOptionSchema = obj(optionFields);
export const interviewOptionSchema = obj({ ...optionFields, number: opt(int({ minimum: 1 })), pros: opt(str(optionResult)), cons: opt(str(optionResult)) });

export const reportPartsSchema = obj(
  {
    how: opt(str(text)),
    changed: opt(changed),
    picture: opt(reportPictureSchema),
    commands: opt(arr(command, { minItems: 1, maxItems: 20 })),
    next: opt(
      obj({
        question: str({ minLength: 1, maxLength: 2_000 }),
        options: arr(reportOptionSchema, { minItems: 2, maxItems: 5 }),
      }),
    ),
    differences: opt(str(text)),
  },
  {
    description: `Older fixed-order form of the show-me parts: ${REPORT_PARTS_SHAPES}. New Reports send body instead. Next is display-only: a person answers through the Report's question. Send at most one picture, here or in picture.`,
  },
);

// A Report's body: the blocks in the order a person reads them. Several blocks may be pictures, and prose sits between
// them, so a Report is argued in its own order rather than the console's.
export const reportBlockSchema = union(
  [
    obj({ kind: lit("markdown"), text: str(text), visualEvidence: visualUnavailable }),
    obj({ kind: lit("picture"), picture: reportPictureSchema }),
    obj({ kind: lit("changed"), lines: changedLines, files: changedFiles }),
    obj({ kind: lit("commands"), items: arr(command, { minItems: 1, maxItems: 20 }) }),
    obj({ kind: lit("next"), question: str({ minLength: 1, maxLength: 2_000 }), options: arr(choice, { minItems: 2, maxItems: 5 }) }),
  ],
  {
    description:
      "One visual block of a section, in reading order: {kind:\"markdown\", text} for prose or an ordinary table, {kind:\"markdown\", text, visualEvidence:\"unavailable\"} to say plainly why no truthful visual exists, {kind:\"picture\", picture}, {kind:\"changed\", lines, files}, {kind:\"commands\", items:[{command, output}]}, or {kind:\"next\", question, options:[{key, label, result, recommended?}]} for display-only choices.",
  },
);

// One section of a body: a short title, what the reader should take from the visuals, and those visuals.
export const reportSectionSchema = obj(
  {
    title: str({ minLength: 1, maxLength: 80 }),
    summary: str({ minLength: 1, maxLength: 600 }),
    visuals: opt(arr(reportBlockSchema, { minItems: 1, maxItems: 4 })),
    proof: opt(reportBlockSchema),
  },
  {
    description:
      'One section of the Report body: {title, summary, visuals?, proof?}. title is a short heading (at most 80 characters); summary is one to three lines on what the visuals below show (at most 600 characters); visuals is 1–4 blocks (a picture, a Markdown table or prose, a changed block, command output); proof is an optional folded raw-evidence block (commands with verbatim output).',
  },
);

/** A Report's body: sections in the order a person reads them. The first section holds the visual evidence. */
export const reportBodySchema = arr(reportSectionSchema, {
  minItems: 1,
  maxItems: 12,
  description: `The Report's body, read top to bottom, as sections: ${REPORT_SECTION_SHAPES}. A ready, failed or dropped Report leads with a section whose first visual is meaningful evidence (a picture, a Markdown table, a changed block, or commands with observed output); when no truthful visual exists, that first visual is {kind:"markdown", text:"why no visual is available", visualEvidence:"unavailable"}. Each section's summary says what its visuals show. Send body or parts, never both. Keep text the standalone conclusion a messenger reader sees; evidence stays the folded proof. Allowed blocks: ${REPORT_BODY_SHAPES}.`,
});

