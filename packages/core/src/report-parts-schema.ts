import { arr, bool, obj, opt, str } from "@earendil-works/pi-schema";
import { reportPictureSchema } from "./report-picture-schema.ts";

// The show-me parts of a Report, as a model writes them. One schema for the tool and the boundary; semantic rules
// (one picture, unique option keys, at most one recommendation) are checked in report-surface.ts.
const text = { minLength: 1, maxLength: 4_000 } as const;
const line = { maxLength: 400 } as const;
const file = { minLength: 1, maxLength: 512 } as const;
const optionKey = { minLength: 1, maxLength: 32 } as const;
const optionLabel = { minLength: 1, maxLength: 80 } as const;
const optionResult = { minLength: 1, maxLength: 160 } as const;

// One choice a Report shows; the Interview's questions use the same shape. Preview is display-only data, never HTML.
export const reportOptionSchema = obj({
  key: str(optionKey),
  label: str(optionLabel),
  result: str(optionResult),
  recommended: opt(bool()),
  preview: opt(reportPictureSchema),
});

export const reportPartsSchema = obj(
  {
    how: opt(str(text)),
    changed: opt(
      obj({
        lines: arr(str(line), { maxItems: 200 }),
        files: arr(str(file), { maxItems: 100 }),
      }),
    ),
    picture: opt(reportPictureSchema),
    commands: opt(
      arr(
        obj({
          command: str({ minLength: 1, maxLength: 500 }),
          output: arr(str(line), { maxItems: 200 }),
        }),
        { minItems: 1, maxItems: 20 },
      ),
    ),
    next: opt(
      obj({
        question: str({ minLength: 1, maxLength: 2_000 }),
        options: arr(reportOptionSchema, { minItems: 2, maxItems: 5 }),
      }),
    ),
    differences: opt(str(text)),
  },
  {
    description:
      "Optional show-me parts beside the summary, in this order: how, changed:{lines, files}, picture, commands:[{command, output}], next:{question, options:[{key, label, result, recommended?, preview?}]}, differences. Next is display-only: a person answers through the Report's question. Send at most one picture, here or in picture.",
  },
);
