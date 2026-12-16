// `@pivot/core/testing`: what tests and evaluation scripts outside this package build on. The first five are the
// kits the core's own tests share (a real core over memory storage and a faux model); the last block is core internals
// an evaluation measures or pins and the public entry does not carry. Nothing here ships in the host.
export * from "./attention-kit.ts";
export * from "./follow-kit.ts";
export * from "./kit.ts";
export * from "./read-kit.ts";
export * from "./recovery-kit.ts";
export { builtinExecutorExtensions } from "../src/builtin-executor.ts";
export { renderSummary, SUMMARY_OPEN_MAX } from "../src/compaction.ts";
export { ticketIdOf } from "../src/ids.ts";
export { answerLine, MAIN_PROMPT } from "../src/messages.ts";
export { createCoreExtensions } from "../src/tools.ts";
export { checkReportBody, lowerReportSurface, tryLowerReportSurface } from "../src/report-surface.ts";
export { completionBlocks } from "../src/completion.ts";
export { prepareReportVisual, visualLeadProblem } from "../src/report-visual.ts";
export { labelRequest } from "../src/request-labels.ts";
