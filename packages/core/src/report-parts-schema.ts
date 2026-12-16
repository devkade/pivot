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

/**
 * The keys of each body block kind in one line. The advertised schema, the Report prompt and every generated refusal
 * carry it, so the shape is learnable before the first call and from the first failure instead of only from the
 * offending field.
 */
export const REPORT_BODY_SHAPES =
  '{kind:"markdown", text} | {kind:"picture", picture} | {kind:"changed", lines, files} | {kind:"commands", items:[{command, output}]} | {kind:"next", question, options:[{key, label, result, recommended?}]}';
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
    obj({ kind: lit("markdown"), text: str(text) }),
    obj({ kind: lit("picture"), picture: reportPictureSchema }),
    obj({ kind: lit("changed"), lines: changedLines, files: changedFiles }),
    obj({ kind: lit("commands"), items: arr(command, { minItems: 1, maxItems: 20 }) }),
    obj({ kind: lit("next"), question: str({ minLength: 1, maxLength: 2_000 }), options: arr(choice, { minItems: 2, maxItems: 5 }) }),
  ],
  {
    description:
      "One block of the Report's body, in reading order: {kind:\"markdown\", text} for prose (including ordinary tables), {kind:\"picture\", picture} for one structured picture, {kind:\"changed\", lines, files}, {kind:\"commands\", items:[{command, output}]}, or {kind:\"next\", question, options:[{key, label, result, recommended?}]} for display-only choices.",
  },
);

export const reportBodySchema = arr(reportBlockSchema, {
  minItems: 1,
  maxItems: 24,
  description: `The Report's body, read top to bottom, as blocks: ${REPORT_BODY_SHAPES}. Prose, pictures, changes, commands and next choices in the order they should appear, with as many pictures as the claims need. Send body or parts, never both. Keep text the standalone conclusion a messenger reader sees; evidence stays the folded proof.`,
});
