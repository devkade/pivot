import { int, obj, oneOf, opt, str, type Static } from "@earendil-works/pi-schema";

const FILE = opt(str({ description: "The file the defect is in. Omit for a defect in the work as a whole" }));
const LINE = opt(int({ minimum: 1, description: "The line, when the defect is on one line" }));
const CRITERION = opt(str({ description: "The id of the criterion this defect breaks. Omit when it breaks none" }));
const CLAIM = str({ description: "The defect or note, in one sentence a person can check" });
const EVIDENCE = str({ description: "What shows it: the command you ran and what it printed, or the file and line you read" });
const OUTPUT = opt(str({ minLength: 1, description: "What that command printed" }));
const KIND = opt(oneOf(["defect", "note"] as const, { description: "note: it shows something worth saying but breaks no criterion and no requirement of the request, so it never blocks, even with a command and output. Omit, or defect, only when the output shows a criterion or requirement violated" }));

export const findingSchema = obj({
  file: FILE,
  line: LINE,
  criterion: CRITERION,
  claim: CLAIM,
  evidence: EVIDENCE,
  command: opt(str({ minLength: 1, description: "The command you ran that showed the defect. A finding with both `command` and `output` is a defect and can block; without them it is a note" })),
  output: OUTPUT,
});

export const findingSchemaB1 = obj({
  file: FILE,
  line: LINE,
  criterion: CRITERION,
  kind: KIND,
  claim: CLAIM,
  evidence: EVIDENCE,
  command: opt(str({ minLength: 1, description: "The command you ran that showed the defect. A finding with both `command` and `output`, and not marked `kind: note`, is a defect and can block; without them it is a note" })),
  output: OUTPUT,
});

export type Finding = Static<typeof findingSchemaB1>;

const NOTE_LABEL = /^\s*note\s*[(:]/i;

export function isDefect(finding: Finding, bundle1 = false): boolean {
  if (bundle1 && (finding.kind === "note" || NOTE_LABEL.test(finding.claim))) return false;
  return finding.command !== undefined && finding.output !== undefined;
}
