import { int, obj, opt, str, type Static } from "@earendil-works/pi-schema";

export const findingSchema = obj({
  file: opt(str({ description: "The file the defect is in. Omit for a defect in the work as a whole" })),
  line: opt(int({ minimum: 1, description: "The line, when the defect is on one line" })),
  criterion: opt(str({ description: "The id of the criterion this defect breaks. Omit when it breaks none" })),
  claim: str({ description: "The defect or note, in one sentence a person can check" }),
  evidence: str({ description: "What shows it: the command you ran and what it printed, or the file and line you read" }),
  command: opt(str({ minLength: 1, description: "The command you ran that showed the defect. A finding with both `command` and `output` is a defect and can block; without them it is a note" })),
  output: opt(str({ minLength: 1, description: "What that command printed" })),
});

export type Finding = Static<typeof findingSchema>;

export function isDefect(finding: Finding): boolean {
  return finding.command !== undefined && finding.output !== undefined;
}
